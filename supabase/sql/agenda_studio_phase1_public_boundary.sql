-- A09 narrow authenticated candidate boundary. Installation is deliberately
-- disabled, until the existing company activation, generic bypass protection,
-- exact gateway and full integrated release gates are certified.
-- No tenant/provider activation or existing schema/RLS/trigger replacement.
CREATE TABLE convay_private.studio_runtime_contract (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 phase1_enabled boolean NOT NULL DEFAULT false,
 CHECK(singleton)
);
INSERT INTO convay_private.studio_runtime_contract(singleton) VALUES(true);
ALTER TABLE convay_private.studio_runtime_contract ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_runtime_contract FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_resolve_tenant_context(p_operation text,p_request jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); hint uuid; result uuid; candidates uuid[];
DECLARE requested_root text; ver int; req uuid; orig_op text;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.user_id=actor AND p.account_status='active') THEN
  RAISE EXCEPTION 'Active authenticated account required' USING ERRCODE='42501';
 END IF;
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR p_operation IS NULL THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 IF p_request ? 'tenant_id' AND p_request->'tenant_id'<>'null'::jsonb THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
   RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023';
  END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 IF p_request->>'root_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
   OR (p_request->>'version_no' IS NULL AND p_operation IS DISTINCT FROM 'draft_read')
   OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$')) THEN
   RAISE EXCEPTION 'Exact root and version required' USING ERRCODE='22023';
  END IF;
  requested_root:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
  SELECT array_agg(v.tenant_id) INTO candidates FROM convay_private.studio_versions v
   WHERE v.root_id=requested_root AND v.created_by=actor AND (hint IS NULL OR v.tenant_id=hint)
   AND (v.version_no=ver OR (ver IS NULL AND p_operation='draft_read' AND v.state='Draft' AND v.archived_at IS NULL))
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_submit');
 ELSE
  SELECT array_agg(m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
   WHERE m.user_id=actor AND (hint IS NULL OR m.tenant_id=hint)
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_submit');
  -- Before root assignment, an exact result lookup can resolve an unambiguous
  -- original receipt for the current actor. It never selects another user's scope.
  IF cardinality(candidates)>1 AND p_operation='result'
   AND p_request->>'request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   AND p_request->'args'->>'expected_operation'='setup_create'
   AND p_request->'args'->>'lookup_request_id'=p_request->>'request_id' THEN
   req:=(p_request->>'request_id')::uuid;orig_op:='setup_create';
   SELECT array_agg(r.tenant_id) INTO candidates FROM convay_private.studio_requests r
    WHERE r.tenant_id=ANY(candidates) AND r.actor_id=actor AND r.operation=orig_op AND r.request_id=req;
  END IF;
 END IF;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company context required' USING ERRCODE='42501'; END IF;
 result:=candidates[1];
 PERFORM convay_private.studio_require_maker(result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_tenant_context(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Capability declaration is an executable registry, not proof of production activation.
-- Do not advertise the C05 set until the gateway is fully wired, reviewed and certified.
CREATE FUNCTION convay_private.studio_capability_registry() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object('contract_revision','v2.0','enabled',c.phase1_enabled,
  'operations',CASE WHEN c.phase1_enabled THEN '["capabilities","result","setup_create","setup_update","draft_read","draft_save_batch","item_mutate","recipients_search","template_confirm"]'::jsonb ELSE '[]'::jsonb END,
  'private_upload_staging',false,'template_hash_confirmation',c.phase1_enabled,
  'trusted_storage_origins','[]'::jsonb,'signed_url_requires_expiry',true,
  'reason',CASE WHEN c.phase1_enabled THEN 'Private attachment transfer not activated' ELSE 'Phase 1 candidate not activated' END)
 FROM convay_private.studio_runtime_contract c WHERE c.singleton
$$;
REVOKE ALL ON FUNCTION convay_private.studio_capability_registry() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb;
BEGIN
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();
 IF cap IS NULL THEN RAISE EXCEPTION 'Studio contract unavailable' USING ERRCODE='23503'; END IF;
 IF p_operation='capabilities' THEN
  out:=convay_private.studio_dispatch_phase1(t,p_operation,p_request);
  RETURN out||jsonb_build_object('data',cap);
 END IF;
 -- Receipt lookup stays authorized during pause; never hide a committed outcome.
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request); END IF;
 IF cap->>'enabled'<>'true' OR NOT (cap->'operations' ? p_operation) THEN
  RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';
 END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Exact frozen A09 RPC signature. Private definer checks the real session and
-- current active membership; the exposed wrapper has no direct table privilege.
CREATE FUNCTION public.convay_agenda_studio(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 -- The immutable internal receipt retains business state (Draft etc.).
 -- The transport status must describe the commit, not business state:
 -- the current React transport correctly treats a non-commit status as
 -- an ambiguous outcome. Never normalize a rejected/unknown result.
 WITH response AS MATERIALIZED (
  SELECT convay_private.studio_authenticated_entry(p_operation,p_request) AS body
 )
 SELECT CASE WHEN body->'ok'='true'::jsonb AND body->'committed'='true'::jsonb
  AND body->>'outcome'='committed' AND body->>'status'='Draft'
  AND body->>'operation' IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')
  AND (p_operation=body->>'operation' OR (p_operation='result'
   AND p_request->'args'->>'expected_operation'=body->>'operation'
   AND p_request->'args'->>'lookup_request_id'=body->>'request_id'
   AND p_request->>'request_id'=body->>'request_id'))
 THEN body||jsonb_build_object('status','committed','draft_status',body->'status')
 ELSE body END FROM response
$$;
REVOKE ALL ON FUNCTION public.convay_agenda_studio(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Schema USAGE is already part of the current guarded public wrapper pattern.
-- Never grant it on an exposed schema or add default private grants.
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.convay_agenda_studio(text,jsonb) TO authenticated;
)) THEN
   RAISE EXCEPTION 'Exact root and version required' USING ERRCODE='22023';
  END IF;
  requested_root:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
  SELECT array_agg(v.tenant_id) INTO candidates FROM convay_private.studio_versions v
   WHERE v.root_id=requested_root AND v.version_no=ver AND v.created_by=actor AND (hint IS NULL OR v.tenant_id=hint)
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_submit');
 ELSE
  SELECT array_agg(m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
   WHERE m.user_id=actor AND (hint IS NULL OR m.tenant_id=hint)
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_submit');
  -- Before root assignment, an exact result lookup can resolve an unambiguous
  -- original receipt for the current actor. It never selects another user's scope.
  IF cardinality(candidates)>1 AND p_operation='result'
   AND p_request->>'request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   AND p_request->'args'->>'expected_operation'='setup_create'
   AND p_request->'args'->>'lookup_request_id'=p_request->>'request_id' THEN
   req:=(p_request->>'request_id')::uuid;orig_op:='setup_create';
   SELECT array_agg(r.tenant_id) INTO candidates FROM convay_private.studio_requests r
    WHERE r.tenant_id=ANY(candidates) AND r.actor_id=actor AND r.operation=orig_op AND r.request_id=req;
  END IF;
 END IF;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company context required' USING ERRCODE='42501'; END IF;
 result:=candidates[1];
 PERFORM convay_private.studio_require_maker(result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_tenant_context(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Capability declaration is an executable registry, not proof of production activation.
-- Do not advertise the C05 set until the gateway is fully wired, reviewed and certified.
CREATE FUNCTION convay_private.studio_capability_registry() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object('contract_revision','v2.0','enabled',c.phase1_enabled,
  'operations',CASE WHEN c.phase1_enabled THEN '["capabilities","result","setup_create","setup_update","draft_read","draft_save_batch","item_mutate","recipients_search","template_confirm"]'::jsonb ELSE '[]'::jsonb END,
  'private_upload_staging',false,'template_hash_confirmation',c.phase1_enabled,
  'trusted_storage_origins','[]'::jsonb,'signed_url_requires_expiry',true,
  'reason',CASE WHEN c.phase1_enabled THEN 'Private attachment transfer not activated' ELSE 'Phase 1 candidate not activated' END)
 FROM convay_private.studio_runtime_contract c WHERE c.singleton
$$;
REVOKE ALL ON FUNCTION convay_private.studio_capability_registry() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb;
BEGIN
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();
 IF cap IS NULL THEN RAISE EXCEPTION 'Studio contract unavailable' USING ERRCODE='23503'; END IF;
 IF p_operation='capabilities' THEN
  out:=convay_private.studio_dispatch_phase1(t,p_operation,p_request);
  RETURN out||jsonb_build_object('data',cap);
 END IF;
 -- Receipt lookup stays authorized during pause; never hide a committed outcome.
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request); END IF;
 IF cap->>'enabled'<>'true' OR NOT (cap->'operations' ? p_operation) THEN
  RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';
 END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Exact frozen A09 RPC signature. Private definer checks the real session and
-- current active membership; the exposed wrapper has no direct table privilege.
CREATE FUNCTION public.convay_agenda_studio(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 -- The immutable internal receipt retains business state (Draft etc.).
 -- The transport status must describe the commit, not business state:
 -- the current React transport correctly treats a non-commit status as
 -- an ambiguous outcome. Never normalize a rejected/unknown result.
 WITH response AS MATERIALIZED (
  SELECT convay_private.studio_authenticated_entry(p_operation,p_request) AS body
 )
 SELECT CASE WHEN body->'ok'='true'::jsonb AND body->'committed'='true'::jsonb
  AND body->>'outcome'='committed' AND body->>'status'='Draft'
  AND body->>'operation' IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')
  AND (p_operation=body->>'operation' OR (p_operation='result'
   AND p_request->'args'->>'expected_operation'=body->>'operation'
   AND p_request->'args'->>'lookup_request_id'=body->>'request_id'
   AND p_request->>'request_id'=body->>'request_id'))
 THEN body||jsonb_build_object('status','committed','draft_status',body->'status')
 ELSE body END FROM response
$$;
REVOKE ALL ON FUNCTION public.convay_agenda_studio(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Schema USAGE is already part of the current guarded public wrapper pattern.
-- Never grant it on an exposed schema or add default private grants.
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.convay_agenda_studio(text,jsonb) TO authenticated;
