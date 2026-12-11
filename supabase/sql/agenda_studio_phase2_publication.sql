-- C07/C08: approval-triggered publication into existing Library records.
-- No automatic tenant assignment, new privilege, broader share or activation.
-- Service fetches the immutable staged bytes, writes without overwrite to the
-- deterministic destination, re-reads the stored object, then commits evidence.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_publication_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE convay_private.studio_publication_policy(
 tenant_id uuid PRIMARY KEY REFERENCES convay_private.tenants(id), enabled boolean NOT NULL DEFAULT false,
 doc_type text NOT NULL CHECK(length(btrim(doc_type)) BETWEEN 1 AND 180)
);
CREATE TABLE convay_private.studio_publication_intent(
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,tenant_id uuid NOT NULL,
 entity_key text NOT NULL CHECK(entity_key IN ('bms.documents','bms.docversions','bms.doc.access')),record_id text NOT NULL,
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id)
);
ALTER TABLE convay_private.studio_publication_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_publication_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_publication_policy,convay_private.studio_publication_intent FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE convay_private.studio_publications ADD COLUMN claim_sha256 text,
 ADD COLUMN destination_version text, ADD COLUMN registration_receipt jsonb,
 ADD CONSTRAINT studio_publication_claim_hash CHECK(claim_sha256 IS NULL OR claim_sha256 ~ '^[0-9a-f]{64}$'),
 ADD CONSTRAINT studio_publication_registration_evidence CHECK((state='registered')=(destination_version IS NOT NULL AND registration_receipt IS NOT NULL));
CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid() THEN
   DELETE FROM convay_private.studio_meeting_link_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN
    PERFORM convay_private.studio_validate_meeting_pin(NEW);
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key IN ('bms.documents','bms.docversions','bms.doc.access') AND NEW.created_by=auth.uid()
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_view')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_upload')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_approve')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_share')
   AND convay_private.studio_tenant_enabled(NEW.tenant_id) THEN
   DELETE FROM convay_private.studio_publication_intent i WHERE i.transaction_id=txid_current() AND i.backend_pid=pg_backend_pid()
    AND i.actor_id=auth.uid() AND i.tenant_id=NEW.tenant_id AND i.entity_key=NEW.entity_key AND i.record_id=NEW.record_id
    AND i.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;



