-- Synthetic isolated database only. No production records or credentials.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA convay_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
CREATE TABLE public.user_profiles(
  user_id uuid PRIMARY KEY, display_name text, account_role text, account_status text
);
CREATE TABLE public.user_admin_audit(
  event_id bigint PRIMARY KEY,actor_id uuid NOT NULL,subject_id uuid,action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.user_admin_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_admin_audit FROM public,anon,authenticated;
CREATE TABLE convay_private.tenants(id uuid PRIMARY KEY,display_name text,lifecycle_state text);
CREATE TABLE convay_private.tenant_memberships(
  tenant_id uuid,user_id uuid,membership_state text,revoked_at timestamptz,
  membership_role text,revision bigint,PRIMARY KEY(tenant_id,user_id)
);
CREATE TABLE convay_private.fixture_permissions(user_id uuid,permission text,PRIMARY KEY(user_id,permission));
CREATE FUNCTION convay_private.has_permission(p text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce((SELECT u.account_status='active' AND
    (u.account_role='super_admin' OR EXISTS(SELECT 1 FROM convay_private.fixture_permissions f
     WHERE f.user_id=u.user_id AND f.permission=p))
    FROM public.user_profiles u WHERE u.user_id=auth.uid()),false)
$$;
-- The same membership, lifecycle and account conditions used by the hosted helpers.
CREATE FUNCTION convay_private.tenant_member_active(p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM convay_private.tenant_memberships m
    JOIN convay_private.tenants t ON t.id=m.tenant_id
    JOIN public.user_profiles u ON u.user_id=m.user_id
    WHERE m.tenant_id=p AND m.user_id=auth.uid() AND m.membership_state='active'
      AND m.revoked_at IS NULL AND m.revision>0 AND t.lifecycle_state='active'
      AND u.account_status='active')
$$;
CREATE FUNCTION convay_private.legacy_unscoped_authorized() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce((SELECT u.account_role='super_admin' OR NOT EXISTS(
    SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants t ON t.id=m.tenant_id
    WHERE m.user_id=u.user_id AND m.membership_state='active' AND m.revoked_at IS NULL
      AND t.lifecycle_state<>'offboarded') FROM public.user_profiles u
    WHERE u.user_id=auth.uid() AND u.account_status='active'),false)
$$;
CREATE FUNCTION convay_private.tenant_admin_authorized(p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce((SELECT CASE WHEN u.account_role='super_admin' THEN true ELSE EXISTS(
    SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants t ON t.id=m.tenant_id
    WHERE m.user_id=u.user_id AND m.tenant_id=p AND m.membership_state='active'
      AND m.revoked_at IS NULL AND m.membership_role='tenant_admin'
      AND t.lifecycle_state IN ('provisioning','active','suspended')) END
    FROM public.user_profiles u WHERE u.user_id=auth.uid() AND u.account_status='active'),false)
$$;
CREATE TABLE public.convay_entity_records(
  entity_key text NOT NULL,record_id text NOT NULL,payload jsonb NOT NULL,tenant_id uuid,
  created_by uuid,updated_by uuid,created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),revision bigint NOT NULL DEFAULT 1,
  PRIMARY KEY(entity_key,record_id)
);
-- Preserve the existing studio revision hook when replacing the audit trigger.
CREATE FUNCTION convay_private.studio_revision_intent_target(
  public.convay_entity_records,public.convay_entity_records
) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN $2.payload->>'fixture_revision' IS NOT NULL
    THEN ($2.payload->>'fixture_revision')::bigint ELSE NULL END
$$;
CREATE TABLE convay_private.entity_changes(
  change_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,entity_key text NOT NULL,
  record_id text NOT NULL,revision bigint,operation text NOT NULL,actor_id uuid,
  previous_payload jsonb,new_payload jsonb,happened_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE convay_private.studio_events(
  event_id uuid PRIMARY KEY,tenant_id uuid,root_id text,version_no integer,
  actor_id uuid,action text,occurred_at timestamptz,data jsonb
);
CREATE TABLE convay_private.tenant_control_events(
  id bigint PRIMARY KEY,tenant_id uuid,actor_id uuid,action text,occurred_at timestamptz,details jsonb
);
CREATE TABLE convay_private.meeting_roster_finalization_events(
  id bigint PRIMARY KEY,tenant_id uuid,actor_id uuid,action text,occurred_at timestamptz,
  meeting_record_id text,meeting_revision bigint
);
REVOKE ALL ON ALL TABLES IN SCHEMA convay_private FROM public,anon,authenticated;
-- Unattributed history must never be reclassified by a later read.
INSERT INTO convay_private.entity_changes(entity_key,record_id,revision,operation,new_payload)
VALUES('bms.meetings','old-unknown',1,'INSERT','{"secret":"old-sensitive"}');
