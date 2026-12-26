-- C06: mirror the existing browser canonical content contract; private only.
-- Call with server-read root, items, recipients and exact verified attachment pins.
CREATE OR REPLACE FUNCTION convay_private.studio_js_trim(p text) RETURNS text
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT btrim(COALESCE(p,''), U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_utf16_key(p text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER SET search_path='' AS $$
DECLARE i int; c int; k bytea:=''::bytea;
BEGIN
 FOR i IN 1..length(p) LOOP
  c:=ascii(substr(p,i,1));
  IF c<65536 THEN k:=k||decode(lpad(to_hex(c),4,'0'),'hex');
  ELSE c:=c-65536;k:=k||decode(lpad(to_hex(55296+(c>>10)),4,'0')||lpad(to_hex(56320+(c&1023)),4,'0'),'hex'); END IF;
 END LOOP;
 RETURN k;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_canonical_json(p jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER SET search_path='' AS $$
DECLARE o text;
BEGIN
 CASE jsonb_typeof(p)
 WHEN 'object' THEN
  SELECT '{'||COALESCE(string_agg(to_jsonb(key)::text||':'||convay_private.studio_canonical_json(value),',' ORDER BY convay_private.studio_utf16_key(key)),'')||'}' INTO o FROM jsonb_each(p);
 WHEN 'array' THEN
  SELECT '['||COALESCE(string_agg(convay_private.studio_canonical_json(value),',' ORDER BY ord),'')||']' INTO o FROM jsonb_array_elements(p) WITH ORDINALITY AS a(value,ord);
 WHEN 'number' THEN
  IF p::text !~ '^-?(0|[1-9][0-9]*)$' OR abs((p::text)::numeric)>9007199254740991 THEN RAISE EXCEPTION 'Noncanonical numeric value' USING ERRCODE='22023'; END IF;
  o:=p::text;
 ELSE o:=p::text;
 END CASE;
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_hash_row(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; o jsonb:='{}'; v jsonb;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR jsonb_typeof(p->'id') IS DISTINCT FROM 'string' OR p->>'id'='' THEN RAISE EXCEPTION 'Invalid canonical row' USING ERRCODE='22023'; END IF;
 FOREACH k IN ARRAY ARRAY['agenda_category','agenda_reference','agenda_title','background_summary','committee','confidentiality','description','estimated_duration','financial_impact','governance_body_id','meeting_type','preferred_meeting_date','presenter_user_id','priority','proposed_decision','purpose','submitting_division','voting_required'] LOOP
  v:=p->k;
  IF v IS NOT NULL AND v<>'null'::jsonb AND jsonb_typeof(v)<>'string' THEN RAISE EXCEPTION 'Non-string canonical field %',k USING ERRCODE='22023'; END IF;
  o:=o||jsonb_build_object(k,convay_private.studio_js_trim(p->>k));
 END LOOP;
 FOREACH k IN ARRAY ARRAY['id','owner_user_id','parent_agenda_id'] LOOP
  v:=p->k;
  IF v IS NOT NULL AND v<>'null'::jsonb AND jsonb_typeof(v)<>'string' THEN RAISE EXCEPTION 'Invalid canonical identifier' USING ERRCODE='22023'; END IF;
  o:=o||jsonb_build_object(k,COALESCE(p->>k,''));
 END LOOP;
 FOREACH k IN ARRAY ARRAY['agenda_level','display_order'] LOOP
  v:=p->k;
  IF v IS NULL OR v='null'::jsonb THEN v:=to_jsonb(CASE WHEN k='agenda_level' THEN 1 ELSE 0 END); END IF;
  IF jsonb_typeof(v)<>'number' OR v::text !~ '^[0-9]{1,9}$' THEN RAISE EXCEPTION 'Invalid canonical ordinal' USING ERRCODE='22023'; END IF;
  o:=o||jsonb_build_object(k,v);
 END LOOP;
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_content_hash(p_root jsonb,p_items jsonb,p_meta jsonb,p_library jsonb,p_staged jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE active jsonb; ids text[]; lib jsonb; staged jsonb; rt jsonb; cc jsonb; o jsonb;
BEGIN
 IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_typeof(p_library) IS DISTINCT FROM 'array' OR jsonb_typeof(p_staged) IS DISTINCT FROM 'array'
 OR jsonb_typeof(p_meta->'recipients_to') IS DISTINCT FROM 'array' OR jsonb_typeof(p_meta->'recipients_cc') IS DISTINCT FROM 'array'
 OR jsonb_typeof(p_meta->'business_version') IS DISTINCT FROM 'number' OR p_meta->>'business_version' !~ '^[1-9][0-9]{0,8}$'
 OR COALESCE(p_meta->>'template_key','') NOT IN ('classic_board','modern_corporate','formal_governance','compact_agenda')
 OR p_meta->'template_revision' IS DISTINCT FROM '1'::jsonb THEN RAISE EXCEPTION 'Invalid template hash input' USING ERRCODE='22023'; END IF;
 SELECT COALESCE(jsonb_agg(convay_private.studio_hash_row(v) ORDER BY COALESCE((v->>'agenda_level')::int,2),convay_private.studio_utf16_key(COALESCE(v->>'parent_agenda_id','')),COALESCE((v->>'display_order')::int,0),convay_private.studio_utf16_key(v->>'id')),'[]'),
 array_append(COALESCE(array_agg(v->>'id'),ARRAY[]::text[]),p_root->>'id') INTO active,ids
 FROM jsonb_array_elements(p_items) a(v) WHERE v->>'id'<>p_root->>'id' AND v->>'approval_status' IS DISTINCT FROM 'Archived';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('origin','library','agenda_id',v->>'agenda_id','document_id',v->>'document_id','document_version_id',COALESCE(v->>'document_version_id',''),'display_order',COALESCE(v->'display_order','0'::jsonb)) ORDER BY convay_private.studio_utf16_key(v->>'agenda_id'),convay_private.studio_utf16_key(COALESCE(v->>'display_order','0')),convay_private.studio_utf16_key(v->>'document_id'),convay_private.studio_utf16_key(COALESCE(v->>'document_version_id',''))),'[]') INTO lib
 FROM jsonb_array_elements(p_library) a(v) WHERE v->>'agenda_id'=ANY(ids);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('origin','staged','agenda_id',v->>'agenda_id','upload_id',v->>'upload_id','file_name',v->>'file_name','mime_type',v->>'mime_type','bytes',v->'bytes','sha256',v->>'sha256','display_order',COALESCE(v->'display_order','0'::jsonb)) ORDER BY convay_private.studio_utf16_key(v->>'agenda_id'),convay_private.studio_utf16_key(COALESCE(v->>'display_order','0')),convay_private.studio_utf16_key(v->>'upload_id'),convay_private.studio_utf16_key(v->>'sha256')),'[]') INTO staged
 FROM jsonb_array_elements(p_staged) a(v) WHERE v->>'agenda_id'=ANY(ids);
 SELECT COALESCE(jsonb_agg(v->>'user_id' ORDER BY convay_private.studio_utf16_key(v->>'user_id')),'[]') INTO rt FROM jsonb_array_elements(p_meta->'recipients_to') a(v);
 SELECT COALESCE(jsonb_agg(v->>'user_id' ORDER BY convay_private.studio_utf16_key(v->>'user_id')),'[]') INTO cc FROM jsonb_array_elements(p_meta->'recipients_cc') a(v);
 o:=jsonb_build_object('schema_version','convay.agenda.v2','business_version',p_meta->'business_version','template_key',p_meta->'template_key','template_revision',p_meta->'template_revision','subject',convay_private.studio_js_trim(p_meta->>'subject'),'message',convay_private.studio_js_trim(p_meta->>'message'),'root',convay_private.studio_hash_row(p_root),'items',active,'recipients_to',rt,'recipients_cc',cc,'attachments_library',lib,'attachments_staged',staged);
 RETURN encode(sha256(convert_to(convay_private.studio_canonical_json(o),'UTF8')),'hex');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_js_trim(text),convay_private.studio_utf16_key(text),convay_private.studio_canonical_json(jsonb),convay_private.studio_hash_row(jsonb),convay_private.studio_content_hash(jsonb,jsonb,jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
