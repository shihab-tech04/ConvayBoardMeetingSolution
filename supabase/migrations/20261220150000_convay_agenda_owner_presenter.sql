-- One person may own and present an agenda. Existing eligibility and approval checks remain in force.
CREATE OR REPLACE FUNCTION convay_private.studio_save_batch(p_tenant uuid, p_root text, p_version integer, p_expected jsonb, p_items jsonb, p_cover jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE tree jsonb; root jsonb; actor uuid:=convay_private.studio_require_maker(p_tenant); nodes jsonb:='{}'; patches jsonb:='{}'; row_data jsonb; q jsonb; id text; oldrev bigint; rev bigint; patch jsonb; meta jsonb; body_id text; conf text; body_name text; u text; k text; new_recipients jsonb;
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
 new_recipients:=convay_private.studio_validate_recipient_ids(p_tenant,body_id,conf,
 (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_to') x),
 (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_cc') x));
 meta:=meta||jsonb_build_object('recipients_to',new_recipients->'recipients_to','recipients_cc',new_recipients->'recipients_cc');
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


CREATE OR REPLACE FUNCTION convay_private.studio_setup_details(p_tenant uuid, p_root text, p_version integer, p_expected jsonb, p_title text, p_to jsonb, p_cc jsonb, p_fields jsonb, p_reference text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant);
 root jsonb; patch jsonb; meta jsonb; recipients jsonb; child jsonb;
 body_id text; body_name text; conf text; u text; k text; ref text;
BEGIN
 PERFORM convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 IF jsonb_typeof(p_fields) IS DISTINCT FROM 'object' OR EXISTS(
  SELECT 1 FROM jsonb_object_keys(p_fields) f WHERE f NOT IN
   ('governance_body_id','meeting_type','agenda_category','submitting_division','owner_user_id',
    'presenter_user_id','purpose','priority','confidentiality','voting_required','estimated_duration',
    'preferred_meeting_date','proposed_decision','financial_impact','background_summary')
 ) THEN RAISE EXCEPTION 'Invalid setup fields' USING ERRCODE='22023'; END IF;
 patch:=convay_private.studio_validate_field_patch(p_fields||jsonb_build_object('agenda_title',p_title),1,'Internal');
 SELECT payload INTO STRICT root FROM public.convay_entity_records
  WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 root:=root||patch; body_id:=NULLIF(root->>'governance_body_id',''); conf:=root->>'confidentiality';
 IF body_id IS NOT NULL THEN
  SELECT e.payload->>'body_name' INTO body_name FROM public.convay_entity_records e
   WHERE e.entity_key='bms.govbodies' AND e.tenant_id=p_tenant AND e.record_id=body_id AND e.payload->>'status'='Active';
  IF NOT FOUND OR NULLIF(body_name,'') IS NULL OR NOT convay_private.studio_recipient_eligible(p_tenant,actor,actor,body_id,conf,'cc') THEN
   RAISE EXCEPTION 'Body access not certified' USING ERRCODE='42501'; END IF;
 ELSE body_name:=''; END IF;
 root:=root||jsonb_build_object('committee',body_name);
 FOREACH k IN ARRAY ARRAY['owner_user_id','presenter_user_id'] LOOP
  u:=NULLIF(root->>k,'');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,conf,'cc') THEN
   RAISE EXCEPTION 'Owner or presenter not eligible' USING ERRCODE='42501'; END IF;
 END LOOP;
 recipients:=convay_private.studio_validate_recipient_ids(p_tenant,body_id,conf,p_to,p_cc);
 FOR child IN SELECT e.payload FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda'
  AND e.tenant_id=p_tenant AND e.payload->>'studio_root_id'=p_root AND e.record_id<>p_root LOOP
  IF convay_private.studio_confidentiality_rank(child->>'confidentiality') IS NULL OR
   convay_private.studio_confidentiality_rank(child->>'confidentiality')<convay_private.studio_confidentiality_rank(conf) THEN
   RAISE EXCEPTION 'Item confidentiality below root' USING ERRCODE='22023'; END IF;
  u:=NULLIF(child->>'presenter_user_id','');
  IF u IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,u::uuid,body_id,child->>'confidentiality','cc') THEN
   RAISE EXCEPTION 'Item presenter not eligible' USING ERRCODE='42501'; END IF;
 END LOOP;
 ref:=COALESCE(NULLIF(btrim(p_reference),''),p_root);
 IF length(ref)>180 OR ref ~ '[<>[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid agenda reference' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':agenda-reference',0));
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
  AND e.record_id<>p_root AND NULLIF(e.payload->>'parent_agenda_id','') IS NULL
  AND lower(e.payload->>'agenda_reference')=lower(ref)) THEN
  RAISE EXCEPTION 'Agenda reference already exists' USING ERRCODE='23505'; END IF;
 meta:=convay_private.studio_clear_template(root->'agenda_studio'||jsonb_build_object(
  'recipients_to',recipients->'recipients_to','recipients_cc',recipients->'recipients_cc'));
 root:=root||jsonb_build_object('agenda_reference',ref,'agenda_studio',meta);
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version);
END $function$;


