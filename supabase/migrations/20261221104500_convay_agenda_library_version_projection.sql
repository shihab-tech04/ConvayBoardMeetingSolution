-- Include the document current-version identity required by the agenda builder.
-- The catalog continues to contain only authorized, verified approved versions.
CREATE OR REPLACE FUNCTION convay_private.studio_project_library_catalog(p_tenant uuid,p_query text,p_cursor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE page jsonb; items jsonb:='[]'; cursor_id text:=p_cursor; docs jsonb; vers jsonb; iterations int:=0; next_cursor text;
BEGIN
 LOOP
  page:=convay_private.studio_list_library(p_tenant,p_query,cursor_id);
  items:=items||(page->'items');next_cursor:=page->>'cursor';iterations:=iterations+1;
  -- Current React asks for a complete catalog using args={}. Explicit search
  -- and cursor callers get the original page contract. Never truncate silently.
  EXIT WHEN p_cursor IS NOT NULL OR p_query IS NOT NULL OR next_cursor IS NULL;
  IF iterations>=20 THEN RAISE EXCEPTION 'Library exceeds complete-catalog limit; use scoped pagination' USING ERRCODE='22023';END IF;
  IF next_cursor IS NOT DISTINCT FROM cursor_id THEN RAISE EXCEPTION 'Library cursor did not advance' USING ERRCODE='23514';END IF;
  cursor_id:=next_cursor;
 END LOOP;
 SELECT COALESCE(jsonb_agg(z.doc ORDER BY z.doc->>'id'),'[]') INTO docs FROM (
  SELECT DISTINCT jsonb_build_object('id',d.record_id,'doc_id',d.record_id,'doc_name',d.payload->>'doc_name',
   'file_name',d.payload->>'file_name','content_type','file','approval_status','Approved',
   'version',d.payload->>'version','current_version_id',d.payload->>'current_version_id',
   'confidentiality',d.payload->>'confidentiality','workflow_status',d.payload->>'workflow_status','tenant_id',p_tenant) doc
  FROM jsonb_array_elements(items) i JOIN public.convay_entity_records d ON d.entity_key='bms.documents' AND d.tenant_id=p_tenant AND d.record_id=i->>'document_id'
 ) z;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',v.record_id,'version_id',v.record_id,'document_id',v.payload->>'document_id',
  'version_number',v.payload->'version_number','approval_status','Approved','checksum',i->>'sha256','file_name',i->>'file_name',
  'mime_type',i->>'mime_type','size',i->'bytes','has_content',true,'content_missing',false,'tenant_id',p_tenant)
 ORDER BY v.record_id),'[]') INTO vers FROM jsonb_array_elements(items) i
 JOIN public.convay_entity_records v ON v.entity_key='bms.docversions' AND v.tenant_id=p_tenant AND v.record_id=i->>'document_version_id';
 RETURN jsonb_build_object('items',items,'documents',docs,'versions',vers,'cursor',next_cursor);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_library_catalog(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
