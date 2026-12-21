-- C05 frozen attachments: exact version, immutable pin and current participant.
-- Existing draft tickets retain their original semantics and cannot turn into
-- frozen tickets. No public bucket, new role or implicit latest-version lookup.
ALTER TABLE convay_private.studio_transfer_tickets ADD COLUMN frozen_read boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT studio_frozen_ticket_read_only CHECK(NOT frozen_read OR kind='download');

CREATE FUNCTION convay_private.studio_frozen_attachment_claim(p_tenant uuid,p_root text,p_version int,p_actor uuid,p_item text,p_link uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s convay_private.studio_snapshots; l convay_private.studio_attachment_link; u convay_private.studio_uploads; pin jsonb; path text; provider_version text; bucket text;
BEGIN
 IF NOT convay_private.studio_c05_browser_enabled(p_tenant) OR convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,p_actor) IS NULL THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(s.content->'root',s.content->'items',s.content->'root'->'agenda_studio',s.content->'links',s.content->'staged_attachments')
 OR (p_item<>p_root AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.content->'items') x WHERE x->>'id'=p_item)) THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT x INTO pin FROM jsonb_array_elements((s.content->'links')||(s.content->'staged_attachments')) x WHERE x->>'id'=p_link::text AND x->>'agenda_id'=p_item;
 IF NOT FOUND THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item AND link_id=p_link FOR SHARE;
 IF NOT FOUND OR (l.origin,l.sha256,l.bytes::text,l.mime_type,l.file_name) IS DISTINCT FROM (pin->>'origin',pin->>'sha256',pin->>'bytes',pin->>'mime_type',pin->>'file_name')
 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 IF l.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<=p_version AND upload_id=l.upload_id AND state='verified' FOR SHARE;
  IF NOT FOUND OR pin->>'upload_id' IS DISTINCT FROM u.upload_id::text OR (u.sha256,u.bytes,u.mime_type,u.file_name) IS DISTINCT FROM (l.sha256,l.bytes,l.mime_type,l.file_name)
  THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
  bucket:='agenda-staging';path:=u.storage_path;provider_version:=u.storage_version;
 ELSE
  IF (l.document_id,l.document_version_id) IS DISTINCT FROM (pin->>'document_id',pin->>'document_version_id')
   OR NOT convay_private.studio_library_actor_allowed(p_tenant,p_actor,l.document_id)
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records d JOIN public.convay_entity_records dv ON dv.entity_key='bms.docversions' AND dv.tenant_id=d.tenant_id AND dv.record_id=l.document_version_id AND dv.payload->>'document_id'=d.record_id AND dv.payload->>'version_id'=dv.record_id
    JOIN public.convay_document_content c ON c.id='file:'||d.record_id||':'||dv.record_id AND c.document_id=d.record_id AND c.version_id=dv.record_id AND c.content_type='original_file'
    WHERE d.entity_key='bms.documents' AND d.tenant_id=p_tenant AND d.record_id=l.document_id AND d.payload->>'doc_id'=d.record_id
     AND d.payload->>'approval_status'='Approved' AND dv.payload->>'approval_status'='Approved' AND NULLIF(d.payload->>'archived_at','') IS NULL AND COALESCE(d.payload->>'workflow_status','')<>'Archived' AND NULLIF(dv.payload->>'archived_at','') IS NULL
     AND dv.payload->>'checksum'=l.sha256 AND c.storage_path=l.library_storage_path AND c.size=l.bytes AND c.mime_type=l.mime_type AND c.file_name=l.file_name FOR SHARE OF d,dv,c)
  THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
  bucket:='convay-documents';path:=l.library_storage_path;provider_version:=l.library_storage_version;
 END IF;
 IF NULLIF(provider_version,'') IS NULL OR NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id=bucket AND o.name=path AND o.version=provider_version AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 RETURN jsonb_build_object('kind','download','tenant_id',p_tenant,'actor_id',p_actor,'root_id',p_root,'version_no',p_version,'item_id',p_item,'link_id',p_link,'upload_id',NULL,'bucket',bucket,'storage_path',path,'storage_version',provider_version,'bytes',l.bytes,'mime_type',l.mime_type,'sha256',l.sha256);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_frozen_attachment_claim(uuid,text,int,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_frozen_attachment_read(p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t uuid; r text; v int; args jsonb; pin jsonb; s convay_private.studio_snapshots; c jsonb; token text; issued timestamptz; expires timestamptz; candidates uuid[];
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR p_request->>'expected_revision' IS NOT NULL OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact frozen attachment request required' USING ERRCODE='22023';END IF;
 r:=p_request->>'root_id';v:=(p_request->>'version_no')::int;args:=p_request->'args';
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('upload_id','item_id','link_id'))
 OR NOT ((args ? 'upload_id' AND NOT(args ? 'item_id' OR args ? 'link_id') AND jsonb_typeof(args->'upload_id')='string') OR (NOT(args ? 'upload_id') AND jsonb_typeof(args->'item_id')='string' AND jsonb_typeof(args->'link_id')='string'))
 THEN RAISE EXCEPTION 'Exact frozen attachment identity required' USING ERRCODE='22023';END IF;
 SELECT array_agg(z.tenant_id) INTO candidates FROM convay_private.studio_snapshots z WHERE z.root_id=r AND z.version_no=v AND (p_request->>'tenant_id' IS NULL OR z.tenant_id::text=p_request->>'tenant_id') AND convay_private.studio_frozen_capacity(z.tenant_id,r,v,a) IS NOT NULL;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 t:=candidates[1];
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=t AND root_id=r AND version_no=v;
 SELECT x INTO pin FROM jsonb_array_elements((s.content->'links')||(s.content->'staged_attachments')) x WHERE
 CASE WHEN args ? 'upload_id' THEN x->>'origin'='staged' AND x->>'upload_id'=args->>'upload_id' ELSE x->>'id'=args->>'link_id' AND x->>'agenda_id'=args->>'item_id' END ORDER BY x->>'id' LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 c:=convay_private.studio_frozen_attachment_claim(t,r,v,a,pin->>'agenda_id',(pin->>'id')::uuid);
 IF c->>'bucket'='convay-documents' AND NOT COALESCE(convay_private.document_scope_authorized(pin->>'document_id','view'),false) THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');issued:=clock_timestamp();expires:=issued+interval '5 minutes';
 INSERT INTO convay_private.studio_transfer_tickets(ticket_hash,tenant_id,root_id,version_no,actor_id,item_id,kind,link_id,bucket,storage_path,storage_version,bytes,mime_type,sha256,issued_at,expires_at,frozen_read)
 VALUES(encode(sha256(convert_to(token,'UTF8')),'hex'),t,r,v,a,c->>'item_id','download',(c->>'link_id')::uuid,c->>'bucket',c->>'storage_path',c->>'storage_version',(c->>'bytes')::bigint,c->>'mime_type',c->>'sha256',issued,expires,true);
 RETURN jsonb_build_object('ok',true,'operation','attachment_read','request_id',p_request->>'request_id','root_id',r,'version_no',v,'tenant_id',t,'actor_id',a,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',jsonb_build_object('download_url',convay_private.studio_transfer_origin()||'/functions/v1/convay-agenda-transfer?ticket='||token,'expires_at',expires,'link_id',c->>'link_id'));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_frozen_attachment_read(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_claim_frozen_ticket(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t convay_private.studio_transfer_tickets; c jsonb;
BEGIN
 IF p_method IS DISTINCT FROM 'GET' THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') AND frozen_read;
 IF NOT FOUND OR t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 c:=convay_private.studio_frozen_attachment_claim(t.tenant_id,t.root_id,t.version_no,t.actor_id,t.item_id,t.link_id);
 IF (c->>'bucket',c->>'storage_path',c->>'storage_version',c->>'bytes',c->>'mime_type',c->>'sha256') IS DISTINCT FROM (t.bucket,t.storage_path,t.storage_version,t.bytes::text,t.mime_type,t.sha256) OR t.expires_at<=clock_timestamp()
 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 RETURN c||jsonb_build_object('expires_at',t.expires_at);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_claim_frozen_ticket(text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- These phase flags remain false until the missing certified send/storage and
  -- consumer integration exists. Operation names never confer action authority.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false);
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 -- Exact frozen reads use participant authorization, never maker draft scope.
 IF p_operation='attachment_read' AND EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.root_id=p_request->>'root_id' AND s.version_no::text=p_request->>'version_no') THEN
  RETURN convay_private.studio_frozen_attachment_read(p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;


CREATE OR REPLACE FUNCTION public.convay_agenda_transfer_claim(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET')
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_transfer_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') AND frozen_read) THEN
  RETURN convay_private.studio_claim_frozen_ticket(p_token,p_method);
 END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_upload_recovery_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')) THEN
  RETURN convay_private.studio_claim_upload_recovery(p_token,p_method);
 END IF;
 SELECT x.tenant_id INTO t FROM convay_private.studio_transfer_tickets x
 WHERE x.ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF t IS NULL OR NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 q:=convay_private.studio_claim_transfer_ticket(p_token,p_method);
 IF q->>'tenant_id' IS DISTINCT FROM t::text OR NOT convay_private.studio_tenant_enabled(t)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 RETURN q;
END $$;
