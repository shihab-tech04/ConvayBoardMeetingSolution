-- C05 candidate browser entry. The provider URL is server-controlled and
-- disabled by default. No actual origin, bucket or tenant is provisioned.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN private_transfer_origin text
 CHECK(private_transfer_origin IS NULL OR private_transfer_origin ~ '^https://[a-z0-9-]+[.]supabase[.]co$'),
 ADD COLUMN c05_browser_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION convay_private.studio_transfer_origin() RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT private_transfer_origin FROM convay_private.studio_runtime_contract WHERE singleton
$$;
CREATE FUNCTION convay_private.studio_c05_browser_enabled(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.studio_tenant_enabled(p_tenant) AND EXISTS(
 SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled AND c05_browser_enabled AND private_transfer_origin IS NOT NULL)
 AND EXISTS(SELECT 1 FROM storage.buckets WHERE id='agenda-staging' AND NOT public AND file_size_limit=15728640)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_transfer_origin(),convay_private.studio_c05_browser_enabled(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Recovery capabilities are distinct from single-use write capabilities.
-- They can only read and compare the already stored object, never overwrite.
CREATE TABLE convay_private.studio_upload_recovery_tickets (
 ticket_hash text PRIMARY KEY CHECK(ticket_hash ~ '^[0-9a-f]{64}(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); o jsonb; data jsonb; args jsonb:=p_request->'args'; ticket jsonb; r text; ver int; u convay_private.studio_uploads; origin text;
BEGIN
 IF NOT convay_private.studio_c05_browser_enabled(p_tenant) THEN RAISE EXCEPTION 'C05 transport unavailable' USING ERRCODE='23503';END IF;
 origin:=convay_private.studio_transfer_origin();
 IF p_operation='attachment_complete' OR (p_operation='attachment_link' AND args->>'origin'='library') THEN
  -- Raw browser RPC cannot submit byte or Office verification evidence.
  RAISE EXCEPTION 'Authenticated verified-byte Edge route required' USING ERRCODE='23503';
 END IF;
 IF p_operation='result' THEN
  IF args->>'expected_operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Reservation receipt required' USING ERRCODE='22023';END IF;
  o:=convay_private.studio_dispatch_phase1(p_tenant,p_operation,p_request);
 ELSIF p_operation IN ('attachment_reserve','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  o:=convay_private.studio_dispatch_phase1_transfer(p_tenant,p_operation,p_request,NULL,NULL,NULL);
 ELSE RAISE EXCEPTION 'Unsupported C05 browser operation' USING ERRCODE='22023';END IF;
 IF o->'ok' IS DISTINCT FROM 'true'::jsonb THEN RETURN o;END IF;
 r:=o->>'root_id';ver:=(o->>'version_no')::int;data:=o->'data';
 IF p_operation IN ('attachment_reserve','result') THEN
  IF o->'committed' IS DISTINCT FROM 'true'::jsonb OR o->>'operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Invalid reservation receipt' USING ERRCODE='23514';END IF;
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND upload_id=(data->>'upload_id')::uuid AND creator_id=a FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation unavailable' USING ERRCODE='42501';END IF;
  -- Expired tickets are replaced, never persisted in the immutable receipt.
  ticket:=convay_private.studio_issue_upload_or_recovery(p_tenant,r,ver,u.reserved_item_id,u.upload_id);
  data:=data||jsonb_build_object('upload_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at');
 ELSIF p_operation='attachment_read' THEN
  ticket:=convay_private.studio_issue_transfer_ticket(p_tenant,r,ver,data->>'item_id','download',NULL,(data->>'link_id')::uuid);
  -- No provider metadata or bearer credential in audit rows.
  data:=jsonb_build_object('download_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at','link_id',data->'link_id');
 END IF;
 RETURN o||jsonb_build_object('data',data);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_c05_browser_entry(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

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
),
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 upload_id uuid NOT NULL, storage_version text NOT NULL CHECK(storage_version<>''),
 expires_at timestamptz NOT NULL,
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT
);
ALTER TABLE convay_private.studio_upload_recovery_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_upload_recovery_tickets FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX studio_recovery_expiry_idx ON convay_private.studio_upload_recovery_tickets(expires_at);

CREATE FUNCTION convay_private.studio_claim_upload_recovery(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $
DECLARE t convay_private.studio_upload_recovery_tickets; u convay_private.studio_uploads; v convay_private.studio_versions; r public.convay_entity_records;
BEGIN
 IF p_method IS DISTINCT FROM 'PUT' OR p_token IS NULL OR p_token !~ '^[0-9a-f]{64}(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); o jsonb; data jsonb; args jsonb:=p_request->'args'; ticket jsonb; r text; ver int; u convay_private.studio_uploads; origin text;
BEGIN
 IF NOT convay_private.studio_c05_browser_enabled(p_tenant) THEN RAISE EXCEPTION 'C05 transport unavailable' USING ERRCODE='23503';END IF;
 origin:=convay_private.studio_transfer_origin();
 IF p_operation='attachment_complete' OR (p_operation='attachment_link' AND args->>'origin'='library') THEN
  -- Raw browser RPC cannot submit byte or Office verification evidence.
  RAISE EXCEPTION 'Authenticated verified-byte Edge route required' USING ERRCODE='23503';
 END IF;
 IF p_operation='result' THEN
  IF args->>'expected_operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Reservation receipt required' USING ERRCODE='22023';END IF;
  o:=convay_private.studio_dispatch_phase1(p_tenant,p_operation,p_request);
 ELSIF p_operation IN ('attachment_reserve','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  o:=convay_private.studio_dispatch_phase1_transfer(p_tenant,p_operation,p_request,NULL,NULL,NULL);
 ELSE RAISE EXCEPTION 'Unsupported C05 browser operation' USING ERRCODE='22023';END IF;
 IF o->'ok' IS DISTINCT FROM 'true'::jsonb THEN RETURN o;END IF;
 r:=o->>'root_id';ver:=(o->>'version_no')::int;data:=o->'data';
 IF p_operation IN ('attachment_reserve','result') THEN
  IF o->'committed' IS DISTINCT FROM 'true'::jsonb OR o->>'operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Invalid reservation receipt' USING ERRCODE='23514';END IF;
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND upload_id=(data->>'upload_id')::uuid AND creator_id=a FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation unavailable' USING ERRCODE='42501';END IF;
  -- Expired tickets are replaced, never persisted in the immutable receipt.
  ticket:=convay_private.studio_issue_transfer_ticket(p_tenant,r,ver,u.reserved_item_id,'upload',u.upload_id,NULL);
  data:=data||jsonb_build_object('upload_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at');
 ELSIF p_operation='attachment_read' THEN
  ticket:=convay_private.studio_issue_transfer_ticket(p_tenant,r,ver,data->>'item_id','download',NULL,(data->>'link_id')::uuid);
  -- No provider metadata or bearer credential in audit rows.
  data:=jsonb_build_object('download_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at','link_id',data->'link_id');
 END IF;
 RETURN o||jsonb_build_object('data',data);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_c05_browser_entry(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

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
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO t FROM convay_private.studio_upload_recovery_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF NOT FOUND OR t.expires_at<=clock_timestamp() OR NOT convay_private.studio_c05_browser_enabled(t.tenant_id) THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t.tenant_id AND record_id=t.root_id FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM t.actor_id OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR r.payload->>'studio_version_no' IS DISTINCT FROM t.version_no::text OR NULLIF(r.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM t.actor_id OR v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>r.revision
 OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_view')
 OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_submit') THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no AND upload_id=t.upload_id AND creator_id=t.actor_id AND state IN ('reserved','verified') FOR SHARE;
 IF NOT FOUND OR (u.state='verified' AND u.storage_version IS DISTINCT FROM t.storage_version)
 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t.tenant_id AND e.record_id=u.reserved_item_id AND e.created_by=t.actor_id AND e.payload->>'studio_root_id'=t.root_id AND e.payload->>'studio_version_no'=t.version_no::text AND e.payload->>'approval_status'='Draft' AND NULLIF(e.payload->>'archived_at','') IS NULL)
 OR NOT EXISTS(SELECT 1 FROM storage.objects x WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.version=t.storage_version AND x.metadata->>'size'=u.bytes::text AND x.metadata->>'mimetype'=u.mime_type)
 OR t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 RETURN jsonb_build_object('kind','verify','tenant_id',t.tenant_id,'actor_id',t.actor_id,'root_id',t.root_id,'version_no',t.version_no,'item_id',u.reserved_item_id,'upload_id',u.upload_id,'file_name',u.file_name,'bucket','agenda-staging','storage_path',u.storage_path,'storage_version',t.storage_version,'bytes',u.bytes,'mime_type',u.mime_type,'sha256',u.sha256,'expires_at',t.expires_at);
END $;
REVOKE ALL ON FUNCTION convay_private.studio_claim_upload_recovery(text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_issue_upload_or_recovery(p_tenant uuid,p_root text,p_version int,p_item text,p_upload uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); u convay_private.studio_uploads; tree jsonb; ver text; raw text; expiry timestamptz;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 PERFORM convay_private.studio_require_item(tree,p_item);
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND upload_id=p_upload AND creator_id=a AND reserved_item_id=p_item AND state IN ('reserved','verified') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Upload unavailable' USING ERRCODE='42501';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='agenda-staging' AND name=u.storage_path) THEN
  RETURN convay_private.studio_issue_transfer_ticket(p_tenant,p_root,p_version,p_item,'upload',p_upload,NULL);
 END IF;
 SELECT x.version INTO ver FROM storage.objects x WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.metadata->>'size'=u.bytes::text AND x.metadata->>'mimetype'=u.mime_type FOR SHARE;
 IF NULLIF(ver,'') IS NULL OR (u.state='verified' AND u.storage_version IS DISTINCT FROM ver) THEN RAISE EXCEPTION 'Stored object mismatch' USING ERRCODE='42501';END IF;
 raw:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');expiry:=clock_timestamp()+interval '5 minutes';
 INSERT INTO convay_private.studio_upload_recovery_tickets VALUES(encode(sha256(convert_to(raw,'UTF8')),'hex'),p_tenant,p_root,p_version,a,p_upload,ver,expiry);
 RETURN jsonb_build_object('token',raw,'expires_at',expiry,'method','PUT');
END $;
REVOKE ALL ON FUNCTION convay_private.studio_issue_upload_or_recovery(uuid,text,int,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_c05_browser_entry(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); o jsonb; data jsonb; args jsonb:=p_request->'args'; ticket jsonb; r text; ver int; u convay_private.studio_uploads; origin text;
BEGIN
 IF NOT convay_private.studio_c05_browser_enabled(p_tenant) THEN RAISE EXCEPTION 'C05 transport unavailable' USING ERRCODE='23503';END IF;
 origin:=convay_private.studio_transfer_origin();
 IF p_operation='attachment_complete' OR (p_operation='attachment_link' AND args->>'origin'='library') THEN
  -- Raw browser RPC cannot submit byte or Office verification evidence.
  RAISE EXCEPTION 'Authenticated verified-byte Edge route required' USING ERRCODE='23503';
 END IF;
 IF p_operation='result' THEN
  IF args->>'expected_operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Reservation receipt required' USING ERRCODE='22023';END IF;
  o:=convay_private.studio_dispatch_phase1(p_tenant,p_operation,p_request);
 ELSIF p_operation IN ('attachment_reserve','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  o:=convay_private.studio_dispatch_phase1_transfer(p_tenant,p_operation,p_request,NULL,NULL,NULL);
 ELSE RAISE EXCEPTION 'Unsupported C05 browser operation' USING ERRCODE='22023';END IF;
 IF o->'ok' IS DISTINCT FROM 'true'::jsonb THEN RETURN o;END IF;
 r:=o->>'root_id';ver:=(o->>'version_no')::int;data:=o->'data';
 IF p_operation IN ('attachment_reserve','result') THEN
  IF o->'committed' IS DISTINCT FROM 'true'::jsonb OR o->>'operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Invalid reservation receipt' USING ERRCODE='23514';END IF;
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND upload_id=(data->>'upload_id')::uuid AND creator_id=a FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation unavailable' USING ERRCODE='42501';END IF;
  -- Expired tickets are replaced, never persisted in the immutable receipt.
  ticket:=convay_private.studio_issue_transfer_ticket(p_tenant,r,ver,u.reserved_item_id,'upload',u.upload_id,NULL);
  data:=data||jsonb_build_object('upload_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at');
 ELSIF p_operation='attachment_read' THEN
  ticket:=convay_private.studio_issue_transfer_ticket(p_tenant,r,ver,data->>'item_id','download',NULL,(data->>'link_id')::uuid);
  -- No provider metadata or bearer credential in audit rows.
  data:=jsonb_build_object('download_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at','link_id',data->'link_id');
 END IF;
 RETURN o||jsonb_build_object('data',data);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_c05_browser_entry(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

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
