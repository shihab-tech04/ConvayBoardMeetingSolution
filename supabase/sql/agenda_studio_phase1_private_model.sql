-- Candidate private persistence model, V2.0 A06/A07/A08, C01-C06 only.
-- Install only in isolated test database. Existing public registry remains the draft store.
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
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 operation text NOT NULL CHECK (operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')),
 request_id uuid NOT NULL,
 root_id text,
 version_no integer,
 input_hash text NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
 result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
 committed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,actor_id,operation,request_id),
 FOREIGN KEY (tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT,
 CHECK ((result->>'request_id' = request_id::text) IS TRUE),
 CHECK ((result->>'operation' = operation) IS TRUE),
 CHECK (result ? 'root_id' AND result->>'root_id' IS NOT DISTINCT FROM root_id),
 CHECK (result ? 'version_no' AND result->>'version_no' IS NOT DISTINCT FROM version_no::text),
 CHECK ((root_id IS NULL)=(version_no IS NULL)),
 CHECK (root_id IS NOT NULL OR (operation='setup_create' AND result->'ok'='false'::jsonb)),
 CHECK ((jsonb_typeof(result->'ok') = 'boolean') IS TRUE),
 -- The immutable row identity and terminal outcome must agree with every wire flag.
 CHECK ((result->>'tenant_id' = tenant_id::text AND result->>'actor_id' = actor_id::text) IS TRUE),
 CHECK ((jsonb_typeof(result->'committed')='boolean' AND result->'committed'=result->'ok') IS TRUE),
 CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND result->>'status'='Draft'
 ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE),
 CHECK (NOT COALESCE((result->'data') ? 'committed',false) OR (result->'data'->'committed'=result->'committed') IS TRUE),
 CHECK ((CASE WHEN result->'ok' = 'true'::jsonb THEN
   root_id IS NOT NULL AND jsonb_typeof(result->'version_no')='number' AND jsonb_typeof(result->'revision')='string' AND
   CASE WHEN result->>'revision' ~ '^[1-9][0-9]{0,18}$' THEN (result->>'revision')::numeric <= 9223372036854775807::numeric ELSE false END
   AND jsonb_typeof(result->'data')='object'
 ELSE jsonb_typeof(result->'code')='string' AND jsonb_typeof(result->'retryable')='boolean' AND result->>'outcome'='definitive_noncommit' END) IS TRUE)
);
ALTER TABLE convay_private.studio_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_versions,convay_private.studio_requests FROM PUBLIC,anon,authenticated;

CREATE TABLE convay_private.studio_events (
 event_id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no int NOT NULL,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 action text NOT NULL CHECK (action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')),
 occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 data jsonb NOT NULL CHECK (jsonb_typeof(data)='object'),
 FOREIGN KEY (tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT
);
CREATE INDEX studio_event_scope_idx ON convay_private.studio_events(tenant_id,root_id,version_no,occurred_at);
CREATE TABLE convay_private.studio_uploads (
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 upload_id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
 creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 reserved_item_id text NOT NULL CHECK(length(reserved_item_id) BETWEEN 1 AND 180),
 storage_version text,
 storage_path text NOT NULL UNIQUE,
 file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
 mime_type text NOT NULL CHECK (mime_type IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation','text/plain','text/csv','application/csv','image/png','image/jpeg')),
 bytes bigint NOT NULL CHECK (bytes BETWEEN 1 AND 15728640),
 sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
 state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','verified','abandoned')),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 verified_at timestamptz,
 PRIMARY KEY(tenant_id,upload_id),
 UNIQUE(tenant_id,root_id,version_no,upload_id),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT,
 CHECK (storage_path=tenant_id::text||'/'||encode(convert_to(root_id,'UTF8'),'hex')||'/'||upload_id::text||'/original'),
 CHECK ((state='verified')=(verified_at IS NOT NULL)),
 CHECK ((state='verified')=(NULLIF(storage_version,'') IS NOT NULL))
);
CREATE TABLE convay_private.studio_attachment_link (
 link_id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 tenant_id uuid NOT NULL,root_id text NOT NULL,version_no int NOT NULL,item_id text NOT NULL CHECK(length(item_id) BETWEEN 1 AND 180),
 origin text NOT NULL CHECK(origin IN ('staged','library')),
 upload_id uuid,document_id text,document_version_id text,
 library_storage_path text,library_storage_version text,
 linked_at timestamptz NOT NULL DEFAULT statement_timestamp(),linked_by uuid NOT NULL DEFAULT auth.uid(),
 display_order int NOT NULL CHECK(display_order>=0),
 sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
 file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
 mime_type text NOT NULL,
 bytes bigint NOT NULL CHECK(bytes BETWEEN 1 AND 15728640),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,root_id,version_no,upload_id) REFERENCES convay_private.studio_uploads(tenant_id,root_id,version_no,upload_id) ON DELETE RESTRICT,
 CHECK ((origin='staged' AND upload_id IS NOT NULL AND document_id IS NULL AND document_version_id IS NULL AND library_storage_path IS NULL AND library_storage_version IS NULL) OR
        (origin='library' AND upload_id IS NULL AND document_id IS NOT NULL AND length(document_id) BETWEEN 1 AND 180 AND document_version_id IS NOT NULL AND length(document_version_id) BETWEEN 1 AND 180 AND NULLIF(library_storage_path,'') IS NOT NULL AND NULLIF(library_storage_version,'') IS NOT NULL))
);
CREATE UNIQUE INDEX studio_unique_staged_pin ON convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,upload_id) WHERE origin='staged';
CREATE UNIQUE INDEX studio_unique_library_pin ON convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,document_id,document_version_id) WHERE origin='library';
CREATE INDEX studio_link_scope_idx ON convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,display_order);
ALTER TABLE convay_private.studio_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_attachment_link ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_events,convay_private.studio_uploads,convay_private.studio_attachment_link FROM PUBLIC,anon,authenticated;
-- Preserve verified metadata and scope; unlink never mutates the stored file.
CREATE FUNCTION convay_private.studio_guard_upload_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Staged file deletion requires separate retention authority' USING ERRCODE='42501'; END IF;
 IF (NEW.tenant_id,NEW.root_id,NEW.version_no,NEW.upload_id,NEW.creator_id,NEW.reserved_item_id,NEW.storage_path,NEW.file_name,NEW.mime_type,NEW.bytes,NEW.sha256,NEW.created_at)
 IS DISTINCT FROM (OLD.tenant_id,OLD.root_id,OLD.version_no,OLD.upload_id,OLD.creator_id,OLD.reserved_item_id,OLD.storage_path,OLD.file_name,OLD.mime_type,OLD.bytes,OLD.sha256,OLD.created_at) OR
    OLD.state IN ('verified','abandoned') OR NEW.state NOT IN ('verified','abandoned') THEN
  RAISE EXCEPTION 'Staged upload identity or terminal state is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER studio_upload_identity_guard BEFORE UPDATE OR DELETE ON convay_private.studio_uploads FOR EACH ROW EXECUTE FUNCTION convay_private.studio_guard_upload_identity();
