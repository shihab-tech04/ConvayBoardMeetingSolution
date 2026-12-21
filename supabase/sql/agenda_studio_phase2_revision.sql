
-- Preserve one immutable upload identity across a lineage. Only exact links
-- copied from the immediately preceding version may reuse an older upload.
ALTER TABLE convay_private.studio_uploads ADD CONSTRAINT studio_upload_root_identity UNIQUE(tenant_id,root_id,upload_id);
DO $$ DECLARE k text; n int; BEGIN
 SELECT count(*),min(conname) INTO n,k FROM pg_constraint WHERE contype='f' AND conrelid='convay_private.studio_attachment_link'::regclass AND confrelid='convay_private.studio_uploads'::regclass;
 IF n<>1 THEN RAISE EXCEPTION 'Unexpected attachment source constraint';END IF;
 EXECUTE format('ALTER TABLE convay_private.studio_attachment_link DROP CONSTRAINT %I',k);
END $$;
ALTER TABLE convay_private.studio_attachment_link ADD CONSTRAINT studio_staged_lineage_pin FOREIGN KEY(tenant_id,root_id,upload_id) REFERENCES convay_private.studio_uploads(tenant_id,root_id,upload_id) ON DELETE RESTRICT;
CREATE OR REPLACE FUNCTION convay_private.studio_guard_attachment_pin() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_tenant uuid;v_root text;v_version int;v_state text;v_archived timestamptz;u convay_private.studio_uploads%ROWTYPE;
BEGIN
 v_tenant:=CASE WHEN TG_OP='DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
 v_root:=CASE WHEN TG_OP='DELETE' THEN OLD.root_id ELSE NEW.root_id END;
 v_version:=CASE WHEN TG_OP='DELETE' THEN OLD.version_no ELSE NEW.version_no END;
 SELECT state,archived_at INTO v_state,v_archived FROM convay_private.studio_versions WHERE tenant_id=v_tenant AND root_id=v_root AND version_no=v_version;
 IF NOT FOUND OR v_state<>'Draft' OR v_archived IS NOT NULL THEN RAISE EXCEPTION 'Attachment pin is not editable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF TG_OP='UPDATE' AND (NEW.link_id,NEW.tenant_id,NEW.root_id,NEW.version_no,NEW.item_id,NEW.origin,NEW.upload_id,NEW.document_id,NEW.document_version_id,NEW.library_storage_path,NEW.library_storage_version,NEW.linked_at,NEW.linked_by,NEW.sha256,NEW.file_name,NEW.mime_type,NEW.bytes)
 IS DISTINCT FROM (OLD.link_id,OLD.tenant_id,OLD.root_id,OLD.version_no,OLD.item_id,OLD.origin,OLD.upload_id,OLD.document_id,OLD.document_version_id,OLD.library_storage_path,OLD.library_storage_version,OLD.linked_at,OLD.linked_by,OLD.sha256,OLD.file_name,OLD.mime_type,OLD.bytes) THEN
 RAISE EXCEPTION 'Attachment pin identity is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=v_tenant AND root_id=v_root AND upload_id=NEW.upload_id;
  IF NOT FOUND OR u.version_no>v_version OR (u.version_no<v_version AND NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v JOIN convay_private.studio_attachment_link b ON b.tenant_id=v.tenant_id AND b.root_id=v.root_id AND b.version_no=v.base_version WHERE v.tenant_id=v_tenant AND v.root_id=v_root AND v.version_no=v_version AND b.upload_id=NEW.upload_id AND b.origin='staged')) OR u.state<>'verified' OR (u.sha256,u.file_name,u.mime_type,u.bytes) IS DISTINCT FROM (NEW.sha256,NEW.file_name,NEW.mime_type,NEW.bytes) THEN
   RAISE EXCEPTION 'Verified staged file with matching metadata required' USING ERRCODE='23514'; END IF;
 END IF;
 -- Library origin must additionally pass exact current document/version ACL and checksum
 -- in the guarded dispatcher; this trigger does not establish that authority.
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_attachment_object(p_tenant uuid,p_root text,p_version int,p_item text,p_link uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; l convay_private.studio_attachment_link; u convay_private.studio_uploads; o jsonb;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 PERFORM convay_private.studio_require_item(tree,p_item);
 SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item AND link_id=p_link;
 IF NOT FOUND THEN RAISE EXCEPTION 'Attachment unavailable' USING ERRCODE='42501'; END IF;
 IF l.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<=p_version AND upload_id=l.upload_id AND state='verified' FOR SHARE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM storage.objects x JOIN storage.buckets b ON b.id=x.bucket_id WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.version=u.storage_version AND NOT b.public AND x.metadata->>'size'=l.bytes::text AND x.metadata->>'mimetype'=l.mime_type FOR SHARE OF x,b) THEN RAISE EXCEPTION 'Verified staged object unavailable' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('bucket','agenda-staging','storage_path',u.storage_path,'storage_version',u.storage_version,'sha256',l.sha256,'bytes',l.bytes,'mime_type',l.mime_type,'file_name',l.file_name);
 ELSE
  o:=convay_private.studio_library_resolve(p_tenant,l.document_id,l.document_version_id);
  IF (o->>'storage_path',o->>'storage_version',o->>'sha256',o->>'bytes',o->>'mime_type',o->>'file_name') IS DISTINCT FROM (l.library_storage_path,l.library_storage_version,l.sha256,l.bytes::text,l.mime_type,l.file_name) THEN RAISE EXCEPTION 'Pinned Library object changed' USING ERRCODE='23514'; END IF;
  RETURN o||jsonb_build_object('bucket','convay-documents');
 END IF;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_claim_transfer_ticket(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t convay_private.studio_transfer_tickets; h text; u convay_private.studio_uploads; l convay_private.studio_attachment_link;
 v convay_private.studio_versions; r public.convay_entity_records; now_at timestamptz;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 h:=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=h;
 IF NOT FOUND OR t.expires_at<=clock_timestamp() OR (p_method='PUT')<>(t.kind='upload') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 -- Canonical root -> version -> ticket/pin ordering; lock and re-read scope.
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=t.root_id AND tenant_id=t.tenant_id FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM t.actor_id OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR r.payload->>'studio_root_id' IS DISTINCT FROM t.root_id OR r.payload->>'studio_version_no' IS DISTINCT FROM t.version_no::text
  OR NULLIF(r.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM t.actor_id OR v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>r.revision
  OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_view')
  OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_submit') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t.tenant_id
  AND e.record_id=t.item_id AND e.created_by=t.actor_id AND e.payload->>'studio_root_id'=t.root_id AND e.payload->>'studio_version_no'=t.version_no::text
  AND e.payload->>'approval_status'='Draft' AND NULLIF(e.payload->>'archived_at','') IS NULL FOR SHARE) THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=h FOR UPDATE;
 now_at:=clock_timestamp();
 IF NOT FOUND OR t.expires_at<=now_at OR (t.kind='upload' AND t.consumed_at IS NOT NULL) THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 IF t.kind='upload' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no
   AND upload_id=t.upload_id AND creator_id=t.actor_id AND reserved_item_id=t.item_id AND state='reserved' FOR UPDATE;
  IF NOT FOUND OR (u.storage_path,u.bytes,u.mime_type,u.sha256) IS DISTINCT FROM (t.storage_path,t.bytes,t.mime_type,t.sha256)
   OR NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id=t.bucket AND NOT b.public AND b.file_size_limit BETWEEN t.bytes AND 15728640)
   OR EXISTS(SELECT 1 FROM storage.objects x WHERE x.bucket_id=t.bucket AND x.name=t.storage_path) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
  END IF;
  UPDATE convay_private.studio_transfer_tickets SET consumed_at=now_at WHERE ticket_hash=h;
 ELSE
  SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no
   AND item_id=t.item_id AND link_id=t.link_id FOR SHARE;
  IF NOT FOUND OR (l.bytes,l.mime_type,l.sha256) IS DISTINCT FROM (t.bytes,t.mime_type,t.sha256) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
  END IF;
  IF l.origin='staged' THEN
   IF t.bucket<>'agenda-staging' OR NOT EXISTS(SELECT 1 FROM convay_private.studio_uploads x WHERE x.tenant_id=t.tenant_id AND x.root_id=t.root_id
    AND x.version_no<=t.version_no AND x.upload_id=l.upload_id AND x.state='verified' AND x.storage_path=t.storage_path AND x.storage_version=t.storage_version FOR SHARE) THEN
    RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
  ELSE
   -- Recheck exact current document ACL for the persisted ticket actor, not
   -- merely their generic doc_view permission. No legacy or foreign grant.
   IF t.bucket<>'convay-documents' OR (l.library_storage_path,l.library_storage_version) IS DISTINCT FROM (t.storage_path,t.storage_version)
    OR NOT convay_private.studio_library_actor_allowed(t.tenant_id,t.actor_id,l.document_id)
    OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records a JOIN public.convay_entity_records b
      ON b.entity_key='bms.docversions' AND b.tenant_id=a.tenant_id AND b.record_id=l.document_version_id
      AND b.payload->>'document_id'=a.record_id AND b.payload->>'version_id'=b.record_id
      WHERE a.entity_key='bms.documents' AND a.tenant_id=t.tenant_id AND a.record_id=l.document_id
       AND a.payload->>'approval_status'='Approved' AND NULLIF(a.payload->>'archived_at','') IS NULL AND COALESCE(a.payload->>'workflow_status','')<>'Archived'
       AND b.payload->>'approval_status'='Approved' AND NULLIF(b.payload->>'archived_at','') IS NULL AND b.payload->>'checksum'=t.sha256 FOR SHARE OF a,b)
    OR NOT EXISTS(SELECT 1 FROM public.convay_document_content c WHERE c.id='file:'||l.document_id||':'||l.document_version_id
      AND c.document_id=l.document_id AND c.version_id=l.document_version_id AND c.content_type='original_file'
      AND c.storage_path=t.storage_path AND c.size=t.bytes AND c.mime_type=t.mime_type FOR SHARE) THEN
    RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM storage.objects x JOIN storage.buckets b ON b.id=x.bucket_id AND NOT b.public
    WHERE x.bucket_id=t.bucket AND x.name=t.storage_path AND x.version=t.storage_version
    AND x.metadata->>'size'=t.bytes::text AND x.metadata->>'mimetype'=t.mime_type FOR SHARE OF x,b) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN jsonb_build_object('tenant_id',t.tenant_id,'actor_id',t.actor_id,'root_id',t.root_id,'version_no',t.version_no,'item_id',t.item_id,
  'kind',t.kind,'upload_id',t.upload_id,'link_id',t.link_id,'bucket',t.bucket,'storage_path',t.storage_path,'storage_version',t.storage_version,
  'bytes',t.bytes,'mime_type',t.mime_type,'sha256',t.sha256,'expires_at',t.expires_at);
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_read_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb; h record; p jsonb; meta jsonb; snaps jsonb:='[]'; comments jsonb:='[]'; timeline jsonb:='[]';
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 meta:=root->'agenda_studio';
 FOR h IN SELECT version_no FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<p_version ORDER BY version_no LOOP
  p:=convay_private.studio_project_frozen_tree(p_tenant,p_root,h.version_no);
  snaps:=snaps||(p->'root'->'agenda_studio'->'snapshots');
  comments:=comments||(p->'root'->'agenda_studio'->'comments');
  timeline:=timeline||(p->'root'->'agenda_studio'->'timeline');
 END LOOP;
 root:=root||jsonb_build_object('agenda_studio',meta||jsonb_build_object('staged_attachments',staged,'snapshots',snaps,'comments',comments,'timeline',timeline));
 IF meta->'lifecycle_reopened'='true'::jsonb THEN root:=root||jsonb_build_object('approval_status','Reopened'); END IF;
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version);
END $$;

ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_operation_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_operation_round CHECK(operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore','version_create','version_reopen'));
ALTER TABLE convay_private.studio_events DROP CONSTRAINT studio_events_action_round;
ALTER TABLE convay_private.studio_events ADD CONSTRAINT studio_events_action_round CHECK(action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore','version_create','version_reopen'));

CREATE FUNCTION convay_private.studio_dispatch_revision(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions; sn convay_private.studio_snapshots;
 prior convay_private.studio_requests; e public.convay_entity_records; op text; exp bigint; hash text; actor_name text; reason text; payload_next jsonb; meta jsonb; frozen jsonb;
 o jsonb; n int; next_ver int; target bigint; root_rev bigint; pin record; h jsonb; rec jsonb; saved jsonb;
BEGIN
 IF p_operation IS NULL OR p_operation NOT IN ('version_create','version_reopen','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid revision envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'Authorized revision scope required' USING ERRCODE='42501'; END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 op:=CASE WHEN p_operation='result' THEN args->>'expected_operation' ELSE p_operation END;
 IF op IS NULL OR op NOT IN ('version_create','version_reopen') THEN RAISE EXCEPTION 'Exact revision operation required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS DISTINCT FROM 'maker' THEN RAISE EXCEPTION 'Authorized source maker required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||op||':'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation=op AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact source receipt required' USING ERRCODE='22023';END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'code','UNKNOWN_COMMIT','status','unknown','outcome','unknown','request_id',req,'operation',op,'root_id',r,'version_no',ver,'retryable',true); END IF;
 ELSE
  exp:=convay_private.studio_parse_revision(p_request->'expected_revision');
  IF args->'from_version' IS DISTINCT FROM to_jsonb(ver) THEN RAISE EXCEPTION 'Exact source version required' USING ERRCODE='22023'; END IF;
  IF op='version_create' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('from_version','from_status','target_status'))
   OR args->>'from_status' NOT IN ('Approved','Rejected','Revision Requested') OR args->>'target_status' IS DISTINCT FROM (CASE WHEN args->>'from_status'='Revision Requested' THEN 'Revision Requested' ELSE 'Reopened' END)
   THEN RAISE EXCEPTION 'Invalid revision transition' USING ERRCODE='22023'; END IF;
  ELSE
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('from_version','reason')) OR jsonb_typeof(args->'reason') IS DISTINCT FROM 'string'
   OR length(convay_private.studio_js_trim(args->>'reason'))>4000 THEN RAISE EXCEPTION 'Invalid reopen reason' USING ERRCODE='22023';END IF;
   reason:=convay_private.studio_js_trim(args->>'reason');
  END IF;
  hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL THEN
  IF prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR (p_operation<>'result' AND prior.input_hash IS DISTINCT FROM hash)
   THEN RAISE EXCEPTION 'Revision receipt identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result||jsonb_build_object('status','committed','draft_status','Draft');
 END IF;
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current registry unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver FOR UPDATE;
 IF v.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Source revision conflict' USING ERRCODE='40001'; END IF;
 IF v.created_by IS DISTINCT FROM a OR v.archived_at IS NOT NULL OR v.state NOT IN ('Approved','Rejected','Revision Requested')
 OR (op='version_create' AND args->>'from_status' IS DISTINCT FROM v.state)
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 THEN RAISE EXCEPTION 'Current terminal source with no newer draft required' USING ERRCODE='23514'; END IF;
 IF v.state='Approved' AND NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing reopen authority required' USING ERRCODE='42501'; END IF;
 PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY x.record_id COLLATE "C" FOR UPDATE;
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r;
 IF n<>1+jsonb_array_length(sn.content->'items') OR EXISTS(SELECT 1 FROM public.convay_entity_records z WHERE z.entity_key='bms.meetingAgendaLinks' AND z.payload->>'agenda_id' IN
 (SELECT x.record_id FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r))
 THEN RAISE EXCEPTION 'Bound agenda or inconsistent source tree' USING ERRCODE='23514'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current maker required' USING ERRCODE='42501';END IF;
 next_ver:=ver+1;
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,base_version,state,created_by,revision) VALUES(p_tenant,r,next_ver,ver,'Draft',a,v.revision+1);
 meta:=sn.content->'root'->'agenda_studio';
 -- Revalidate exact frozen recipients under current authorization; never
 -- silently replace a revoked checker or copy a changed Library pin.
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(sn.content->'root'->>'governance_body_id',''),sn.content->'root'->>'confidentiality',
 (SELECT COALESCE(jsonb_agg(x->>'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_to') x),
 (SELECT COALESCE(jsonb_agg(x->>'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_cc') x));
 meta:=convay_private.studio_clear_template(meta||jsonb_build_object('business_version',next_ver,'round_version',next_ver,'round_decisions','[]'::jsonb,
 'recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'staged_attachments','[]'::jsonb,
 'approved_version',NULL,'lifecycle_reopened',op='version_reopen' OR v.state<>'Revision Requested'));
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  frozen:=CASE WHEN e.record_id=r THEN sn.content->'root' ELSE (SELECT x FROM jsonb_array_elements(sn.content->'items') x WHERE x->>'id'=e.record_id) END;
  IF frozen IS NULL OR e.created_by IS DISTINCT FROM a OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM v.state OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL OR NULLIF(e.payload->>'archived_at','') IS NOT NULL
   OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(frozen)
  THEN RAISE EXCEPTION 'Source registry differs from frozen version' USING ERRCODE='23514'; END IF;
  h:=COALESCE(e.payload->'approval_history','[]');
  IF jsonb_typeof(h)<>'array' THEN RAISE EXCEPTION 'Invalid approval history' USING ERRCODE='23514';END IF;
  payload_next:=e.payload||jsonb_build_object('studio_version_no',next_ver,'approval_status','Draft','meeting_readiness','In Review','updated_at',statement_timestamp(),'updated_by',actor_name,
   'approval_history',h||jsonb_build_array(jsonb_build_object('status','Draft','prev_status',v.state,'action','new_version_draft','actor',actor_name,'actor_id',a,'at',statement_timestamp(),'reason',reason)));
  IF e.record_id=r THEN payload_next:=payload_next||jsonb_build_object('agenda_studio',meta);END IF;
  target:=CASE WHEN e.record_id=r THEN greatest(e.revision+1,v.revision+1) ELSE e.revision+1 END;
  INSERT INTO convay_private.studio_revision_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,r,ver,e.record_id,e.revision,target,encode(sha256(convert_to(payload_next::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=payload_next WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Revision authority not consumed' USING ERRCODE='40001'; END IF;
  IF e.record_id=r THEN root_rev:=target;END IF;
 END LOOP;
 UPDATE convay_private.studio_versions SET revision=root_rev WHERE tenant_id=p_tenant AND root_id=r AND version_no=next_ver;
 IF (SELECT count(*) FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver)<>jsonb_array_length(sn.content->'links')+jsonb_array_length(sn.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Frozen attachment associations diverged' USING ERRCODE='23514';END IF;
 INSERT INTO convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes)
 SELECT tenant_id,root_id,next_ver,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes
 FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 FOR pin IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=next_ver ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,r,next_ver,pin.item_id,pin.link_id);
 END LOOP;
 saved:=convay_private.studio_read_draft(p_tenant,r,next_ver);
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status','Draft','request_id',req,'operation',op,'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',root_rev::text,'server_time',statement_timestamp(),
 'data',saved||jsonb_build_object('version_no',next_ver,'base_version_no',ver,'approval_status',saved->'root'->>'approval_status','committed',true));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,op,req,r,ver,hash,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,r,next_ver,a,op,jsonb_build_object('request_id',req,'base_version_no',ver,'status_from',v.state,'status_to','Draft','reason',reason));
 RETURN o||jsonb_build_object('status','committed','draft_status','Draft');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_revision(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
