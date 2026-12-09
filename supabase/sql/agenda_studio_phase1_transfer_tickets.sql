-- C05: private, short-lived, opaque transfer tickets for the trusted byte gateway.
-- No public or service-role endpoint is granted here. No URL is advertised or issued
-- to the frontend until the approved provider integration and activation gates pass.
CREATE TABLE convay_private.studio_transfer_tickets (
 ticket_hash text PRIMARY KEY CHECK(ticket_hash ~ '^[0-9a-f]{64}$'),
 tenant_id uuid NOT NULL,root_id text NOT NULL,version_no int NOT NULL,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 item_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('upload','download')),
 upload_id uuid,
 link_id uuid,
 bucket text NOT NULL CHECK(bucket IN ('agenda-staging','convay-documents')),
 storage_path text NOT NULL,
 storage_version text,
 bytes bigint NOT NULL CHECK(bytes BETWEEN 1 AND 15728640),
 mime_type text NOT NULL,
 sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 issued_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT,
 CHECK(expires_at>issued_at AND expires_at<=issued_at+interval '5 minutes'),
 CHECK(consumed_at IS NULL OR (kind='upload' AND consumed_at>=issued_at AND consumed_at<expires_at)),
 CHECK((kind='upload' AND bucket='agenda-staging' AND upload_id IS NOT NULL AND link_id IS NULL AND storage_version IS NULL)
    OR (kind='download' AND upload_id IS NULL AND link_id IS NOT NULL AND NULLIF(storage_version,'') IS NOT NULL))
);
CREATE INDEX studio_transfer_expiry_idx ON convay_private.studio_transfer_tickets(expires_at);
ALTER TABLE convay_private.studio_transfer_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_transfer_tickets FROM PUBLIC,anon,authenticated;

-- Issue only after current maker/tenant/root/item authorization and exact pin or
-- reservation validation. Return the bearer token to the trusted server once;
-- never include it in the immutable request receipt, audit log or registry.
CREATE FUNCTION convay_private.studio_issue_transfer_ticket(
 p_tenant uuid,p_root text,p_version int,p_item text,p_kind text,p_upload uuid DEFAULT NULL,p_link uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); tree jsonb; u convay_private.studio_uploads;
 o jsonb; raw_token text; h text; issued timestamptz; expiry timestamptz;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 PERFORM convay_private.studio_require_item(tree,p_item);
 IF p_kind='upload' AND p_upload IS NOT NULL AND p_link IS NULL THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version
   AND upload_id=p_upload AND creator_id=actor AND reserved_item_id=p_item AND state='reserved' FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id='agenda-staging' AND NOT b.public AND b.file_size_limit BETWEEN u.bytes AND 15728640)
    OR EXISTS(SELECT 1 FROM storage.objects x WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path) THEN
   RAISE EXCEPTION 'Upload reservation unavailable' USING ERRCODE='42501';
  END IF;
  o:=jsonb_build_object('bucket','agenda-staging','storage_path',u.storage_path,'storage_version',NULL,'bytes',u.bytes,'mime_type',u.mime_type,'sha256',u.sha256);
 ELSIF p_kind='download' AND p_upload IS NULL AND p_link IS NOT NULL THEN
  o:=convay_private.studio_attachment_object(p_tenant,p_root,p_version,p_item,p_link);
 ELSE RAISE EXCEPTION 'Invalid transfer identity' USING ERRCODE='22023';
 END IF;
 raw_token:=replace(pg_catalog.gen_random_uuid()::text,'-','')||replace(pg_catalog.gen_random_uuid()::text,'-','');
 h:=encode(sha256(convert_to(raw_token,'UTF8')),'hex');
 issued:=clock_timestamp();expiry:=issued+interval '5 minutes';
 INSERT INTO convay_private.studio_transfer_tickets(ticket_hash,tenant_id,root_id,version_no,actor_id,item_id,kind,upload_id,link_id,
  bucket,storage_path,storage_version,bytes,mime_type,sha256,issued_at,expires_at)
 VALUES(h,p_tenant,p_root,p_version,actor,p_item,p_kind,p_upload,p_link,o->>'bucket',o->>'storage_path',o->>'storage_version',
  (o->>'bytes')::bigint,o->>'mime_type',o->>'sha256',issued,expiry);
 RETURN jsonb_build_object('token',raw_token,'expires_at',expiry,'method',CASE p_kind WHEN 'upload' THEN 'PUT' ELSE 'GET' END);
END $$;

