-- C15 typed A09 operation for an existing tenant-owned planning meeting.
-- No legacy tenant reassignment and no meeting creation or publication bypass.
-- Keep the existing registry RLS/guard architecture. A private one-row intent
-- allows exactly one derived-tenant relationship insertion, and is consumed.
CREATE TABLE convay_private.studio_meeting_link_intent (
 transaction_id bigint NOT NULL,backend_pid integer NOT NULL,actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL,record_id text NOT NULL,payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_meeting_link_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_meeting_link_intent FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE convay_private.studio_meeting_binding_receipts (
 tenant_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES auth.users(id),request_id uuid NOT NULL,
 root_id text NOT NULL,version_no int NOT NULL,meeting_id text NOT NULL,
 link_id text NOT NULL,input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[0-9a-f]{64}$'),
 result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,actor_id,request_id),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions ON DELETE RESTRICT
);
ALTER TABLE convay_private.studio_meeting_binding_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_meeting_binding_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_binding_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_meeting_binding_receipts FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();

CREATE FUNCTION convay_private.studio_bind_approved_meeting(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t uuid; r text; ver int; req uuid; args jsonb; mid text; hash text; h text; exp bigint; nextrev bigint;
 prior convay_private.studio_meeting_binding_receipts; m public.convay_entity_records; l public.convay_entity_records; p jsonb; id text; ord int; total int; name text; o jsonb; candidates uuid[];
BEGIN
 IF a IS NULL OR p_operation NOT IN ('meeting_bind_approved','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact meeting binding envelope required' USING ERRCODE='22023';END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 SELECT array_agg(s.tenant_id) INTO candidates FROM convay_private.studio_snapshots s WHERE s.root_id=r AND s.version_no=ver
 AND (p_request->>'tenant_id' IS NULL OR s.tenant_id::text=p_request->>'tenant_id') AND convay_private.studio_frozen_capacity(s.tenant_id,r,ver,a) IS NOT NULL
 AND convay_private.studio_user_has_grant(s.tenant_id,a,'mtg_update');
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Authorized meeting binding required' USING ERRCODE='42501';END IF;
 t:=candidates[1];
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||a::text||':meeting_bind_approved:'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_meeting_binding_receipts WHERE tenant_id=t AND actor_id=a AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'expected_operation' IS DISTINCT FROM 'meeting_bind_approved' OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact binding receipt required' USING ERRCODE='22023';END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation','meeting_bind_approved','root_id',r,'version_no',ver,'retryable',true);END IF;
  mid:=prior.meeting_id;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('meeting_id','expected_meeting_revision','agenda_root_id','approved_version_no','approved_content_sha256'))
   OR jsonb_typeof(args->'meeting_id') IS DISTINCT FROM 'string' OR length(args->>'meeting_id') NOT BETWEEN 1 AND 180 OR args->>'meeting_id'<>btrim(args->>'meeting_id')
   OR args->>'agenda_root_id' IS DISTINCT FROM r OR args->'approved_version_no' IS DISTINCT FROM to_jsonb(ver) OR args->'expected_meeting_revision' IS DISTINCT FROM p_request->'expected_revision'
   OR jsonb_typeof(args->'approved_content_sha256') IS DISTINCT FROM 'string' OR args->>'approved_content_sha256' !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'Exact meeting binding arguments required' USING ERRCODE='22023';END IF;
  mid:=args->>'meeting_id';h:=args->>'approved_content_sha256';exp:=convay_private.studio_parse_revision(p_request->'expected_revision');hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL AND (prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR prior.meeting_id IS DISTINCT FROM mid OR (p_operation<>'result' AND prior.input_sha256 IS DISTINCT FROM hash)) THEN RAISE EXCEPTION 'Binding request identity conflict' USING ERRCODE='40001';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND tenant_id=t AND record_id=mid FOR UPDATE;
 IF NOT FOUND OR m.created_by IS DISTINCT FROM a OR m.payload->>'meeting_id' IS DISTINCT FROM mid OR NULLIF(m.payload->>'archived_at','') IS NOT NULL
 THEN RAISE EXCEPTION 'Authorized owned meeting required' USING ERRCODE='42501';END IF;
 IF prior.request_id IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingAgendaLinks' AND e.tenant_id=t AND e.record_id=prior.link_id AND e.payload->>'meeting_id'=mid AND e.payload->>'agenda_id'=r AND e.payload->>'approved_version_no'=ver::text AND e.payload->>'approved_content_sha256'=prior.result->'data'->>'bound_content_sha256') THEN RAISE EXCEPTION 'Original link no longer available' USING ERRCODE='40001';END IF;
  RETURN prior.result;
 END IF;
 IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_binding_enabled)
 OR m.payload->>'approval_status' IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Editable meeting binding unavailable' USING ERRCODE='42501';END IF;
 IF m.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Meeting revision conflict' USING ERRCODE='40001';END IF;
 SELECT display_name INTO name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF name IS NULL THEN RAISE EXCEPTION 'Authorized actor required' USING ERRCODE='42501';END IF;
 SELECT COALESCE(max((e.payload->>'display_order')::int),0)+1 INTO ord FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingAgendaLinks' AND e.tenant_id=t AND e.payload->>'meeting_id'=mid;
 id:='MAL-STUDIO-'||md5(t::text||':'||mid||':'||r||':'||ver::text);
 p:=jsonb_build_object('id',id,'meeting_id',mid,'agenda_id',r,'display_order',ord,'added_at',statement_timestamp(),'added_by',name,'approved_version_no',ver,'approved_content_sha256',h,'snapshot_sha256',h);
 l.entity_key:='bms.meetingAgendaLinks';l.record_id:=id;l.tenant_id:=t;l.created_by:=a;l.payload:=p;
 PERFORM convay_private.studio_validate_meeting_pin(l);
 INSERT INTO convay_private.studio_meeting_link_intent VALUES(txid_current(),pg_backend_pid(),a,t,id,encode(sha256(convert_to(p::text,'UTF8')),'hex'));
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES(l.entity_key,id,t,a,p);
 -- The real ownership trigger consumes the intent. Isolated fixtures do not
 -- install it, so clear the unused intent explicitly after the validated write.
 DELETE FROM convay_private.studio_meeting_link_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND record_id=id;
 SELECT count(*) INTO total FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingAgendaLinks' AND e.tenant_id=t AND e.payload->>'meeting_id'=mid;
 UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('agenda_count',total::text,'updated_at',statement_timestamp(),'updated_by',name)
 WHERE entity_key='bms.meetings' AND record_id=mid AND tenant_id=t AND revision=exp RETURNING revision INTO nextrev;
 IF nextrev IS DISTINCT FROM exp+1 THEN RAISE EXCEPTION 'Meeting revision did not advance' USING ERRCODE='40001';END IF;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status','committed','operation','meeting_bind_approved','request_id',req,'tenant_id',t,'actor_id',a,'root_id',r,'version_no',ver,'revision',nextrev::text,'server_time',statement_timestamp(),'data',jsonb_build_object('meeting_id',mid,'agenda_root_id',r,'bound_version_no',ver,'bound_content_sha256',h,'meeting_revision',nextrev::text,'binding_id',id));
 INSERT INTO convay_private.studio_meeting_binding_receipts(tenant_id,actor_id,request_id,root_id,version_no,meeting_id,link_id,input_sha256,result) VALUES(t,a,req,r,ver,mid,id,hash,o);
 RETURN o;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_bind_approved_meeting(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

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
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;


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
 IF op='meeting_bind_approved' THEN RETURN convay_private.studio_bind_approved_meeting(p_operation,p_request);END IF;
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


