-- Proposed Agenda-specific activation integration. No production activation
-- or global tenant ownership activation. Install only in disposable full-source
-- replay until existing company owner, security/recovery and release gates pass.
CREATE TABLE convay_private.studio_tenant_activation (
 tenant_id uuid PRIMARY KEY REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 enabled boolean NOT NULL DEFAULT false
);
ALTER TABLE convay_private.studio_tenant_activation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_tenant_activation FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_tenant_enabled(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract c
 JOIN convay_private.studio_tenant_activation a ON a.tenant_id=p_tenant AND a.enabled
 JOIN convay_private.tenants t ON t.id=a.tenant_id AND t.lifecycle_state='active'
 WHERE c.singleton AND c.phase1_enabled)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_tenant_enabled(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- This is the existing ownership guard's scoped activation branch, NOT a
-- disabled trigger, role bypass or permission granted to ordinary registry writes.
-- The original rejection remains for every other tenant-owned INSERT and for
-- all tenant reassignment. The later Studio registry trigger still consumes
-- the exact private write authority; both guards must pass.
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
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;

-- Studio reads must go through the exact actor/tenant/version RPC, not through
-- the legacy broad registry SELECT. Other registry rows remain unchanged.
CREATE POLICY convay_studio_private_registry_read ON public.convay_entity_records
 AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (entity_key='bms.agenda' AND (payload ? 'studio_root_id' OR payload ? 'studio_version_no')));

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean;
BEGIN
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();
 IF cap IS NULL THEN RAISE EXCEPTION 'Studio contract unavailable' USING ERRCODE='23503'; END IF;
 enabled:=convay_private.studio_tenant_enabled(t);
 IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
 IF p_operation='capabilities' THEN
  out:=convay_private.studio_dispatch_phase1(t,p_operation,p_request);
  RETURN out||jsonb_build_object('data',cap);
 END IF;
 -- Original committed receipts remain recoverable under current authorization.
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request); END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503'; END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;
