-- Minimal dependencies for a disposable PostgreSQL contract test.
ALTER TABLE public.user_profiles ADD COLUMN display_name text DEFAULT 'Fixture user';
ALTER TABLE public.convay_entity_records ADD COLUMN created_at timestamptz DEFAULT clock_timestamp();
CREATE TABLE public.convay_user_notifications(recipient_user_id uuid,type text,priority text,title text,message text,module text,destination jsonb);
CREATE FUNCTION convay_private.studio_user_has_grant(t uuid,u uuid,p text) RETURNS boolean
LANGUAGE sql AS $$ SELECT EXISTS(SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.actor_permissions a
 ON a.user_id=m.user_id WHERE m.tenant_id=t AND m.user_id=u AND m.membership_state='active' AND a.permission=p) $$;
CREATE FUNCTION convay_private.registry_authorized(k text,a text) RETURNS boolean LANGUAGE sql AS $$
 SELECT convay_private.has_permission(CASE WHEN a='read' THEN CASE k WHEN 'bms.decisions' THEN 'dec_view'
  WHEN 'bms.resolutions' THEN 'res_view' ELSE 'act_view' END ELSE 'act_update' END) $$;
CREATE FUNCTION convay_private.report_day(v text) RETURNS date LANGUAGE plpgsql AS $$
BEGIN IF v IS NULL OR v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN NULL; END IF;
 RETURN v::date; EXCEPTION WHEN others THEN RETURN NULL; END $$;
CREATE FUNCTION convay_private.document_scope_authorized(doc text,action text) RETURNS boolean LANGUAGE sql AS $$
 SELECT doc='permitted-document' $$;
CREATE FUNCTION convay_private.legacy_unscoped_authorized() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE convay_private.scoped_meeting_insert_authority(transaction_id xid8,backend_pid integer,actor_id uuid,
 tenant_id uuid,entity_key text,record_id text,payload_hash text);
CREATE FUNCTION convay_private.fixture_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF TG_OP='UPDATE' THEN NEW.revision:=OLD.revision+1; END IF; RETURN NEW; END $$;
CREATE TRIGGER fixture_revision BEFORE UPDATE ON public.convay_entity_records FOR EACH ROW EXECUTE FUNCTION convay_private.fixture_revision();
INSERT INTO convay_private.actor_permissions
 SELECT u.user_id,p FROM public.user_profiles u CROSS JOIN unnest(ARRAY[
 'dec_view','dec_record','dec_approve','res_view','res_create','res_approve','act_view','act_create','act_update','act_close'])
 p WHERE u.user_id IN ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',
 '00000000-0000-0000-0000-000000000003');

CREATE FUNCTION convay_private.premeeting_member(p_tenant uuid,p_user uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF p_tenant IS NULL THEN
   PERFORM 1 FROM public.user_profiles p WHERE p.user_id=p_user AND p.account_status='active'
     AND (p.account_role='super_admin' OR NOT EXISTS(SELECT 1 FROM convay_private.tenant_memberships m
       JOIN convay_private.tenants t ON t.id=m.tenant_id WHERE m.user_id=p_user AND m.membership_state='active'
       AND m.revoked_at IS NULL AND t.lifecycle_state<>'offboarded')) FOR SHARE NOWAIT;
 ELSE
   PERFORM 1 FROM convay_private.tenant_memberships m JOIN public.user_profiles p ON p.user_id=m.user_id
     WHERE m.tenant_id=p_tenant AND m.user_id=p_user AND m.membership_state='active'
       AND m.revoked_at IS NULL AND m.revision>0 AND p.account_status='active'
     FOR SHARE OF m,p NOWAIT;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Participant unavailable' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION convay_private.premeeting_root(p_tenant uuid,p_record text,p_permission text)
RETURNS public.convay_entity_records LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE;
BEGIN
 PERFORM convay_private.premeeting_actor(p_tenant,p_permission);
 IF p_record IS NULL OR length(p_record) NOT BETWEEN 1 AND 180 THEN
   RAISE EXCEPTION 'Invalid meeting identity' USING ERRCODE='22023'; END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=p_record
   AND tenant_id IS NOT DISTINCT FROM p_tenant FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Meeting unavailable' USING ERRCODE='42501'; END IF;
 IF m.payload->>'meeting_id' IS NULL OR m.payload->>'meeting_id'='' THEN
   RAISE EXCEPTION 'Missing canonical meeting ID' USING ERRCODE='23514'; END IF;
 -- A business meeting identity is only meaningful within its tenant boundary.
 IF (SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
     AND x.tenant_id IS NOT DISTINCT FROM p_tenant AND x.payload->>'meeting_id'=m.payload->>'meeting_id')<>1
 THEN RAISE EXCEPTION 'Ambiguous canonical meeting identity' USING ERRCODE='23514'; END IF;
 RETURN m;
END $$;
