-- Disposable PostgreSQL fixture. The full Auth replay also exercises the actual dependencies.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA convay_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
CREATE TABLE public.user_profiles(user_id uuid PRIMARY KEY,account_role text,account_status text);
CREATE TABLE public.convay_roles(id uuid PRIMARY KEY,status text);
CREATE TABLE public.convay_permissions(id text PRIMARY KEY,status text);
CREATE TABLE public.convay_role_permissions(role_id uuid,permission_id text,PRIMARY KEY(role_id,permission_id));
CREATE TABLE public.convay_user_roles(user_id uuid,role_id uuid,PRIMARY KEY(user_id,role_id));
CREATE TABLE convay_private.tenants(id uuid PRIMARY KEY,lifecycle_state text);
CREATE TABLE convay_private.tenant_memberships(tenant_id uuid,user_id uuid,membership_state text,
 revoked_at timestamptz,revision bigint DEFAULT 1,PRIMARY KEY(tenant_id,user_id));
CREATE TABLE convay_private.actor_permissions(user_id uuid,permission text,PRIMARY KEY(user_id,permission));
CREATE TABLE public.convay_entity_records(entity_key text,record_id text,tenant_id uuid,payload jsonb,
 created_by uuid DEFAULT auth.uid(),revision bigint DEFAULT 1,PRIMARY KEY(entity_key,record_id));
ALTER TABLE public.convay_entity_records ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION convay_private.has_permission(p text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.actor_permissions WHERE user_id=auth.uid() AND permission=p)
$$;
CREATE FUNCTION convay_private.premeeting_actor(t uuid,p text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();
BEGIN
 IF a IS NULL OR NOT convay_private.has_permission(p) OR NOT EXISTS(
  SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants w ON w.id=m.tenant_id
   JOIN public.user_profiles u ON u.user_id=m.user_id
  WHERE m.tenant_id=t AND m.user_id=a AND m.membership_state='active' AND m.revoked_at IS NULL
   AND m.revision>0 AND w.lifecycle_state='active' AND u.account_status='active'
 ) THEN RAISE EXCEPTION 'Meeting scope denied' USING errcode='42501'; END IF;
 RETURN a;
END $$;
INSERT INTO convay_private.tenants VALUES
 ('00000000-0000-0000-0000-000000000101','active'),('00000000-0000-0000-0000-000000000102','active');
INSERT INTO public.user_profiles VALUES
 ('00000000-0000-0000-0000-000000000001','user','active'),
 ('00000000-0000-0000-0000-000000000002','user','active'),
 ('00000000-0000-0000-0000-000000000003','user','active'),
 ('00000000-0000-0000-0000-000000000004','user','active'),
 ('00000000-0000-0000-0000-000000000005','user','active');
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_state)
 SELECT '00000000-0000-0000-0000-000000000101',user_id,'active' FROM public.user_profiles
 WHERE user_id<>'00000000-0000-0000-0000-000000000005';
INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_state)
 VALUES ('00000000-0000-0000-0000-000000000102','00000000-0000-0000-0000-000000000005','active');
INSERT INTO public.convay_roles VALUES ('00000000-0000-0000-0000-000000000201','Active');
INSERT INTO public.convay_permissions VALUES ('mtg_approve','Active');
INSERT INTO public.convay_role_permissions VALUES ('00000000-0000-0000-0000-000000000201','mtg_approve');
INSERT INTO public.convay_user_roles SELECT user_id,'00000000-0000-0000-0000-000000000201' FROM public.user_profiles
 WHERE user_id IN ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003');
INSERT INTO convay_private.actor_permissions
 SELECT u.user_id,p FROM public.user_profiles u CROSS JOIN unnest(ARRAY[
 'mtg_view','mtg_create','mtg_update','mtg_approve','mtg_postpone','admin_workflows','admin_approvals']) p
 WHERE u.user_id='00000000-0000-0000-0000-000000000001';
INSERT INTO convay_private.actor_permissions
 SELECT u.user_id,p FROM public.user_profiles u CROSS JOIN unnest(ARRAY['mtg_view','mtg_update','mtg_approve']) p
 WHERE u.user_id IN ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003');
