-- Local test identities only. The real-Auth lane uses auth.sessions instead.
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,not_after timestamptz);
INSERT INTO public.user_profiles VALUES ('00000000-0000-0000-0000-000000000006','super_admin','active');
INSERT INTO auth.sessions VALUES ('00000000-0000-0000-0000-000000000301','00000000-0000-0000-0000-000000000006',NULL);
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.govbodies','body-a','00000000-0000-0000-0000-000000000101','{"id":"body-a","status":"Active"}'),
 ('bms.govbodies','body-b','00000000-0000-0000-0000-000000000102','{"id":"body-b","status":"Active"}');
