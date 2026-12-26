-- Disposable Supabase only. The transaction is rolled back by the assertion file.
BEGIN;
CREATE SCHEMA IF NOT EXISTS convay_private;
CREATE TABLE convay_private.studio_snapshots(tenant_id uuid,root_id text,version_no int);
INSERT INTO convay_private.studio_snapshots
SELECT 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','root',n FROM generate_series(1,3) n;
CREATE TABLE public.convay_entity_records(
  entity_key text,record_id text,tenant_id uuid,created_by uuid,payload jsonb,revision bigint
);
INSERT INTO public.convay_entity_records VALUES
  ('bms.agenda','root','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '11111111-1111-4111-8111-111111111111','{"id":"root","agenda_studio":{"business_version":4}}',1);
CREATE TABLE convay_private.studio_attachment_link(
 tenant_id uuid,root_id text,version_no int,origin text,link_id uuid,item_id text,
 document_id text,document_version_id text,display_order int,linked_at timestamptz,linked_by uuid,
 upload_id uuid,file_name text,mime_type text,bytes bigint,sha256 text
);
CREATE FUNCTION convay_private.studio_lock_tree(uuid,text,int,uuid)
RETURNS jsonb LANGUAGE sql AS $$ SELECT '[{"id":"root","revision":1}]'::jsonb $$;
-- The second actor can see only v3. Neither actor may see v2.
CREATE FUNCTION convay_private.studio_frozen_capacity(uuid,text,int,uuid)
RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE
  WHEN $4='11111111-1111-4111-8111-111111111111' AND $3 IN (1,3) THEN 'maker'
  WHEN $4='22222222-2222-4222-8222-222222222222' AND $3=3 THEN 'to'
  ELSE NULL END
$$;
CREATE FUNCTION convay_private.studio_project_frozen_tree(p_tenant uuid,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
BEGIN
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,auth.uid()) IS NULL THEN
  RAISE EXCEPTION 'Unauthorized test version' USING ERRCODE='42501';
 END IF;
 RETURN jsonb_build_object('root',jsonb_build_object('agenda_studio',jsonb_build_object(
  'business_version',p_version,'snapshots',jsonb_build_array(jsonb_build_object('version_number',p_version)),
  'comments',jsonb_build_array(jsonb_build_object('round_version',p_version)),
  'timeline',jsonb_build_array(jsonb_build_object('version_number',p_version))
  )),'version_no',p_version);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_frozen_tree(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;
