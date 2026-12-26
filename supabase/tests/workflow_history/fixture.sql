-- Disposable PostgreSQL fixture. All identities and records are synthetic.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA convay_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
CREATE TABLE public.user_profiles(user_id uuid PRIMARY KEY,display_name text);
CREATE TABLE convay_private.tenants(id uuid PRIMARY KEY,display_name text);
CREATE TABLE convay_private.tenant_memberships(tenant_id uuid,user_id uuid,PRIMARY KEY(tenant_id,user_id));
CREATE TABLE convay_private.permissions(user_id uuid,permission text,PRIMARY KEY(user_id,permission));
CREATE TABLE convay_private.legacy_users(user_id uuid PRIMARY KEY);
CREATE TABLE convay_private.record_grants(tenant_id uuid,root_id text,version_no integer,user_id uuid,
 PRIMARY KEY(tenant_id,root_id,version_no,user_id));
CREATE FUNCTION convay_private.has_permission(p text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.permissions WHERE user_id=auth.uid() AND permission=p)
$$;
CREATE FUNCTION convay_private.tenant_member_active(p uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.tenant_memberships WHERE tenant_id=p AND user_id=auth.uid())
$$;
CREATE FUNCTION convay_private.legacy_unscoped_authorized() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.legacy_users WHERE user_id=auth.uid())
$$;
CREATE FUNCTION convay_private.registry_authorized(k text,a text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT a='read' AND CASE k WHEN 'bms.workflows' THEN convay_private.has_permission('admin_workflows')
  WHEN 'bms.approvalrules' THEN convay_private.has_permission('admin_approvals') ELSE false END
$$;
CREATE FUNCTION convay_private.studio_frozen_capacity(t uuid,r text,v integer,u uuid) RETURNS text
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM convay_private.record_grants WHERE
  (tenant_id,root_id,version_no,user_id)=(t,r,v,u)) AND convay_private.tenant_member_active(t)
  THEN 'checker' END
$$;
CREATE TABLE convay_private.entity_changes(change_id bigint PRIMARY KEY,entity_key text,record_id text,
 revision bigint,operation text,actor_id uuid,previous_payload jsonb,new_payload jsonb,
 happened_at timestamptz,scope_recorded boolean,tenant_id uuid);
CREATE TABLE convay_private.studio_events(event_id uuid PRIMARY KEY,tenant_id uuid,root_id text,
 version_no integer,actor_id uuid,action text,occurred_at timestamptz,data jsonb);
CREATE TABLE convay_private.studio_decisions(tenant_id uuid,root_id text,version_no integer,
 user_id uuid,decision text,reason text,capacity text,PRIMARY KEY(tenant_id,root_id,version_no,user_id));
REVOKE ALL ON ALL TABLES IN SCHEMA convay_private FROM public,anon,authenticated,service_role;
INSERT INTO public.user_profiles VALUES
 ('00000000-0000-0000-0000-000000000001','Reviewer'),
 ('00000000-0000-0000-0000-000000000002','Workflow manager'),
 ('00000000-0000-0000-0000-000000000003','Unprivileged');
INSERT INTO convay_private.tenants VALUES
 ('00000000-0000-0000-0000-000000000101','Workspace A'),
 ('00000000-0000-0000-0000-000000000102','Workspace B');
INSERT INTO convay_private.tenant_memberships VALUES
 ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000001'),
 ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000002'),
 ('00000000-0000-0000-0000-000000000102','00000000-0000-0000-0000-000000000003');
INSERT INTO convay_private.permissions VALUES
 ('00000000-0000-0000-0000-000000000001','admin_workflows'),
 ('00000000-0000-0000-0000-000000000001','admin_approvals'),
 ('00000000-0000-0000-0000-000000000002','admin_workflows');
INSERT INTO convay_private.legacy_users VALUES ('00000000-0000-0000-0000-000000000001');
INSERT INTO convay_private.record_grants VALUES
 ('00000000-0000-0000-0000-000000000101','A-1',1,'00000000-0000-0000-0000-000000000001'),
 ('00000000-0000-0000-0000-000000000101','A-1',2,'00000000-0000-0000-0000-000000000001');
INSERT INTO convay_private.entity_changes VALUES
 (1,'bms.workflows','WF-A',1,'INSERT','00000000-0000-0000-0000-000000000001',NULL,'{"workflow_name":"Meeting workflow","status":"Active"}','2026-12-20 10:00Z',true,'00000000-0000-0000-0000-000000000101'),
 (2,'bms.approvalrules','AR-A',2,'UPDATE','00000000-0000-0000-0000-000000000001',NULL,'{"rule_name":"Approval rule","reason":"Updated rule"}','2026-12-20 10:00Z',true,'00000000-0000-0000-0000-000000000101'),
 (3,'bms.workflows','WF-B',1,'INSERT',NULL,NULL,'{"workflow_name":"Other workspace"}','2026-12-20 10:00Z',true,'00000000-0000-0000-0000-000000000102'),
 (4,'bms.workflows','UNATTRIBUTED',1,'INSERT',NULL,NULL,'{"workflow_name":"Unknown"}','2026-12-20 10:00Z',false,'00000000-0000-0000-0000-000000000101'),
 (5,'bms.workflows','WF-LEGACY',1,'INSERT',NULL,NULL,'{"workflow_name":"Legacy"}','2026-12-19 10:00Z',true,NULL),
 (6,'bms.documents','DOC-A',1,'INSERT',NULL,NULL,'{}','2026-12-20 10:00Z',true,'00000000-0000-0000-0000-000000000101');
INSERT INTO convay_private.studio_events VALUES
 ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000101','A-1',1,'00000000-0000-0000-0000-000000000001','review_decision','2026-12-21 10:00Z','{"decision":"rejected"}'),
 ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000101','A-1',2,'00000000-0000-0000-0000-000000000001','review_decision','2026-12-21 11:00Z','{"decision":"approved"}'),
 ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000101','A-1',2,'00000000-0000-0000-0000-000000000001','version_create','2026-12-21 10:30Z','{"reason":"Revision requested","status_to":"Draft"}'),
 ('10000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000101','RESTRICTED',1,'00000000-0000-0000-0000-000000000001','review_decision','2026-12-21 12:00Z','{"decision":"approved"}'),
 ('10000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000102','B-1',1,'00000000-0000-0000-0000-000000000003','review_decision','2026-12-21 12:00Z','{"decision":"approved"}');
INSERT INTO convay_private.studio_decisions VALUES
 ('00000000-0000-0000-0000-000000000101','A-1',1,'00000000-0000-0000-0000-000000000001','rejected','Review reason','checker'),
 ('00000000-0000-0000-0000-000000000101','A-1',2,'00000000-0000-0000-0000-000000000001','approved',NULL,'checker');