CREATE FUNCTION convay_private.studio_publication_owner_allowed(p_tenant uuid,p_root text,p_version int,p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT p_actor IS NOT NULL AND convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,p_actor) IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['doc_view','doc_upload','doc_approve','doc_share']) AS x(code) WHERE NOT convay_private.studio_user_has_grant(p_tenant,p_actor,x.code))
$$;
REVOKE ALL ON FUNCTION convay_private.studio_publication_owner_allowed(uuid,text,int,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_publication_claim(p_tenant uuid,p_upload uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE p convay_private.studio_publications; v convay_private.studio_versions; s convay_private.studio_snapshots; u convay_private.studio_uploads;
 policy convay_private.studio_publication_policy; candidate uuid; owner uuid; owner_name text; conf text; rank int; pins jsonb; viewers jsonb; dest text; to_count int; ok_count int;
BEGIN
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled AND phase2_publication_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO policy FROM convay_private.studio_publication_policy WHERE tenant_id=p_tenant AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Existing Library policy not certified' USING ERRCODE='23503';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approved publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p.root_id AND version_no=p.version_no FOR SHARE;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p.root_id AND version_no=p.version_no FOR SHARE;
 SELECT * INTO STRICT u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND upload_id=p_upload AND root_id=p.root_id FOR SHARE;
 SELECT count(*),count(*) FILTER(WHERE d.decision='approved') INTO to_count,ok_count FROM convay_private.studio_recipients r LEFT JOIN convay_private.studio_decisions d ON d.tenant_id=r.tenant_id AND d.root_id=r.root_id AND d.version_no=r.version_no AND d.user_id=r.user_id WHERE r.tenant_id=p_tenant AND r.root_id=p.root_id AND r.version_no=p.version_no AND r.kind='to';
 IF v.state IS DISTINCT FROM 'Approved' OR v.archived_at IS NOT NULL OR to_count<1 OR to_count<>ok_count OR u.state IS DISTINCT FROM 'verified'
 OR s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(s.content->'root',s.content->'items',s.content->'root'->'agenda_studio',s.content->'links',s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Approved immutable publication unavailable' USING ERRCODE='23514';END IF;
 SELECT jsonb_agg(x ORDER BY x->>'agenda_id',x->>'id') INTO pins FROM jsonb_array_elements(s.content->'staged_attachments') x WHERE x->>'upload_id'=p_upload::text;
 IF pins IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(pins) x WHERE x->>'sha256' IS DISTINCT FROM u.sha256 OR x->>'file_name' IS DISTINCT FROM u.file_name OR x->>'mime_type' IS DISTINCT FROM u.mime_type OR x->>'bytes' IS DISTINCT FROM u.bytes::text)
 THEN RAISE EXCEPTION 'Approved attachment pins differ' USING ERRCODE='23514';END IF;
 SELECT max(convay_private.studio_confidentiality_rank(x->>'confidentiality')) INTO rank FROM (SELECT s.content->'root' x UNION ALL SELECT value FROM jsonb_array_elements(s.content->'items') WHERE value->>'id' IN (SELECT y->>'agenda_id' FROM jsonb_array_elements(pins) y)) rows;
 -- The existing certification covers Public/Internal only; never downgrade.
 conf:=CASE WHEN rank=convay_private.studio_confidentiality_rank('Public') THEN 'Public' WHEN rank=convay_private.studio_confidentiality_rank('Internal') THEN 'Internal' ELSE NULL END;
 IF conf IS NULL THEN RAISE EXCEPTION 'Classification mapping not certified' USING ERRCODE='23503';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id='agenda-staging' AND o.name=u.storage_path AND o.version=u.storage_version AND o.metadata->>'size'=u.bytes::text AND o.metadata->>'mimetype'=u.mime_type FOR SHARE OF o,b)
 OR NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id='convay-documents' AND NOT b.public AND b.file_size_limit>=u.bytes FOR SHARE)
 THEN RAISE EXCEPTION 'Exact private source or destination unavailable' USING ERRCODE='23503';END IF;
 IF s.content->'root'->>'owner_user_id' ~* '^[0-9a-f-]{36}$' THEN candidate:=(s.content->'root'->>'owner_user_id')::uuid;END IF;
 owner:=CASE WHEN convay_private.studio_publication_owner_allowed(p_tenant,p.root_id,p.version_no,candidate) THEN candidate WHEN convay_private.studio_publication_owner_allowed(p_tenant,p.root_id,p.version_no,v.created_by) THEN v.created_by END;
 IF owner IS NULL THEN RAISE EXCEPTION 'No existing authorized Library owner' USING ERRCODE='42501';END IF;
 SELECT display_name INTO STRICT owner_name FROM public.user_profiles WHERE user_id=owner AND account_status='active';
 -- Always include the owner grant. Existing unshared non-sensitive documents
 -- otherwise have tenant-wide access. Only currently eligible frozen users
 -- with existing doc_view can receive a view grant; no invented permissions.
 SELECT COALESCE(jsonb_agg(x ORDER BY x),'[]') INTO viewers FROM (
  SELECT owner x UNION SELECT r.user_id FROM convay_private.studio_recipients r
  WHERE r.tenant_id=p_tenant AND r.root_id=p.root_id AND r.version_no=p.version_no AND convay_private.studio_frozen_capacity(p_tenant,p.root_id,p.version_no,r.user_id) IS NOT NULL AND convay_private.studio_user_has_grant(p_tenant,r.user_id,'doc_view')
 ) members;
 dest:=p.document_id||'/'||p.document_version_id||'/original/'||p_upload::text;
 RETURN jsonb_build_object('tenant_id',p_tenant,'upload_id',p_upload,'root_id',p.root_id,'version_no',p.version_no,'owner_user_id',owner,'owner_name',owner_name,
 'document_id',p.document_id,'document_version_id',p.document_version_id,'doc_type',policy.doc_type,'folder_id',NULL,'confidentiality',conf,'viewers',viewers,
 'source_bucket','agenda-staging','source_path',u.storage_path,'source_version',u.storage_version,'destination_bucket','convay-documents','destination_path',dest,'sha256',u.sha256,'bytes',u.bytes,'file_name',u.file_name,'mime_type',u.mime_type,'pins',pins);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_publication_claim(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_agenda_publication_verified(p_tenant uuid,p_upload uuid,p_stage text,p_claim_sha256 text DEFAULT NULL,p_destination_version text DEFAULT NULL,p_bytes_b64 text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_sub text:=current_setting('request.jwt.claim.sub',true);old_claims text:=current_setting('request.jwt.claims',true);
 p convay_private.studio_publications; c jsonb; hash text; bytes bytea; owner uuid; name text; doc text; ver text; ref text; item jsonb; payload jsonb; key text; id text; viewer text; out jsonb;
BEGIN
 IF p_tenant IS NULL OR p_upload IS NULL OR p_stage IS NULL OR p_stage NOT IN ('resolve','commit','retry')
 OR (p_stage='resolve' AND (p_claim_sha256 IS NOT NULL OR p_destination_version IS NOT NULL OR p_bytes_b64 IS NOT NULL))
 OR (p_stage IN ('commit','retry') AND (p_claim_sha256 IS NULL OR p_claim_sha256 !~ '^[0-9a-f]{64}$'))
 OR (p_stage='commit' AND (p_destination_version IS NULL OR length(p_destination_version) NOT BETWEEN 1 AND 180 OR p_bytes_b64 IS NULL OR length(p_bytes_b64) NOT BETWEEN 4 AND 20971520 OR length(p_bytes_b64)%4<>0 OR p_bytes_b64 !~ '^[A-Za-z0-9+/]+={0,2}$'))
 OR (p_stage='retry' AND (p_destination_version IS NOT NULL OR p_bytes_b64 IS NOT NULL)) THEN RAISE EXCEPTION 'Invalid verified publication request' USING ERRCODE='22023';END IF;
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_publication_enabled AND phase2_workflow_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approved publication unavailable' USING ERRCODE='42501';END IF;
 IF p.state='registered' THEN
  IF p_stage<>'resolve' AND p_claim_sha256 IS DISTINCT FROM p.claim_sha256 THEN RAISE EXCEPTION 'Publication claim changed' USING ERRCODE='40001';END IF;
  IF p_stage='commit' AND (p_destination_version IS DISTINCT FROM p.destination_version OR encode(sha256(decode(p_bytes_b64,'base64')),'hex') IS DISTINCT FROM p.registration_receipt->>'sha256') THEN RAISE EXCEPTION 'Publication receipt evidence changed' USING ERRCODE='40001';END IF;
  RETURN jsonb_build_object('receipt',p.registration_receipt);
 END IF;
 IF p_stage='retry' THEN
  IF p.state<>'processing' OR p.claim_sha256 IS DISTINCT FROM p_claim_sha256 THEN RAISE EXCEPTION 'Exact processing claim required' USING ERRCODE='40001';END IF;
  UPDATE convay_private.studio_publications SET state='retry',next_attempt_at=statement_timestamp()+interval '1 minute'*least(60,greatest(1,p.attempt)),safe_error='Storage or registration retry required' WHERE tenant_id=p_tenant AND upload_id=p_upload;
  RETURN jsonb_build_object('state','retry','upload_id',p_upload);
 END IF;
 c:=convay_private.studio_publication_claim(p_tenant,p_upload);hash:=encode(sha256(convert_to(c::text,'UTF8')),'hex');
 IF p_stage='resolve' THEN
  IF p.state='processing' AND p.next_attempt_at>statement_timestamp() AND p.claim_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Publication claim changed' USING ERRCODE='40001';END IF;
  IF p.state='retry' AND p.next_attempt_at>statement_timestamp() THEN RAISE EXCEPTION 'Publication retry not due' USING ERRCODE='55000';END IF;
  IF p.state<>'processing' OR p.next_attempt_at<=statement_timestamp() THEN UPDATE convay_private.studio_publications SET state='processing',attempt=attempt+1,next_attempt_at=statement_timestamp()+interval '5 minutes',claim_sha256=hash,safe_error=NULL WHERE tenant_id=p_tenant AND upload_id=p_upload;END IF;
  RETURN jsonb_build_object('claim',c||jsonb_build_object('claim_sha256',hash));
 END IF;
 IF p.state<>'processing' OR p.claim_sha256 IS DISTINCT FROM hash OR p_claim_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Exact current publication claim required' USING ERRCODE='40001';END IF;
 bytes:=decode(p_bytes_b64,'base64');
 IF octet_length(bytes)::bigint IS DISTINCT FROM (c->>'bytes')::bigint OR encode(sha256(bytes),'hex') IS DISTINCT FROM c->>'sha256'
 OR NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id='convay-documents' AND o.name=c->>'destination_path' AND o.version=p_destination_version AND o.metadata->>'size'=c->>'bytes' AND o.metadata->>'mimetype'=c->>'mime_type' FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Verified destination bytes or version mismatch' USING ERRCODE='23514';END IF;
 owner:=(c->>'owner_user_id')::uuid;name:=c->>'owner_name';doc:=p.document_id;ver:=p.document_version_id;ref:='file:'||doc||':'||ver;
 PERFORM set_config('request.jwt.claim.sub',owner::text,true);PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner,'role','authenticated')::text,true);
 IF auth.uid() IS DISTINCT FROM owner THEN RAISE EXCEPTION 'Existing Library actor unavailable' USING ERRCODE='42501';END IF;
 -- One transaction, with existing state/ownership triggers and exact scoped
 -- insertion intents. Never use upsert to replace another document or version.
 FOR item IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  jsonb_build_object('key','bms.documents','id',doc,'payload',jsonb_build_object('id',doc,'doc_id',doc,'doc_name',c->>'file_name','doc_number',doc,'doc_type',c->>'doc_type','related_meeting','','related_agenda',p.root_id,'owner',name,'version','1.0','confidentiality',c->>'confidentiality','effective_date','','expiry_date','','acknowledgement_required','No','approval_status','Approved','created_at',statement_timestamp(),'file_name',c->>'file_name','mime_type',c->>'mime_type','file_size',c->'bytes','original_file_ref',ref,'content_type','uploaded','workflow_status','Approved','current_version_id',ver,'folder_id',NULL,'studio_source_upload_id',p_upload,'studio_source_root_id',p.root_id,'studio_source_version_no',p.version_no)),
  jsonb_build_object('key','bms.docversions','id',ver,'payload',jsonb_build_object('id',ver,'version_id',ver,'document_id',doc,'document_name',c->>'file_name','version_number','1.0','change_summary','Approved agenda attachment','created_by',name,'created_at',statement_timestamp(),'approval_status','Approved','original_file_ref',ref,'snapshot_type','publish','file_size',c->'bytes','checksum',c->>'sha256','is_approved',true))
 )) LOOP
  key:=item->>'key';id:=item->>'id';payload:=item->'payload';
  INSERT INTO convay_private.studio_publication_intent VALUES(txid_current(),pg_backend_pid(),owner,p_tenant,key,id,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES(key,id,p_tenant,owner,payload);
  DELETE FROM convay_private.studio_publication_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND entity_key=key AND record_id=id;
 END LOOP;
 FOR viewer IN SELECT value FROM jsonb_array_elements_text(c->'viewers') LOOP
  id:='DA-STUDIO-'||md5(doc||':'||viewer);payload:=jsonb_build_object('id',id,'document_id',doc,'subject_type','user','subject_id',viewer,'permission','view','granted_by',name,'granted_at',statement_timestamp());
  INSERT INTO convay_private.studio_publication_intent VALUES(txid_current(),pg_backend_pid(),owner,p_tenant,'bms.doc.access',id,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES('bms.doc.access',id,p_tenant,owner,payload);
  DELETE FROM convay_private.studio_publication_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND entity_key='bms.doc.access' AND record_id=id;
 END LOOP;
 INSERT INTO public.convay_document_content(id,document_id,version_id,content_type,storage_path,mime_type,file_name,size)
 VALUES(ref,doc,ver,'original_file',c->>'destination_path',c->>'mime_type',c->>'file_name',(c->>'bytes')::bigint);
 IF NOT convay_private.studio_library_actor_allowed(p_tenant,owner,doc) OR NOT COALESCE(convay_private.document_scope_authorized(doc,'view'),false) THEN RAISE EXCEPTION 'Registered Library ownership not confirmed' USING ERRCODE='42501';END IF;
 out:=jsonb_build_object('state','registered','tenant_id',p_tenant,'upload_id',p_upload,'root_id',p.root_id,'version_no',p.version_no,'document_id',doc,'document_version_id',ver,'sha256',c->>'sha256','destination_path',c->>'destination_path','destination_version',p_destination_version,'registered_at',statement_timestamp());
 UPDATE convay_private.studio_publications SET state='registered',registered_at=statement_timestamp(),destination_version=p_destination_version,registration_receipt=out,safe_error=NULL WHERE tenant_id=p_tenant AND upload_id=p_upload;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN jsonb_build_object('receipt',out);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_publication_verified(uuid,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_publication_verified(uuid,uuid,text,text,text,text) TO service_role;

-- Trusted worker reads the exact provider version on both sides of its byte
-- readback. The claim and existing scope are checked again, not client supplied.
CREATE FUNCTION public.convay_agenda_publication_destination_version(p_tenant uuid,p_upload uuid,p_claim_sha256 text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p convay_private.studio_publications; c jsonb; v text;
BEGIN
 IF p_tenant IS NULL OR p_upload IS NULL OR p_claim_sha256 IS NULL OR p_claim_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid publication identity' USING ERRCODE='22023';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND OR p.state<>'processing' OR p.claim_sha256 IS DISTINCT FROM p_claim_sha256 THEN RAISE EXCEPTION 'Exact processing claim required' USING ERRCODE='40001';END IF;
 c:=convay_private.studio_publication_claim(p_tenant,p_upload);
 IF encode(sha256(convert_to(c::text,'UTF8')),'hex') IS DISTINCT FROM p_claim_sha256 THEN RAISE EXCEPTION 'Publication claim changed' USING ERRCODE='40001';END IF;
 SELECT o.version INTO v FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
 WHERE o.bucket_id='convay-documents' AND o.name=c->>'destination_path' AND o.metadata->>'size'=c->>'bytes' AND o.metadata->>'mimetype'=c->>'mime_type' FOR SHARE OF o,b;
 RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_publication_destination_version(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_publication_destination_version(uuid,uuid,text) TO service_role;

-- A bounded service-only queue reader. No activation or scheduled execution
-- is installed here. The verified worker still resolves and rechecks each item.
CREATE FUNCTION public.convay_agenda_publication_due(p_limit int DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 3 THEN RAISE EXCEPTION 'Invalid publication batch limit' USING ERRCODE='22023';END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_publication_enabled AND phase2_workflow_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('tenant_id',q.tenant_id,'upload_id',q.upload_id) ORDER BY q.next_attempt_at,q.tenant_id,q.upload_id),'[]'::jsonb)
 FROM (SELECT p.tenant_id,p.upload_id,p.next_attempt_at FROM convay_private.studio_publications p
 JOIN convay_private.studio_publication_policy pol ON pol.tenant_id=p.tenant_id AND pol.enabled
 WHERE p.state IN ('queued','retry','processing') AND p.next_attempt_at<=statement_timestamp() AND convay_private.studio_tenant_enabled(p.tenant_id)
 ORDER BY p.next_attempt_at,p.tenant_id,p.upload_id LIMIT p_limit) q);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_publication_due(int) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_publication_due(int) TO service_role;