-- Trusted server-side redemption only. No caller-chosen tenant, path or actor.
-- Upload claims are single-use; a new authorized ticket may be issued for an
-- unfilled reservation. The provider must write with upsert=false. Download
-- grants expire in at most 5 minutes and may be reused for preview/range reads.
-- Current maker/tenant membership and live pinned object metadata are rechecked.
CREATE FUNCTION convay_private.studio_claim_transfer_ticket(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t convay_private.studio_transfer_tickets; h text; u convay_private.studio_uploads; l convay_private.studio_attachment_link;
 v convay_private.studio_versions; r public.convay_entity_records; now_at timestamptz;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 h:=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=h;
 IF NOT FOUND OR t.expires_at<=clock_timestamp() OR (p_method='PUT')<>(t.kind='upload') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 -- Canonical root -> version -> ticket/pin ordering; lock and re-read scope.
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=t.root_id AND tenant_id=t.tenant_id FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM t.actor_id OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR r.payload->>'studio_root_id' IS DISTINCT FROM t.root_id OR r.payload->>'studio_version_no' IS DISTINCT FROM t.version_no::text
  OR NULLIF(r.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM t.actor_id OR v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>r.revision
  OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_view')
  OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_submit') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t.tenant_id
  AND e.record_id=t.item_id AND e.created_by=t.actor_id AND e.payload->>'studio_root_id'=t.root_id AND e.payload->>'studio_version_no'=t.version_no::text
  AND e.payload->>'approval_status'='Draft' AND NULLIF(e.payload->>'archived_at','') IS NULL FOR SHARE) THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=h FOR UPDATE;
 now_at:=clock_timestamp();
 IF NOT FOUND OR t.expires_at<=now_at OR (t.kind='upload' AND t.consumed_at IS NOT NULL) THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 IF t.kind='upload' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no
   AND upload_id=t.upload_id AND creator_id=t.actor_id AND reserved_item_id=t.item_id AND state='reserved' FOR UPDATE;
  IF NOT FOUND OR (u.storage_path,u.bytes,u.mime_type,u.sha256) IS DISTINCT FROM (t.storage_path,t.bytes,t.mime_type,t.sha256)
   OR NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id=t.bucket AND NOT b.public AND b.file_size_limit BETWEEN t.bytes AND 15728640)
   OR EXISTS(SELECT 1 FROM storage.objects x WHERE x.bucket_id=t.bucket AND x.name=t.storage_path) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
  END IF;
  UPDATE convay_private.studio_transfer_tickets SET consumed_at=now_at WHERE ticket_hash=h;
 ELSE
  SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no
   AND item_id=t.item_id AND link_id=t.link_id FOR SHARE;
  IF NOT FOUND OR (l.bytes,l.mime_type,l.sha256) IS DISTINCT FROM (t.bytes,t.mime_type,t.sha256) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
  END IF;
  IF l.origin='staged' THEN
   IF t.bucket<>'agenda-staging' OR NOT EXISTS(SELECT 1 FROM convay_private.studio_uploads x WHERE x.tenant_id=t.tenant_id AND x.root_id=t.root_id
    AND x.version_no=t.version_no AND x.upload_id=l.upload_id AND x.state='verified' AND x.storage_path=t.storage_path AND x.storage_version=t.storage_version FOR SHARE) THEN
    RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
  ELSE
   -- Document-specific ACL is checked at issuance; never mint a new URL from a
   -- ticket. Existing signed URLs are bounded by expiry. Recheck active doc grant
   -- and exact current document/version state on redemption as defense in depth.
   IF t.bucket<>'convay-documents' OR (l.library_storage_path,l.library_storage_version) IS DISTINCT FROM (t.storage_path,t.storage_version)
    OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'doc_view')
    OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records a JOIN public.convay_entity_records b
      ON b.entity_key='bms.docversions' AND b.tenant_id=a.tenant_id AND b.record_id=l.document_version_id
      AND b.payload->>'document_id'=a.record_id AND b.payload->>'version_id'=b.record_id
      WHERE a.entity_key='bms.documents' AND a.tenant_id=t.tenant_id AND a.record_id=l.document_id
       AND a.payload->>'approval_status'='Approved' AND NULLIF(a.payload->>'archived_at','') IS NULL AND COALESCE(a.payload->>'workflow_status','')<>'Archived'
       AND b.payload->>'approval_status'='Approved' AND NULLIF(b.payload->>'archived_at','') IS NULL AND b.payload->>'checksum'=t.sha256 FOR SHARE OF a,b)
    OR NOT EXISTS(SELECT 1 FROM public.convay_document_content c WHERE c.id='file:'||l.document_id||':'||l.document_version_id
      AND c.document_id=l.document_id AND c.version_id=l.document_version_id AND c.content_type='original_file'
      AND c.storage_path=t.storage_path AND c.size=t.bytes AND c.mime_type=t.mime_type FOR SHARE) THEN
    RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM storage.objects x JOIN storage.buckets b ON b.id=x.bucket_id AND NOT b.public
    WHERE x.bucket_id=t.bucket AND x.name=t.storage_path AND x.version=t.storage_version
    AND x.metadata->>'size'=t.bytes::text AND x.metadata->>'mimetype'=t.mime_type FOR SHARE OF x,b) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN jsonb_build_object('tenant_id',t.tenant_id,'actor_id',t.actor_id,'root_id',t.root_id,'version_no',t.version_no,'item_id',t.item_id,
  'kind',t.kind,'upload_id',t.upload_id,'link_id',t.link_id,'bucket',t.bucket,'storage_path',t.storage_path,'storage_version',t.storage_version,
  'bytes',t.bytes,'mime_type',t.mime_type,'sha256',t.sha256,'expires_at',t.expires_at);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_issue_transfer_ticket(uuid,text,int,text,text,uuid,uuid),
 convay_private.studio_claim_transfer_ticket(text,text) FROM PUBLIC,anon,authenticated;
