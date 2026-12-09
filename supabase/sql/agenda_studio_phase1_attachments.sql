-- C05 private staging and exact pin transaction helpers. No public URL or service role grant.
-- Transport must fetch stored bytes from the approved private provider and call the
-- verification functions in a trusted service context; never forward caller-supplied bytes.
CREATE OR REPLACE FUNCTION convay_private.studio_validate_upload_metadata(p_name text,p_mime text,p_bytes bigint,p_sha text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE ext text:=lower(substring(p_name from '\.([a-zA-Z0-9]+)$')); ok boolean;
BEGIN
 IF p_name IS NULL OR length(p_name) NOT BETWEEN 1 AND 255 OR p_name ~ '[[:cntrl:]/\\]' OR p_name IN ('.','..') OR p_name<>btrim(p_name)
 OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 15728640 OR p_sha IS NULL OR p_sha !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid private attachment metadata' USING ERRCODE='22023'; END IF;
 ok:=CASE ext WHEN 'pdf' THEN p_mime='application/pdf'
 WHEN 'docx' THEN p_mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document'
 WHEN 'xlsx' THEN p_mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
 WHEN 'pptx' THEN p_mime='application/vnd.openxmlformats-officedocument.presentationml.presentation'
 WHEN 'txt' THEN p_mime='text/plain' WHEN 'csv' THEN p_mime IN ('text/csv','application/csv')
 WHEN 'png' THEN p_mime='image/png' WHEN 'jpg' THEN p_mime='image/jpeg' WHEN 'jpeg' THEN p_mime='image/jpeg' ELSE false END;
 IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Filename extension and MIME do not match approved attachment types' USING ERRCODE='22023'; END IF;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_verify_file_bytes(p_content bytea,p_name text,p_mime text,p_bytes bigint,p_sha text,p_office_proof jsonb DEFAULT NULL) RETURNS void
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE valid boolean; decoded text; ext text;
BEGIN
 PERFORM convay_private.studio_validate_upload_metadata(p_name,p_mime,p_bytes,p_sha);
 IF p_content IS NULL OR octet_length(p_content)<>p_bytes OR encode(sha256(p_content),'hex')<>p_sha THEN RAISE EXCEPTION 'Stored content checksum or size mismatch' USING ERRCODE='23514'; END IF;
 IF p_office_proof IS NOT NULL AND p_mime NOT IN ('application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation') THEN RAISE EXCEPTION 'Unexpected Office evidence' USING ERRCODE='22023'; END IF;
 CASE p_mime
 WHEN 'application/pdf' THEN valid:=substring(p_content from 1 for 5)=decode('255044462d','hex');
 WHEN 'image/png' THEN valid:=substring(p_content from 1 for 8)=decode('89504e470d0a1a0a','hex');
 WHEN 'image/jpeg' THEN valid:=substring(p_content from 1 for 3)=decode('ffd8ff','hex') AND substring(p_content from p_bytes::int-1 for 2)=decode('ffd9','hex');
 WHEN 'text/plain','text/csv','application/csv' THEN
  BEGIN decoded:=convert_from(p_content,'UTF8');valid:=decoded !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'; EXCEPTION WHEN character_not_in_repertoire OR untranslatable_character THEN valid:=false; END;
 ELSE
  -- Only the private trusted transfer entry can supply this evidence. It is
  -- not a wire argument, and no client role is allowed to execute this function.
  IF p_office_proof IS NULL THEN RAISE EXCEPTION 'OOXML server package verification unavailable' USING ERRCODE='23503'; END IF;
  ext:=lower(substring(p_name from '\.([a-zA-Z0-9]+)$'));
  IF jsonb_typeof(p_office_proof) IS DISTINCT FROM 'object' OR p_office_proof IS DISTINCT FROM
    jsonb_build_object('verifier','convay-ooxml-v1','format',ext,'bytes',p_bytes,'sha256',p_sha)
  THEN RAISE EXCEPTION 'OOXML server verification evidence mismatch' USING ERRCODE='23514'; END IF;
  valid:=substring(p_content from 1 for 4)=decode('504b0304','hex');
 END CASE;
 IF valid IS DISTINCT FROM true THEN RAISE EXCEPTION 'Stored file signature does not match MIME' USING ERRCODE='23514'; END IF;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_require_item(p_tree jsonb,p_item text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF p_item IS NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_tree) x WHERE x->>'id'=p_item) THEN RAISE EXCEPTION 'Attachment item outside current draft' USING ERRCODE='42501'; END IF;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_invalidate_attachment_template(p_tenant uuid,p_root text,p_version int) RETURNS bigint
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE root jsonb;
BEGIN
 SELECT payload INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 RETURN convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root||jsonb_build_object('agenda_studio',convay_private.studio_clear_template(root->'agenda_studio')));
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_reserve_attachment(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_item text,p_name text,p_mime text,p_bytes bigint,p_sha text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; actor uuid:=convay_private.studio_require_maker(p_tenant); id uuid:=pg_catalog.gen_random_uuid(); path text; rev bigint;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 PERFORM convay_private.studio_require_item(tree,p_item);
 PERFORM convay_private.studio_validate_upload_metadata(p_name,p_mime,p_bytes,p_sha);
 -- A reservation is not proof of transfer or permission to publish. Bucket/origin
 -- and <=5 minute provider authorization are a separate trusted transport gate.
 IF NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id='agenda-staging' AND NOT b.public AND b.file_size_limit BETWEEN p_bytes AND 15728640) THEN RAISE EXCEPTION 'Private staging bucket not certified' USING ERRCODE='23503'; END IF;
 path:=p_tenant::text||'/'||encode(convert_to(p_root,'UTF8'),'hex')||'/'||id::text||'/original';
 INSERT INTO convay_private.studio_uploads(tenant_id,root_id,version_no,upload_id,creator_id,reserved_item_id,storage_path,file_name,mime_type,bytes,sha256)
 VALUES(p_tenant,p_root,p_version,id,actor,p_item,path,p_name,p_mime,p_bytes,p_sha);
 rev:=convay_private.studio_invalidate_attachment_template(p_tenant,p_root,p_version);
 RETURN jsonb_build_object('upload_id',id,'storage_path',path,'revision',rev::text,'state','reserved');
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_complete_stored_attachment(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_item text,p_upload uuid,p_storage_version text,p_stored_bytes bytea,p_office_proof jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; u convay_private.studio_uploads; actor uuid:=convay_private.studio_require_maker(p_tenant); rev bigint;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 PERFORM convay_private.studio_require_item(tree,p_item);
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND upload_id=p_upload AND creator_id=actor AND reserved_item_id=p_item FOR UPDATE;
 IF NOT FOUND OR u.state<>'reserved' THEN RAISE EXCEPTION 'Reserved upload unavailable' USING ERRCODE='42501'; END IF;
 IF p_storage_version IS NULL OR p_storage_version='' OR NOT EXISTS(
 SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id WHERE o.bucket_id='agenda-staging' AND o.name=u.storage_path AND o.version=p_storage_version AND NOT b.public
 AND o.metadata->>'size'=u.bytes::text AND o.metadata->>'mimetype'=u.mime_type FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Exact stored object unavailable' USING ERRCODE='23514'; END IF;
 PERFORM convay_private.studio_verify_file_bytes(p_stored_bytes,u.file_name,u.mime_type,u.bytes,u.sha256,p_office_proof);
 UPDATE convay_private.studio_uploads SET state='verified',verified_at=statement_timestamp(),storage_version=p_storage_version WHERE tenant_id=p_tenant AND upload_id=p_upload;
 rev:=convay_private.studio_invalidate_attachment_template(p_tenant,p_root,p_version);
 RETURN jsonb_build_object('upload_id',p_upload,'revision',rev::text,'state','verified','sha256',u.sha256,'bytes',u.bytes,'file_name',u.file_name,'mime_type',u.mime_type);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_link_staged_attachment(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_item text,p_upload uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; u convay_private.studio_uploads; actor uuid:=convay_private.studio_require_maker(p_tenant); seq int; link uuid; rev bigint;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 PERFORM convay_private.studio_require_item(tree,p_item);
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND upload_id=p_upload AND creator_id=actor AND reserved_item_id=p_item AND state='verified' FOR SHARE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id WHERE o.bucket_id='agenda-staging' AND o.name=u.storage_path AND o.version=u.storage_version AND NOT b.public AND o.metadata->>'size'=u.bytes::text AND o.metadata->>'mimetype'=u.mime_type FOR SHARE OF o,b) THEN RAISE EXCEPTION 'Verified upload unavailable' USING ERRCODE='42501'; END IF;
 SELECT COALESCE(max(display_order),0)+1 INTO seq FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item;
 INSERT INTO convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,origin,upload_id,display_order,sha256,file_name,mime_type,bytes) VALUES(p_tenant,p_root,p_version,p_item,'staged',p_upload,seq,u.sha256,u.file_name,u.mime_type,u.bytes) RETURNING link_id INTO link;
 rev:=convay_private.studio_invalidate_attachment_template(p_tenant,p_root,p_version);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version)||jsonb_build_object('link_id',link,'revision',rev::text);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_unlink_attachment(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_item text,p_link uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; rev bigint;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 PERFORM convay_private.studio_require_item(tree,p_item);
 DELETE FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item AND link_id=p_link;
 IF NOT FOUND THEN RAISE EXCEPTION 'Attachment link unavailable in this draft revision' USING ERRCODE='42501'; END IF;
 rev:=convay_private.studio_invalidate_attachment_template(p_tenant,p_root,p_version);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version)||jsonb_build_object('unlinked_id',p_link,'revision',rev::text);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_validate_upload_metadata(text,text,bigint,text),convay_private.studio_verify_file_bytes(bytea,text,text,bigint,text,jsonb),convay_private.studio_require_item(jsonb,text),convay_private.studio_invalidate_attachment_template(uuid,text,int),convay_private.studio_reserve_attachment(uuid,text,int,jsonb,text,text,text,bigint,text),convay_private.studio_complete_stored_attachment(uuid,text,int,jsonb,text,uuid,text,bytea,jsonb),convay_private.studio_link_staged_attachment(uuid,text,int,jsonb,text,uuid),convay_private.studio_unlink_attachment(uuid,text,int,jsonb,text,uuid) FROM PUBLIC,anon,authenticated;