CREATE OR REPLACE FUNCTION convay_private.studio_validate_progression(p_tenant uuid, p_data jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE root jsonb:=p_data->'root'; meta jsonb:=root->'agenda_studio'; actor uuid:=convay_private.studio_require_maker(p_tenant); body_id text; conf text; row_data jsonb; k text; user_id text; html text; visible text;
BEGIN
 body_id:=NULLIF(root->>'governance_body_id','');conf:=root->>'confidentiality';
 FOREACH k IN ARRAY ARRAY['agenda_title','governance_body_id','committee','meeting_type','agenda_category','submitting_division','owner_user_id','presenter_user_id','purpose','priority','confidentiality'] LOOP
  IF NULLIF(convay_private.studio_js_trim(root->>k),'') IS NULL THEN RAISE EXCEPTION 'Required root field missing: %',k USING ERRCODE='22023'; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=p_tenant AND e.record_id=body_id AND e.payload->>'status'='Active' AND e.payload->>'body_name'=root->>'committee')
 OR NOT convay_private.studio_recipient_eligible(p_tenant,actor,actor,body_id,conf,'cc') THEN RAISE EXCEPTION 'Governance scope not certified' USING ERRCODE='42501'; END IF;
 FOREACH k IN ARRAY ARRAY['owner_user_id','presenter_user_id'] LOOP
  IF NOT convay_private.studio_recipient_eligible(p_tenant,actor,(root->>k)::uuid,body_id,conf,'cc') THEN RAISE EXCEPTION 'Owner or presenter unavailable' USING ERRCODE='42501'; END IF;
 END LOOP;
 PERFORM convay_private.studio_validate_recipient_ids(p_tenant,body_id,conf,
 (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_to') x),
 (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_cc') x));
 IF jsonb_array_length(p_data->'items')=0 THEN RAISE EXCEPTION 'At least one active agenda item required' USING ERRCODE='22023'; END IF;
 FOR row_data IN SELECT root UNION ALL SELECT value FROM jsonb_array_elements(p_data->'items') LOOP
  IF NULLIF(convay_private.studio_js_trim(row_data->>'agenda_title'),'') IS NULL OR NULLIF(convay_private.studio_js_trim(row_data->>'purpose'),'') IS NULL
  OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality') IS NULL OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality')<convay_private.studio_confidentiality_rank(conf) THEN RAISE EXCEPTION 'Item fields or confidentiality invalid' USING ERRCODE='22023'; END IF;
  IF row_data->>'voting_required'='Yes' OR row_data->>'purpose' IN ('For Decision','For Approval') THEN
   IF NULLIF(convay_private.studio_js_trim(row_data->>'proposed_decision'),'') IS NULL THEN RAISE EXCEPTION 'Proposed decision required' USING ERRCODE='22023'; END IF;
  END IF;
  IF row_data->>'id'<>root->>'id' THEN
   IF COALESCE(row_data->>'estimated_duration','') !~ '^[1-9][0-9]{0,2} min$' OR split_part(row_data->>'estimated_duration',' ',1)::int>480 THEN RAISE EXCEPTION 'Item duration required' USING ERRCODE='22023'; END IF;
   html:=convay_private.studio_sanitize_rich_text(COALESCE(row_data->>'description',''));
   visible:=regexp_replace(regexp_replace(html,'<[^>]*>','','g'),'&(nbsp|#0*160|#x0*[aA]0|#0*32|#x0*20);',' ','gi');
   IF convay_private.studio_js_trim(visible)='' THEN RAISE EXCEPTION 'Item description required' USING ERRCODE='22023'; END IF;
   user_id:=NULLIF(row_data->>'presenter_user_id','');
   IF user_id IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,user_id::uuid,body_id,row_data->>'confidentiality','cc') THEN RAISE EXCEPTION 'Item presenter unavailable' USING ERRCODE='42501'; END IF;
  END IF;
 END LOOP;
END $function$;