REVOKE ALL ON FUNCTION convay_private.studio_guard_upload_identity() FROM PUBLIC,anon,authenticated;
CREATE FUNCTION convay_private.studio_guard_attachment_pin() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_tenant uuid;v_root text;v_version int;v_state text;v_archived timestamptz;u convay_private.studio_uploads%ROWTYPE;
BEGIN
 v_tenant:=CASE WHEN TG_OP='DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
 v_root:=CASE WHEN TG_OP='DELETE' THEN OLD.root_id ELSE NEW.root_id END;
 v_version:=CASE WHEN TG_OP='DELETE' THEN OLD.version_no ELSE NEW.version_no END;
 SELECT state,archived_at INTO v_state,v_archived FROM convay_private.studio_versions WHERE tenant_id=v_tenant AND root_id=v_root AND version_no=v_version;
 IF NOT FOUND OR v_state<>'Draft' OR v_archived IS NOT NULL THEN RAISE EXCEPTION 'Attachment pin is not editable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF TG_OP='UPDATE' AND (NEW.link_id,NEW.tenant_id,NEW.root_id,NEW.version_no,NEW.item_id,NEW.origin,NEW.upload_id,NEW.document_id,NEW.document_version_id,NEW.library_storage_path,NEW.library_storage_version,NEW.linked_at,NEW.linked_by,NEW.sha256,NEW.file_name,NEW.mime_type,NEW.bytes)
 IS DISTINCT FROM (OLD.link_id,OLD.tenant_id,OLD.root_id,OLD.version_no,OLD.item_id,OLD.origin,OLD.upload_id,OLD.document_id,OLD.document_version_id,OLD.library_storage_path,OLD.library_storage_version,OLD.linked_at,OLD.linked_by,OLD.sha256,OLD.file_name,OLD.mime_type,OLD.bytes) THEN
 RAISE EXCEPTION 'Attachment pin identity is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=v_tenant AND root_id=v_root AND version_no=v_version AND upload_id=NEW.upload_id;
  IF NOT FOUND OR u.state<>'verified' OR (u.sha256,u.file_name,u.mime_type,u.bytes) IS DISTINCT FROM (NEW.sha256,NEW.file_name,NEW.mime_type,NEW.bytes) THEN
   RAISE EXCEPTION 'Verified staged file with matching metadata required' USING ERRCODE='23514'; END IF;
 END IF;
 -- Library origin must additionally pass exact current document/version ACL and checksum
 -- in the guarded dispatcher; this trigger does not establish that authority.
 RETURN NEW;
END $$;
CREATE TRIGGER studio_attachment_pin_guard BEFORE INSERT OR UPDATE OR DELETE ON convay_private.studio_attachment_link FOR EACH ROW EXECUTE FUNCTION convay_private.studio_guard_attachment_pin();
REVOKE ALL ON FUNCTION convay_private.studio_guard_attachment_pin() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION convay_private.studio_immutable_receipt_event() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Committed Studio outcome and event are immutable' USING ERRCODE='42501'; END $$;
CREATE TRIGGER studio_requests_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_requests FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();
CREATE TRIGGER studio_events_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_events FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();
REVOKE ALL ON FUNCTION convay_private.studio_immutable_receipt_event() FROM PUBLIC,anon,authenticated;
