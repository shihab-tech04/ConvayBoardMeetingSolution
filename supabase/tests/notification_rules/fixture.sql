-- Synthetic isolated database. The existing template renderer is loaded separately.
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth; CREATE SCHEMA convay_private;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE TABLE public.user_profiles(user_id uuid PRIMARY KEY,display_name text,account_role text,account_status text);
CREATE TABLE public.convay_user_roles(user_id uuid,role_id text);
CREATE TABLE public.convay_roles(id text PRIMARY KEY,status text);
CREATE TABLE public.convay_role_permissions(role_id text,permission_id text);
CREATE TABLE public.convay_permissions(id text PRIMARY KEY,status text);
CREATE TABLE convay_private.tenants(id uuid PRIMARY KEY,lifecycle_state text);
CREATE TABLE convay_private.tenant_memberships(tenant_id uuid,user_id uuid,membership_state text,revoked_at timestamptz,revision bigint);
CREATE TABLE public.convay_entity_records(entity_key text,record_id text,payload jsonb,tenant_id uuid,revision bigint,
 PRIMARY KEY(entity_key,record_id));
CREATE TABLE public.convay_user_notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 recipient_user_id uuid,type text,priority text,title text,message text,module text,destination jsonb);
CREATE TABLE convay_private.communication_templates(id uuid PRIMARY KEY,tenant_id uuid,channel text,trigger_event text,
 active_revision integer,archived boolean DEFAULT false);
CREATE TABLE convay_private.communication_template_versions(template_id uuid,revision integer,name text,subject text,body text,
 PRIMARY KEY(template_id,revision));
CREATE FUNCTION convay_private.has_permission(p text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id=auth.uid() AND account_status='active' AND account_role='super_admin')
$$;
CREATE FUNCTION convay_private.tenant_member_active(t uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants w ON w.id=m.tenant_id
  JOIN public.user_profiles p ON p.user_id=m.user_id WHERE m.tenant_id=t AND m.user_id=auth.uid()
  AND m.membership_state='active' AND m.revoked_at IS NULL AND m.revision>0 AND w.lifecycle_state='active' AND p.account_status='active')
$$;
CREATE FUNCTION convay_private.legacy_unscoped_authorized() RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM public.user_profiles WHERE user_id=auth.uid() AND account_role='super_admin' AND account_status='active')
$$;
CREATE FUNCTION public.convay_communication_template_scopes(p text) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT '[{"tenant_id":null,"label":"Legacy"}]'::jsonb
$$;
CREATE FUNCTION convay_private.premeeting_roster(m public.convay_entity_records) RETURNS jsonb
 LANGUAGE sql VOLATILE AS $$ SELECT m.payload->'fixture_roster' $$;
INSERT INTO auth.users VALUES
 ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002'),
 ('00000000-0000-0000-0000-000000000003'),('00000000-0000-0000-0000-000000000004');
INSERT INTO public.user_profiles VALUES
 ('00000000-0000-0000-0000-000000000001','Admin','super_admin','active'),
 ('00000000-0000-0000-0000-000000000002','Member','member','active'),
 ('00000000-0000-0000-0000-000000000003','Unprivileged','member','active'),
 ('00000000-0000-0000-0000-000000000004','Other','member','active');
INSERT INTO convay_private.tenants VALUES ('00000000-0000-0000-0000-000000000101','active'),
 ('00000000-0000-0000-0000-000000000102','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000001','active',NULL,1),
 ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000002','active',NULL,1),
 ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000003','active',NULL,1),
 ('00000000-0000-0000-0000-000000000102','00000000-0000-0000-0000-000000000004','active',NULL,1);
INSERT INTO public.convay_roles VALUES ('reader','Active');
INSERT INTO public.convay_permissions VALUES ('mtg_view','Active');
INSERT INTO public.convay_role_permissions VALUES ('reader','mtg_view');
INSERT INTO public.convay_user_roles VALUES ('00000000-0000-0000-0000-000000000002','reader');
INSERT INTO convay_private.communication_templates VALUES
 ('00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000101','System Notification','Meeting Scheduled',1,false),
 ('00000000-0000-0000-0000-000000000202','00000000-0000-0000-0000-000000000102','System Notification','Meeting Scheduled',1,false);
INSERT INTO convay_private.communication_template_versions VALUES
 ('00000000-0000-0000-0000-000000000201',1,'Meeting notice','Meeting {{meeting_title}}','Hello {{recipient_name}}'),
 ('00000000-0000-0000-0000-000000000201',2,'Meeting notice 2','Meeting {{meeting_title}}','Hello {{recipient_name}}'),
 ('00000000-0000-0000-0000-000000000202',1,'Other notice','Other','Other');
