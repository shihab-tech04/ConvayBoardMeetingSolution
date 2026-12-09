-- C05 existing Document Library eligibility and immutable version/object pin.
-- Never create or publish Library records in Phase 1.
-- Revalidate the current exact Library document ACL for the ticket actor.
-- Preserve the existing owner / unshared nonsensitive / current user or role
-- grant policy, but never use a grant from another tenant or infer name identity.
-- Unscoped legacy shares are not evidence of tenant access.
CREATE OR REPLACE FUNCTION convay_private.studio_library_actor_allowed(p_tenant uuid,p_actor uuid,p_doc text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE owner_id uuid; confidentiality text; grant_row jsonb; expiry timestamptz;
BEGIN
 IF NOT convay_private.studio_user_has_grant(p_tenant,p_actor,'doc_view') THEN RETURN false; END IF;
 SELECT d.created_by,lower(COALESCE(d.payload->>'confidentiality','')) INTO owner_id,confidentiality
 FROM public.convay_entity_records d WHERE d.entity_key='bms.documents' AND d.tenant_id=p_tenant
 AND d.record_id=p_doc AND d.payload->>'doc_id'=p_doc;
 IF NOT FOUND THEN RETURN false; END IF;
 IF owner_id=p_actor THEN RETURN true; END IF;
 IF confidentiality !~ '(confidential|restricted|private|secret|sensitive)' AND NOT EXISTS(
  SELECT 1 FROM public.convay_entity_records a WHERE a.entity_key IN ('bms.doc.access','bms.doc.access_grants')
   AND a.payload->>'document_id'=p_doc) THEN RETURN true; END IF;
 FOR grant_row IN SELECT a.payload FROM public.convay_entity_records a
  WHERE a.entity_key IN ('bms.doc.access','bms.doc.access_grants') AND a.tenant_id=p_tenant
   AND a.payload->>'document_id'=p_doc AND a.payload->>'permission' IN ('view','comment','edit','admin')
   AND ((a.payload->>'subject_type'='user' AND a.payload->>'subject_id'=p_actor::text)
    OR (a.payload->>'subject_type'='role' AND EXISTS(SELECT 1 FROM public.convay_user_roles ur
      JOIN public.convay_roles r ON r.id=ur.role_id WHERE ur.user_id=p_actor AND r.status='Active' AND r.id::text=a.payload->>'subject_id')))
 LOOP
  IF grant_row->>'expires_at' IS NULL THEN RETURN true; END IF;
  IF grant_row->>'expires_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ]' THEN CONTINUE; END IF;
  BEGIN
   expiry:=(grant_row->>'expires_at')::timestamptz;
   IF expiry>statement_timestamp() THEN RETURN true; END IF;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN CONTINUE;
  END;
 END LOOP;
 RETURN false;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_library_actor_allowed(uuid,uuid,text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION convay_private.studio_library_resolve(p_tenant uuid,p_document text,p_version text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); d jsonb; v jsonb; c public.convay_document_content; o storage.objects;
BEGIN
 IF p_document IS NULL OR p_version IS NULL OR p_version='latest' OR p_document !~ '^[A-Za-z0-9_-]{1,160}$' OR p_version !~ '^[A-Za-z0-9_-]{1,160}$' THEN RAISE EXCEPTION 'Exact document and version required' USING ERRCODE='22023'; END IF;
 IF NOT convay_private.studio_library_actor_allowed(p_tenant,actor,p_document) OR NOT COALESCE(convay_private.document_scope_authorized(p_document,'view'),false) THEN RAISE EXCEPTION 'Document access unavailable' USING ERRCODE='42501'; END IF;
 SELECT a.payload,b.payload INTO d,v FROM public.convay_entity_records a
 JOIN public.convay_entity_records b ON b.entity_key='bms.docversions' AND b.tenant_id=a.tenant_id AND b.record_id=p_version AND b.payload->>'document_id'=a.record_id AND b.payload->>'version_id'=b.record_id
 WHERE a.entity_key='bms.documents' AND a.tenant_id=p_tenant AND a.record_id=p_document AND a.payload->>'doc_id'=a.record_id
 AND a.payload->>'approval_status'='Approved' AND NULLIF(a.payload->>'archived_at','') IS NULL AND COALESCE(a.payload->>'workflow_status','')<>'Archived'
 AND b.payload->>'approval_status'='Approved' AND NULLIF(b.payload->>'archived_at','') IS NULL FOR SHARE OF a,b;
 IF NOT FOUND OR v->>'checksum' IS NULL OR v->>'checksum' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Approved document version or verified checksum unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO c FROM public.convay_document_content WHERE id='file:'||p_document||':'||p_version AND document_id=p_document AND version_id=p_version AND content_type='original_file' FOR SHARE;
 IF NOT FOUND OR c.storage_path IS NULL OR split_part(c.storage_path,'/',1)<>p_document OR split_part(c.storage_path,'/',2)<>p_version
 OR split_part(c.storage_path,'/',3)<>'original' OR split_part(c.storage_path,'/',4) !~ '^[0-9a-f-]{36}$' OR array_length(string_to_array(c.storage_path,'/'),1)<>4 THEN RAISE EXCEPTION 'Exact private document content unavailable' USING ERRCODE='42501'; END IF;
 SELECT a.* INTO o FROM storage.objects a JOIN storage.buckets b ON b.id=a.bucket_id AND NOT b.public WHERE a.bucket_id='convay-documents' AND a.name=c.storage_path AND NULLIF(a.version,'') IS NOT NULL FOR SHARE OF a,b;
 IF NOT FOUND OR o.metadata->>'size' IS DISTINCT FROM c.size::text OR o.metadata->>'mimetype' IS DISTINCT FROM c.mime_type THEN RAISE EXCEPTION 'Private document object metadata mismatch' USING ERRCODE='23514'; END IF;
 PERFORM convay_private.studio_validate_upload_metadata(c.file_name,c.mime_type,c.size,v->>'checksum');
 RETURN jsonb_build_object('document_id',p_document,'document_version_id',p_version,'document_name',d->>'doc_name','version_number',v->>'version_number','sha256',v->>'checksum','file_name',c.file_name,'mime_type',c.mime_type,'bytes',c.size,'storage_path',c.storage_path,'storage_version',o.version);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_list_library(p_tenant uuid,p_query text,p_cursor text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); r record; o jsonb; items jsonb:='[]'; next_cursor text; n int:=0;
BEGIN
 IF NOT convay_private.studio_user_has_grant(p_tenant,actor,'doc_view') THEN RAISE EXCEPTION 'Document access unavailable' USING ERRCODE='42501'; END IF;
 IF length(COALESCE(p_query,''))>250 OR length(COALESCE(p_cursor,''))>330 THEN RAISE EXCEPTION 'Invalid library search' USING ERRCODE='22023'; END IF;
 FOR r IN SELECT d.record_id doc,v.record_id ver FROM public.convay_entity_records d
 JOIN public.convay_entity_records v ON v.entity_key='bms.docversions' AND v.tenant_id=d.tenant_id AND v.payload->>'document_id'=d.record_id
 WHERE d.entity_key='bms.documents' AND d.tenant_id=p_tenant AND d.payload->>'approval_status'='Approved' AND v.payload->>'approval_status'='Approved'
 AND (COALESCE(p_query,'')='' OR position(lower(p_query) in lower(COALESCE(d.payload->>'doc_name','')))>0)
 AND (p_cursor IS NULL OR (d.record_id||'/'||v.record_id) COLLATE "C">p_cursor COLLATE "C")
 ORDER BY (d.record_id||'/'||v.record_id) COLLATE "C" LOOP
  BEGIN o:=convay_private.studio_library_resolve(p_tenant,r.doc,r.ver); EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE '23514' OR SQLSTATE '22023' THEN CONTINUE; END;
  IF n>=50 THEN RETURN jsonb_build_object('items',items,'cursor',next_cursor); END IF;
  items:=items||jsonb_build_array(o-'storage_path'-'storage_version'); n:=n+1;next_cursor:=r.doc||'/'||r.ver;
 END LOOP;
 RETURN jsonb_build_object('items',items,'cursor',NULL);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_link_library_stored(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_item text,p_document text,p_document_version text,p_storage_version text,p_stored_bytes bytea,p_office_proof jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; o jsonb; seq int; link uuid; rev bigint;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 PERFORM convay_private.studio_require_item(tree,p_item);
 o:=convay_private.studio_library_resolve(p_tenant,p_document,p_document_version);
 IF p_storage_version IS DISTINCT FROM o->>'storage_version' THEN RAISE EXCEPTION 'Library object version changed' USING ERRCODE='40001'; END IF;
 PERFORM convay_private.studio_verify_file_bytes(p_stored_bytes,o->>'file_name',o->>'mime_type',(o->>'bytes')::bigint,o->>'sha256',p_office_proof);
 SELECT COALESCE(max(display_order),0)+1 INTO seq FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item;
 INSERT INTO convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,origin,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes)
 VALUES(p_tenant,p_root,p_version,p_item,'library',p_document,p_document_version,o->>'storage_path',o->>'storage_version',seq,o->>'sha256',o->>'file_name',o->>'mime_type',(o->>'bytes')::bigint) RETURNING link_id INTO link;
 rev:=convay_private.studio_invalidate_attachment_template(p_tenant,p_root,p_version);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version)||jsonb_build_object('link_id',link,'revision',rev::text);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_attachment_object(p_tenant uuid,p_root text,p_version int,p_item text,p_link uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; l convay_private.studio_attachment_link; u convay_private.studio_uploads; o jsonb;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 PERFORM convay_private.studio_require_item(tree,p_item);
 SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item AND link_id=p_link;
 IF NOT FOUND THEN RAISE EXCEPTION 'Attachment unavailable' USING ERRCODE='42501'; END IF;
 IF l.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND upload_id=l.upload_id AND state='verified' FOR SHARE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM storage.objects x JOIN storage.buckets b ON b.id=x.bucket_id WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.version=u.storage_version AND NOT b.public AND x.metadata->>'size'=l.bytes::text AND x.metadata->>'mimetype'=l.mime_type FOR SHARE OF x,b) THEN RAISE EXCEPTION 'Verified staged object unavailable' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('bucket','agenda-staging','storage_path',u.storage_path,'storage_version',u.storage_version,'sha256',l.sha256,'bytes',l.bytes,'mime_type',l.mime_type,'file_name',l.file_name);
 ELSE
  o:=convay_private.studio_library_resolve(p_tenant,l.document_id,l.document_version_id);
  IF (o->>'storage_path',o->>'storage_version',o->>'sha256',o->>'bytes',o->>'mime_type',o->>'file_name') IS DISTINCT FROM (l.library_storage_path,l.library_storage_version,l.sha256,l.bytes::text,l.mime_type,l.file_name) THEN RAISE EXCEPTION 'Pinned Library object changed' USING ERRCODE='23514'; END IF;
  RETURN o||jsonb_build_object('bucket','convay-documents');
 END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_library_resolve(uuid,text,text),convay_private.studio_list_library(uuid,text,text),convay_private.studio_link_library_stored(uuid,text,int,jsonb,text,text,text,text,bytea,jsonb),convay_private.studio_attachment_object(uuid,text,int,text,uuid) FROM PUBLIC,anon,authenticated;

-- Private C05 provider resolution before byte verification. The final mutation
-- independently re-locks and checks the root, version, item, object and hash.
-- A storage version from a browser is not an authorized object identity.
CREATE FUNCTION convay_private.studio_resolve_verification_object(
 p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_item text,
 p_upload uuid,p_document text,p_document_version text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; actor uuid:=convay_private.studio_require_maker(p_tenant); u convay_private.studio_uploads; o jsonb; v text;
BEGIN
 PERFORM convay_private.studio_parse_revision(p_expected);
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 PERFORM convay_private.studio_require_item(tree,p_item);
 IF p_upload IS NOT NULL AND p_document IS NULL AND p_document_version IS NULL THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version
   AND upload_id=p_upload AND reserved_item_id=p_item AND creator_id=actor AND state='reserved' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reserved upload unavailable' USING ERRCODE='42501'; END IF;
  SELECT x.version INTO v FROM storage.objects x JOIN storage.buckets b ON b.id=x.bucket_id AND NOT b.public
   WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND NULLIF(x.version,'') IS NOT NULL
   AND x.metadata->>'size'=u.bytes::text AND x.metadata->>'mimetype'=u.mime_type FOR SHARE OF x,b;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact stored object unavailable' USING ERRCODE='23514'; END IF;
  o:=jsonb_build_object('bucket','agenda-staging','storage_path',u.storage_path,'storage_version',v,'file_name',u.file_name,
    'bytes',u.bytes,'mime_type',u.mime_type,'sha256',u.sha256);
 ELSIF p_upload IS NULL AND p_document IS NOT NULL AND p_document_version IS NOT NULL THEN
  o:=convay_private.studio_library_resolve(p_tenant,p_document,p_document_version)||jsonb_build_object('bucket','convay-documents');
 ELSE RAISE EXCEPTION 'Exactly one upload or Library version required' USING ERRCODE='22023';
 END IF;
 RETURN o||jsonb_build_object('kind','verify','tenant_id',p_tenant,'actor_id',actor,'root_id',p_root,'version_no',p_version,
  'item_id',p_item,'upload_id',p_upload,'document_id',p_document,'document_version_id',p_document_version,
  'expires_at',clock_timestamp()+interval '5 minutes');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_verification_object(uuid,text,int,jsonb,text,uuid,text,text) FROM PUBLIC,anon,authenticated;
