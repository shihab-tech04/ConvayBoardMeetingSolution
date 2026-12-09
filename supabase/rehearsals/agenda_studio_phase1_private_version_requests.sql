-- A06/A07 Batch 01 candidate DDL; isolated rehearsal only.
-- Requires the existing Convay schema. Do not apply to production before recovery and integration gates.
-- Mutable agenda content stays in public.convay_entity_records; no duplicate editable store.
BEGIN;
CREATE TABLE convay_private.studio_versions (
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 root_id text NOT NULL CHECK (length(root_id) BETWEEN 1 AND 180),
 version_no integer NOT NULL CHECK (version_no > 0),
 base_version integer CHECK (base_version > 0 AND base_version < version_no),
 state text NOT NULL CHECK (state IN ('Draft','Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')),
 archived_at timestamptz,
 created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
 PRIMARY KEY (tenant_id,root_id,version_no),
 FOREIGN KEY (tenant_id,root_id,base_version) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no)
);
CREATE UNIQUE INDEX studio_one_active_version ON convay_private.studio_versions(tenant_id,root_id)
 WHERE archived_at IS NULL AND state IN ('Draft','Pending Approval','Partially Approved');
CREATE TABLE convay_private.studio_requests (
 tenant_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 operation text NOT NULL CHECK (operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')),
 request_id uuid NOT NULL,
 root_id text NOT NULL,
 version_no integer NOT NULL,
 input_hash text NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
 result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
 committed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,actor_id,operation,request_id),
 FOREIGN KEY (tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT,
 CHECK ((result->>'request_id' = request_id::text) IS TRUE),
 CHECK ((result->>'operation' = operation) IS TRUE),
 CHECK ((result->>'root_id' = root_id) IS TRUE),
 CHECK ((jsonb_typeof(result->'version_no') = 'number' AND result->>'version_no' = version_no::text) IS TRUE),
 CHECK ((jsonb_typeof(result->'ok') = 'boolean') IS TRUE),
 CHECK ((CASE WHEN result->'ok' = 'true'::jsonb THEN
   jsonb_typeof(result->'revision')='string' AND
   CASE WHEN result->>'revision' ~ '^[1-9][0-9]{0,18}$' THEN (result->>'revision')::numeric <= 9223372036854775807::numeric ELSE false END
   AND jsonb_typeof(result->'data')='object'
 ELSE jsonb_typeof(result->'code')='string' AND jsonb_typeof(result->'retryable')='boolean' END) IS TRUE)
);
ALTER TABLE convay_private.studio_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_versions,convay_private.studio_requests FROM PUBLIC,anon,authenticated;
-- No app-role grants, policies, RPC, capability or phase-2 operation are enabled.
-- Current authorization and root binding must be rechecked in the eventual transaction dispatcher.
-- A stored outcome must not be returned solely because the UUID matches.
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='convay_private' AND c.relname IN ('studio_versions','studio_requests') AND NOT c.relrowsecurity) THEN
 RAISE EXCEPTION 'RLS missing'; END IF;
 IF has_table_privilege('authenticated','convay_private.studio_versions','SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('authenticated','convay_private.studio_requests','SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('anon','convay_private.studio_versions','SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('anon','convay_private.studio_requests','SELECT,INSERT,UPDATE,DELETE') THEN
 RAISE EXCEPTION 'Unexpected direct app access'; END IF;
END $$;
-- Rehearsal intentionally rolls back; promotion to migration requires full integration evidence.
ROLLBACK;
