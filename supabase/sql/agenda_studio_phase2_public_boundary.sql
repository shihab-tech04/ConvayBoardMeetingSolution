-- Candidate integration of existing Phase 2 private handlers with the exact A09
-- RPC. Keep the existing company activation gate and disable the review phase
-- by default. No claim of full C05/C07 or Phase 3 readiness.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_workflow_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION convay_private.studio_resolve_review_context(p_operation text,p_request jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); hint uuid; r text; ver int; candidates uuid[]; resolved uuid; original_op text;
BEGIN
 IF a IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('draft_read','version_read_exact','version_list','version_compare','comments_read','notifications_resolve','review_decision','comment_post','comment_reply','version_create','version_reopen','version_archive','version_restore','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR (p_request->>'version_no' IS NULL AND p_operation NOT IN ('draft_read','version_list'))
 OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 THEN RAISE EXCEPTION 'Exact review scope required' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'Invalid tenant context' USING ERRCODE='22023'; END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
 IF p_operation='result' THEN
  original_op:=p_request->'args'->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('send_submit','review_decision','comment_post','comment_reply','version_create','version_reopen','version_archive','version_restore')
  THEN RAISE EXCEPTION 'Review receipt operation required' USING ERRCODE='22023'; END IF;
 END IF;
 SELECT array_agg(DISTINCT v.tenant_id) INTO candidates FROM convay_private.studio_versions v
 WHERE v.root_id=r AND (hint IS NULL OR v.tenant_id=hint)
 AND (v.version_no=ver OR (ver IS NULL AND (p_operation='version_list'
 OR (p_operation='draft_read' AND v.version_no=(SELECT max(n.version_no) FROM convay_private.studio_versions n WHERE n.tenant_id=v.tenant_id AND n.root_id=r)))))
 AND convay_private.studio_frozen_capacity(v.tenant_id,r,v.version_no,a) IS NOT NULL;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized review required' USING ERRCODE='42501'; END IF;
 RETURN candidates[1];
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_review_context(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_review_entry(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t uuid; op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
BEGIN
 t:=convay_private.studio_resolve_review_context(p_operation,p_request);
 IF op IN ('version_create','version_reopen') THEN RETURN convay_private.studio_dispatch_revision(t,p_operation,p_request);END IF;
 IF op IN ('version_archive','version_restore') THEN RETURN convay_private.studio_dispatch_terminal_archive(t,p_operation,p_request);END IF;
 IF p_operation IN ('review_decision','comment_post','comment_reply','result') THEN RETURN convay_private.studio_dispatch_review_mutation(t,p_operation,p_request);END IF;
 RETURN convay_private.studio_dispatch_frozen_read(t,p_operation,p_request);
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
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;
