-- Frozen V2.0 A04/A09/A11, C03. Internal plan on an already-authorized locked draft tree.
-- Not a public endpoint or hosted migration. No application grants. All row identity
-- and revision inputs come from authoritative registry rows, not a browser tree.
CREATE OR REPLACE FUNCTION convay_private.studio_plan_hierarchy(
 p_root text, p_nodes jsonb, p_args jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 v_before jsonb; v_work jsonb; v_final jsonb; v_map jsonb := '{}'::jsonb;
 v_action text; v_source text; v_parent text; v_old_parent text; v_new text;
 v_title text; v_order int; v_count int; v_id text; v_node jsonb;
 v_needed text[] := ARRAY[]::text[]; v_sub text[] := ARRAY[]::text[];
 v_changed jsonb; v_deleted jsonb; v_created jsonb;
 v_revisions jsonb; r record;
BEGIN
 IF jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR NOT convay_private.studio_tree_valid(p_root,p_nodes) THEN
   RAISE EXCEPTION 'Invalid draft hierarchy' USING ERRCODE='23514';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_nodes) x
   WHERE jsonb_typeof(x->'revision') IS DISTINCT FROM 'string'
      OR CASE WHEN x->>'revision' ~ '^[1-9][0-9]{0,18}$'
         THEN (x->>'revision')::numeric > 9223372036854775807::numeric ELSE true END
      OR jsonb_typeof(x->'title') IS DISTINCT FROM 'string'
      OR (x ? 'archived' AND x->'archived' IS DISTINCT FROM 'false'::jsonb)
 ) THEN RAISE EXCEPTION 'Invalid authoritative tree row' USING ERRCODE='23514'; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_args) k WHERE k NOT IN
   ('action','source_id','target_parent_id','target_order','title','revisions')) THEN
   RAISE EXCEPTION 'Invalid hierarchy input fields' USING ERRCODE='22023';
 END IF;
 v_action:=p_args->>'action'; v_source:=NULLIF(p_args->>'source_id','');
 v_parent:=NULLIF(p_args->>'target_parent_id',''); v_title:=btrim(p_args->>'title');
 v_revisions:=p_args->'revisions';
 IF v_action IS NULL OR v_action NOT IN ('add','rename','duplicate','move','reparent','promote','remove') OR
    jsonb_typeof(v_revisions) IS DISTINCT FROM 'object' THEN
   RAISE EXCEPTION 'Invalid hierarchy action or revisions' USING ERRCODE='22023';
 END IF;
 IF p_args ? 'title' AND (jsonb_typeof(p_args->'title') IS DISTINCT FROM 'string' OR length(v_title) NOT BETWEEN 1 AND 250 OR v_title ~ '[<>]') THEN
   RAISE EXCEPTION 'Title must be plain text, 1 to 250 characters' USING ERRCODE='22023';
 END IF;
 IF p_args ? 'target_order' AND p_args->'target_order'<>'null'::jsonb THEN
  IF jsonb_typeof(p_args->'target_order') IS DISTINCT FROM 'number' OR p_args->>'target_order' !~ '^[1-9][0-9]{0,8}$' THEN
   RAISE EXCEPTION 'Invalid target order' USING ERRCODE='22023';
  END IF;
  v_order:=(p_args->>'target_order')::int;
 END IF;
 SELECT jsonb_object_agg(x->>'id',x) INTO v_before FROM jsonb_array_elements(p_nodes) x;
 v_work:=v_before;
 IF v_action<>'add' THEN
  IF v_source IS NULL OR NOT v_before ? v_source THEN RAISE EXCEPTION 'Source item not in draft' USING ERRCODE='22023'; END IF;
  IF v_action<>'rename' AND v_source=p_root THEN RAISE EXCEPTION 'Root hierarchy cannot be changed' USING ERRCODE='23514'; END IF;
  v_old_parent:=v_before->v_source->>'parent';
  v_needed:=array_append(v_needed,v_source);
  IF v_old_parent IS NOT NULL THEN v_needed:=array_append(v_needed,v_old_parent); END IF;
  WITH RECURSIVE subtree(id) AS (
    SELECT v_source UNION ALL
    SELECT k FROM subtree s JOIN LATERAL jsonb_each(v_before) j(k,value) ON j.value->>'parent'=s.id
  ) SELECT array_agg(id ORDER BY id COLLATE "C") INTO v_sub FROM subtree;
 END IF;
 IF v_action='rename' THEN
   IF v_title IS NULL OR v_parent IS NOT NULL OR v_order IS NOT NULL THEN RAISE EXCEPTION 'Rename requires title only' USING ERRCODE='22023'; END IF;
   v_work:=jsonb_set(v_work,ARRAY[v_source,'title'],to_jsonb(v_title),true);
 ELSIF v_action='remove' THEN
   IF v_parent IS NOT NULL OR v_order IS NOT NULL OR v_title IS NOT NULL THEN RAISE EXCEPTION 'Invalid remove arguments' USING ERRCODE='22023'; END IF;
   v_needed:=v_needed||v_sub;
   v_work:=v_work-v_sub;
 ELSE
   IF v_action='add' THEN
     IF v_source IS NOT NULL OR v_title IS NULL THEN RAISE EXCEPTION 'Add requires new title and parent' USING ERRCODE='22023'; END IF;
     v_parent:=COALESCE(v_parent,p_root);
     v_new:=pg_catalog.gen_random_uuid()::text;
     v_work:=v_work||jsonb_build_object(v_new,jsonb_build_object('id',v_new,'parent',v_parent,'order',0,'title',v_title,'revision','1'));
   ELSIF v_action='duplicate' THEN
     v_parent:=COALESCE(v_parent,v_old_parent);
     v_needed:=v_needed||v_sub;
     FOREACH v_id IN ARRAY v_sub LOOP
       v_map:=v_map||jsonb_build_object(v_id,pg_catalog.gen_random_uuid()::text);
     END LOOP;
     v_new:=v_map->>v_source;
     FOREACH v_id IN ARRAY v_sub LOOP
       v_node:=v_before->v_id;
       v_node:=v_node||jsonb_build_object('id',v_map->>v_id,'revision','1',
         'parent',CASE WHEN v_id=v_source THEN v_parent ELSE v_map->>(v_node->>'parent') END);
       IF v_id=v_source THEN
         v_node:=v_node||jsonb_build_object('order',0,'title',COALESCE(v_title,v_node->>'title'));
       END IF;
       v_work:=v_work||jsonb_build_object(v_map->>v_id,v_node);
     END LOOP;
     IF v_order IS NULL AND v_parent=v_old_parent THEN v_order:=(v_before->v_source->>'order')::int+1; END IF;
   ELSE
     IF v_title IS NOT NULL THEN RAISE EXCEPTION 'Move does not rename' USING ERRCODE='22023'; END IF;
     v_new:=v_source;
     IF v_action='move' THEN
       IF v_parent IS NOT NULL AND v_parent IS DISTINCT FROM v_old_parent THEN RAISE EXCEPTION 'Move must remain in same parent' USING ERRCODE='22023'; END IF;
       v_parent:=v_old_parent;
     ELSIF v_action='promote' THEN
       IF v_old_parent=p_root OR (v_parent IS NOT NULL AND v_parent IS DISTINCT FROM v_before->v_old_parent->>'parent') THEN
         RAISE EXCEPTION 'Only a nested item may be promoted to its grandparent' USING ERRCODE='23514';
       END IF;
       v_parent:=v_before->v_old_parent->>'parent';
     END IF;
     IF v_parent=ANY(v_sub) THEN RAISE EXCEPTION 'Hierarchy cycle' USING ERRCODE='23514'; END IF;
     v_needed:=v_needed||v_sub;
     v_work:=jsonb_set(v_work,ARRAY[v_new,'parent'],to_jsonb(v_parent),true);
   END IF;
   IF v_parent IS NULL OR NOT v_before ? v_parent THEN RAISE EXCEPTION 'Parent not in active draft' USING ERRCODE='23514'; END IF;
   v_needed:=array_append(v_needed,v_parent);
   SELECT count(*)::int INTO v_count FROM jsonb_each(v_work) j(k,value) WHERE value->>'parent'=v_parent AND k<>v_new;
   v_order:=COALESCE(v_order,v_count+1);
   IF v_order NOT BETWEEN 1 AND v_count+1 THEN RAISE EXCEPTION 'Target order out of range' USING ERRCODE='22023'; END IF;
   -- Renumber the destination siblings without a partial write or duplicate positions.
   FOR r IN SELECT k,row_number() OVER (ORDER BY (value->>'order')::int,k COLLATE "C")::int rn
      FROM jsonb_each(v_work) j(k,value) WHERE value->>'parent'=v_parent AND k<>v_new LOOP
     v_work:=jsonb_set(v_work,ARRAY[r.k,'order'],to_jsonb(r.rn+CASE WHEN r.rn>=v_order THEN 1 ELSE 0 END),true);
   END LOOP;
   v_work:=jsonb_set(v_work,ARRAY[v_new,'order'],to_jsonb(v_order),true);
 END IF;
 -- Close gaps in the source siblings when removing or crossing parents.
 IF v_old_parent IS NOT NULL AND (v_action='remove' OR (v_action IN ('reparent','promote') AND v_old_parent IS DISTINCT FROM v_parent)) THEN
   FOR r IN SELECT k,row_number() OVER(ORDER BY (value->>'order')::int,k COLLATE "C")::int rn
      FROM jsonb_each(v_work) j(k,value) WHERE value->>'parent'=v_old_parent LOOP
     v_work:=jsonb_set(v_work,ARRAY[r.k,'order'],to_jsonb(r.rn),true);
   END LOOP;
 END IF;
 SELECT jsonb_agg(value ORDER BY k COLLATE "C") INTO v_final FROM jsonb_each(v_work) j(k,value);
 IF NOT convay_private.studio_tree_valid(p_root,v_final) THEN
   RAISE EXCEPTION 'Proposed tree violates hierarchy, depth or order' USING ERRCODE='23514';
 END IF;
 -- Full proposed depth map, not merely the moved node's depth.
 FOR r IN WITH RECURSIVE walk(id,depth) AS (
    SELECT p_root,1 UNION ALL SELECT k,w.depth+1 FROM walk w JOIN LATERAL jsonb_each(v_work) j(k,value) ON value->>'parent'=w.id
   ) SELECT * FROM walk LOOP
    v_work:=jsonb_set(v_work,ARRAY[r.id,'level'],to_jsonb(r.depth),true);
 END LOOP;
 SELECT COALESCE(jsonb_agg(k ORDER BY k COLLATE "C"),'[]'::jsonb) INTO v_changed
 FROM jsonb_each(v_before) j(k,value)
 WHERE v_work ? k AND (value->'parent',value->'order',value->'title',value->'level')
 IS DISTINCT FROM (v_work->k->'parent',v_work->k->'order',v_work->k->'title',v_work->k->'level');
 SELECT COALESCE(jsonb_agg(k ORDER BY k COLLATE "C"),'[]'::jsonb) INTO v_deleted FROM jsonb_object_keys(v_before) k WHERE NOT v_work ? k;
 SELECT COALESCE(jsonb_agg(k ORDER BY k COLLATE "C"),'[]'::jsonb) INTO v_created FROM jsonb_object_keys(v_work) k WHERE NOT v_before ? k;
 SELECT v_needed||COALESCE(array_agg(value),'{}'::text[]) INTO v_needed FROM jsonb_array_elements_text(v_changed||v_deleted);
 -- Every affected existing row must have the exact locked decimal-string revision.
 IF EXISTS(SELECT 1 FROM unnest(v_needed) k WHERE k IS NOT NULL AND (v_revisions->k IS DISTINCT FROM v_before->k->'revision')) OR
    EXISTS(SELECT 1 FROM jsonb_each(v_revisions) j(k,value) WHERE NOT v_before ? k OR value IS DISTINCT FROM v_before->k->'revision') THEN
    RAISE EXCEPTION 'Draft hierarchy revision conflict' USING ERRCODE='40001';
 END IF;
 SELECT jsonb_agg(value ORDER BY k COLLATE "C") INTO v_final FROM jsonb_each(v_work) j(k,value);
 RETURN jsonb_build_object('tree',v_final,'changed_ids',v_changed,'deleted_ids',v_deleted,'created_ids',v_created,'copy_map',v_map);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_plan_hierarchy(text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
