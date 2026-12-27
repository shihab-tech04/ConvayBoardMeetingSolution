CREATE TABLE auth.users(id uuid PRIMARY KEY);
INSERT INTO auth.users SELECT user_id FROM public.user_profiles;
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,not_after timestamptz);
INSERT INTO auth.sessions VALUES('00000000-0000-0000-0000-000000000301','00000000-0000-0000-0000-000000000001',NULL),
 ('00000000-0000-0000-0000-000000000302','00000000-0000-0000-0000-000000000002',NULL);
UPDATE public.user_profiles SET account_role='super_admin' WHERE user_id='00000000-0000-0000-0000-000000000001';
INSERT INTO convay_private.actor_permissions
 SELECT '00000000-0000-0000-0000-000000000001',p FROM unnest(ARRAY['admin_config','admin_retention']) p ON CONFLICT DO NOTHING;
INSERT INTO convay_private.actor_permissions
 SELECT '00000000-0000-0000-0000-000000000002',p FROM unnest(ARRAY['admin_config','admin_retention']) p ON CONFLICT DO NOTHING;
ALTER TABLE public.convay_entity_records ADD COLUMN updated_at timestamptz DEFAULT clock_timestamp();
CREATE TABLE public.convay_document_content(id text PRIMARY KEY,document_id text NOT NULL,content text,storage_path text,stored_at timestamptz NOT NULL);
CREATE TABLE convay_private.storage_cleanup_queue(storage_path text PRIMARY KEY,document_id text NOT NULL,queued_at timestamptz DEFAULT now());
CREATE SCHEMA storage;
CREATE TABLE storage.objects(bucket_id text,name text,PRIMARY KEY(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage,convay_private TO authenticated;
GRANT SELECT,DELETE ON storage.objects TO authenticated;
CREATE POLICY fixture_select ON storage.objects FOR SELECT TO authenticated USING(true);
CREATE POLICY fixture_delete ON storage.objects FOR DELETE TO authenticated USING(true);
