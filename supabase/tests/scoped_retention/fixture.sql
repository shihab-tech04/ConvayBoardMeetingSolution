-- Disposable extensions to the scoped workflow fixture.
ALTER TABLE public.convay_entity_records ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
CREATE SCHEMA storage;
CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text NOT NULL,name text NOT NULL);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage,convay_private TO authenticated;
GRANT SELECT,DELETE ON storage.objects TO authenticated;
GRANT USAGE ON SCHEMA storage TO service_role;
GRANT SELECT,DELETE ON storage.objects TO service_role;
ALTER ROLE service_role BYPASSRLS;
CREATE POLICY fixture_storage_access ON storage.objects FOR ALL TO authenticated USING(true) WITH CHECK(true);
INSERT INTO convay_private.actor_permissions VALUES
 ('00000000-0000-0000-0000-000000000001','admin_retention'),
 ('00000000-0000-0000-0000-000000000005','admin_retention');
