-- Preserve recipient snapshots during draft-only edits. Explicit recipient changes,
-- template confirmation and submission recheck current eligibility.
CREATE OR REPLACE FUNCTION convay_private.studio_save_batch(p_tenant uuid, p_root text, p_version integer, p_expected jsonb, p_items jsonb, p_cover jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE tree jsonb; root jsonb; actor uuid:=convay_private.studio_require_maker(p_tenant); nodes jsonb:='{}'; patches jsonb:='{}'; row_data jsonb; q jsonb; id text; oldrev bigint; rev bigint; patch jsonb; meta jsonb; body_id text; conf text; body_name text; u text; k text;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Expected item patches' USING ERRCODE='22023'; END IF;
 FOR q IN SELECT value FROM jsonb_array_elements(p_items) LOOP
  IF jsonb_typeof(q) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(q) x WHERE x NOT IN('item_id','expected_revision','field_patch')) OR jsonb_typeof(q->'item_id') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid item patch envelope' USING ERRCODE='22023'; END IF;
  id:=q->>'item_id';
  IF patches ? id THEN RAISE EXCEPTION 'Duplicate item patch' USING ERRCODE='22023'; END IF;
  SELECT x INTO row_data FROM jsonb_array_elements(tree) x WHERE x->>'id'=id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown scoped item' USING ERRCODE='42501'; END IF;
  IF convay_private.studio_parse_revision(q->'expected_revision')<>(row_data->>'revision')::bigint THEN RAISE EXCEPTION 'Item revision conflict' USING ERRCODE='40001'; END IF;
  patches:=patches||jsonb_build_object(id,q->'field_patch');
 END LOOP;
 SELECT payload INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 IF patches ? p_root THEN
  patch:=convay_private.studio_validate_field_patch(patches->p_root,1,root->>'confidentiality');
  IF patch ? 'description' THEN patch:=jsonb_set(patch,'{description}',to_jsonb(convay_private.studio_sanitize_rich_text(patch->>'description'))); END IF;
  root:=root||patch;
 END IF;
 body_id:=NULLIF(root->>'governance_body_id','');conf:=root->>'confidentiality';
 IF convay_private.studio_confidentiality_rank(conf) IS NULL THEN RAISE EXCEPTION 'Invalid root confidentiality' USING ERRCODE='23514'; END IF;
 IF body_id IS NOT NULL THEN
  SELECT e.payload->>'body_name' INTO body_name FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=p_tenant AND e.record_id=body_id AND e.payload->>'status'='Active';
  IF NOT FOUND OR NULLIF(body_name,'') IS NULL OR NOT convay_private.studio_recipient_eligible(p_tenant,actor,actor,body_id,conf,'cc') THEN RAISE EXCEPTION 'Body access not certified' USING ERRCODE='42501'; END IF;
  root:=root||jsonb_build_object('committee',body_name);
 ELSE root:=root||jsonb_build_object('committee',''); END IF;
 FOREACH k IN ARRAY ARRAY['owner_user_id','presenter_user_id'] LOOP
  u:=NULLIF(root->>k,'');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,conf,'cc') THEN RAISE EXCEPTION 'Owner or presenter not eligible' USING ERRCODE='42501'; END IF;
 END LOOP;
 meta:=root->'agenda_studio';
 IF p_cover IS NOT NULL AND p_cover<>'null'::jsonb THEN meta:=meta||convay_private.studio_validate_cover(p_cover); END IF;
 root:=root||jsonb_build_object('agenda_studio',convay_private.studio_clear_template(meta));
 FOR q IN SELECT value FROM jsonb_array_elements(tree) WHERE value->>'id'<>p_root LOOP
  id:=q->>'id'; SELECT payload INTO row_data FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=id;
  IF patches ? id THEN
   patch:=convay_private.studio_validate_field_patch(patches->id,(q->>'level')::int,conf);
   IF patch ? 'description' THEN patch:=jsonb_set(patch,'{description}',to_jsonb(convay_private.studio_sanitize_rich_text(patch->>'description'))); END IF;
   row_data:=row_data||patch;
  END IF;
  IF convay_private.studio_confidentiality_rank(row_data->>'confidentiality') IS NULL OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality')<convay_private.studio_confidentiality_rank(conf) THEN RAISE EXCEPTION 'Item confidentiality below root' USING ERRCODE='22023'; END IF;
  u:=NULLIF(row_data->>'presenter_user_id','');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,row_data->>'confidentiality','cc') THEN RAISE EXCEPTION 'Item presenter not eligible' USING ERRCODE='42501'; END IF;
  IF patches ? id THEN nodes:=nodes||jsonb_build_object(id,row_data); END IF;
 END LOOP;
 -- All proposed values have passed the whitelist and scope checks before any write.
 FOR id,row_data IN SELECT key,value FROM jsonb_each(nodes) ORDER BY key COLLATE "C" LOOP
  SELECT (x->>'revision')::bigint INTO oldrev FROM jsonb_array_elements(tree) x WHERE x->>'id'=id;
  rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'UPDATE',row_data,oldrev);
  IF rev IS DISTINCT FROM oldrev+1 THEN RAISE EXCEPTION 'Item revision conflict' USING ERRCODE='40001'; END IF;
 END LOOP;
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version);
END $function$;

REVOKE ALL ON FUNCTION convay_private.studio_save_batch(uuid,text,integer,jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
