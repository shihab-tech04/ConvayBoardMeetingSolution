SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='15s';
DO $pre$ BEGIN IF encode(sha256(convert_to($convay_package_check$CREATE OR REPLACE FUNCTION convay_private.studio_tree_valid(p_root text,p_nodes jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 WITH RECURSIVE nodes AS (
   SELECT e->>'id' id, e->>'parent' parent, e->'order' ord,
     CASE WHEN jsonb_typeof(e->'order')='number' AND e->>'order' ~ '^[0-9]{1,9}$'
          THEN (e->>'order')::int END AS pos,
     jsonb_typeof(e)='object' AND jsonb_typeof(e->'id')='string' AND length(e->>'id') BETWEEN 1 AND 180
       AND (e ? 'parent') AND jsonb_typeof(e->'parent') IN ('string','null') AS shape
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_nodes)='array' THEN p_nodes ELSE '[]'::jsonb END) e
 ), walk AS (
   SELECT id,1 depth,ARRAY[id] path FROM nodes WHERE id=p_root AND parent IS NULL
   UNION ALL
   SELECT n.id,w.depth+1,w.path||n.id FROM walk w JOIN nodes n ON n.parent=w.id
     WHERE w.depth<3 AND NOT n.id=ANY(w.path)
 ), siblings AS (
   SELECT parent,count(*) n,count(DISTINCT pos) distinct_n,min(pos) lo,max(pos) hi
   FROM nodes WHERE parent IS NOT NULL GROUP BY parent
 )
 SELECT COALESCE(jsonb_typeof(p_nodes)='array' AND length(p_root) BETWEEN 1 AND 180
 AND (SELECT count(*) FROM nodes)>0
 AND (SELECT count(*) FROM nodes WHERE id=p_root AND parent IS NULL)=1
 AND NOT EXISTS(SELECT 1 FROM nodes WHERE shape IS NOT TRUE OR (id<>p_root AND (parent IS NULL OR pos IS NULL)))
 AND (SELECT count(*) FROM nodes)=(SELECT count(DISTINCT id) FROM nodes)
 AND (SELECT count(*) FROM nodes)=(SELECT count(DISTINCT id) FROM walk)
 AND NOT EXISTS(SELECT 1 FROM siblings WHERE distinct_n<>n OR lo<>1 OR hi<>n),false)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_tree_valid(text,jsonb) FROM PUBLIC,anon,authenticated;

-- Frozen A03/A04, C02 validation. Internal helpers, no application grants.
-- A draft may remain incomplete. Validating a patch never confers progression readiness.
CREATE OR REPLACE FUNCTION convay_private.studio_parse_revision(p_value jsonb)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v text;
BEGIN
 IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Expected revision must be a decimal string' USING ERRCODE='22023'; END IF;
 v:=p_value#>>'{}';
 IF v !~ '^[1-9][0-9]{0,18}$' THEN RAISE EXCEPTION 'Invalid expected revision' USING ERRCODE='22023'; END IF;
 IF v::numeric>9223372036854775807::numeric THEN RAISE EXCEPTION 'Invalid expected revision' USING ERRCODE='22023'; END IF;
 RETURN v::bigint;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_confidentiality_rank(p_value text)
RETURNS integer LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE p_value WHEN 'Public' THEN 1 WHEN 'Internal' THEN 2 WHEN 'Confidential' THEN 3 WHEN 'Strictly Confidential' THEN 4 WHEN 'Restricted' THEN 4 END
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_cover(p_cover jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; v jsonb; t text; o jsonb:='{}';
BEGIN
 IF jsonb_typeof(p_cover) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid cover' USING ERRCODE='22023'; END IF;
 FOR k,v IN SELECT key,value FROM jsonb_each(p_cover) LOOP
  IF k NOT IN ('subject','message') OR jsonb_typeof(v) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid cover field' USING ERRCODE='22023'; END IF;
  t:=btrim(v#>>'{}', E' \t\r\n');
  IF length(t)>(CASE WHEN k='subject' THEN 180 ELSE 4000 END) THEN RAISE EXCEPTION 'Cover field is too long' USING ERRCODE='22023'; END IF;
  o:=o||jsonb_build_object(k,t);
 END LOOP;
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_field_patch(p_patch jsonb,p_level integer,p_root_confidentiality text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; v jsonb; t text; n integer; d date; o jsonb:='{}';
BEGIN
 IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_level IS NULL OR p_level NOT BETWEEN 1 AND 3 THEN
  RAISE EXCEPTION 'Invalid field patch' USING ERRCODE='22023';
 END IF;
 FOR k,v IN SELECT key,value FROM jsonb_each(p_patch) LOOP
  IF k NOT IN ('agenda_title','governance_body_id','meeting_type','agenda_category','submitting_division',
      'owner_user_id','presenter_user_id','purpose','priority','confidentiality','estimated_duration',
      'preferred_meeting_date','voting_required','proposed_decision','financial_impact','description','background_summary') THEN
   RAISE EXCEPTION 'Read-only or unknown agenda field' USING ERRCODE='22023';
  END IF;
  IF p_level<>1 AND k IN ('governance_body_id','meeting_type','submitting_division','owner_user_id') THEN
   RAISE EXCEPTION 'Field belongs to root' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(v)='null' AND k IN ('preferred_meeting_date','owner_user_id','presenter_user_id','governance_body_id','estimated_duration') THEN
   t:='';
  ELSIF jsonb_typeof(v)='number' AND k='estimated_duration' THEN
   t:=v#>>'{}';
  ELSIF jsonb_typeof(v)='string' THEN
   t:=btrim(v#>>'{}', E' \t\r\n');
  ELSE
   RAISE EXCEPTION 'Invalid agenda field type' USING ERRCODE='22023';
  END IF;
  CASE k
   WHEN 'agenda_title' THEN
    IF length(t) NOT BETWEEN 1 AND 250 OR t ~ '[<>]' THEN RAISE EXCEPTION 'Title must be plain text, 1 to 250 characters' USING ERRCODE='22023'; END IF;
   WHEN 'submitting_division' THEN
    IF length(t)>250 OR t ~ '[<>]' THEN RAISE EXCEPTION 'Invalid division text' USING ERRCODE='22023'; END IF;
   WHEN 'governance_body_id' THEN
    IF length(t)>180 THEN RAISE EXCEPTION 'Invalid governance body identity' USING ERRCODE='22023'; END IF;
   WHEN 'owner_user_id','presenter_user_id' THEN
    IF t<>'' THEN
     IF t !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid user identity' USING ERRCODE='22023'; END IF;
     t:=(t::uuid)::text;
    END IF;
   WHEN 'meeting_type' THEN
    IF t NOT IN ('','Regular','Special','Emergency','Annual','Extraordinary') THEN RAISE EXCEPTION 'Invalid meeting type' USING ERRCODE='22023'; END IF;
   WHEN 'agenda_category' THEN
    IF t NOT IN ('','Governance','Financial','Compliance','Operational','Strategic','Regulatory','Human Resources','Technology','Risk Management') THEN RAISE EXCEPTION 'Invalid category' USING ERRCODE='22023'; END IF;
   WHEN 'purpose' THEN
    IF t NOT IN ('','For Information','For Discussion','For Review','For Approval','For Decision') THEN RAISE EXCEPTION 'Invalid agenda purpose' USING ERRCODE='22023'; END IF;
   WHEN 'priority' THEN
    IF t NOT IN ('High','Normal','Low') THEN RAISE EXCEPTION 'Invalid priority' USING ERRCODE='22023'; END IF;
   WHEN 'confidentiality' THEN
    IF t='Restricted' THEN t:='Strictly Confidential'; END IF;
    IF convay_private.studio_confidentiality_rank(t) IS NULL OR
       (p_level<>1 AND (convay_private.studio_confidentiality_rank(p_root_confidentiality) IS NULL OR
        convay_private.studio_confidentiality_rank(t)<convay_private.studio_confidentiality_rank(p_root_confidentiality))) THEN
       RAISE EXCEPTION 'Invalid confidentiality or lower than root restriction' USING ERRCODE='22023';
    END IF;
   WHEN 'estimated_duration' THEN
    IF t<>'' THEN
     IF t !~ '^[1-9][0-9]{0,2}( min)?$' THEN RAISE EXCEPTION 'Duration must be whole minutes' USING ERRCODE='22023'; END IF;
     n:=split_part(t,' ',1)::int;
     IF n NOT BETWEEN 1 AND 480 THEN RAISE EXCEPTION 'Duration must be 1 to 480 minutes' USING ERRCODE='22023'; END IF;
     t:=n::text||' min';
    END IF;
   WHEN 'preferred_meeting_date' THEN
    IF t<>'' THEN
     IF t !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR left(t,4)='0000' THEN RAISE EXCEPTION 'Invalid preferred date' USING ERRCODE='22023'; END IF;
     BEGIN d:=t::date; EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'Invalid calendar date' USING ERRCODE='22023'; END;
     IF to_char(d,'YYYY-MM-DD')<>t THEN RAISE EXCEPTION 'Invalid preferred date' USING ERRCODE='22023'; END IF;
    END IF;
   WHEN 'voting_required' THEN
    IF t NOT IN ('Yes','No') THEN RAISE EXCEPTION 'Voting must be Yes or No' USING ERRCODE='22023'; END IF;
   WHEN 'proposed_decision','financial_impact','background_summary' THEN
    IF length(t)>4000 THEN RAISE EXCEPTION 'Agenda text exceeds 4,000 characters' USING ERRCODE='22023'; END IF;
   WHEN 'description' THEN
    IF length(t)>100000 THEN RAISE EXCEPTION 'Description exceeds 100,000 characters' USING ERRCODE='22023'; END IF;
    -- Rich text must be passed through the approved server HTML sanitizer before persistence.
    -- This helper validates shape/size only. Do NOT treat this result as XSS-safe HTML.
   ELSE RAISE EXCEPTION 'Unsupported field' USING ERRCODE='22023';
  END CASE;
  o:=o||jsonb_build_object(k,t);
 END LOOP;
 RETURN o;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_parse_revision(jsonb),convay_private.studio_confidentiality_rank(text),convay_private.studio_validate_cover(jsonb),convay_private.studio_validate_field_patch(jsonb,integer,text) FROM PUBLIC,anon,authenticated;
-- Governance/owner/presenter identity is not established by syntactic validation.
-- A C02 write must validate these against the effective tenant/body directory after locking;
-- it must derive committee label from the selected authorized body and reject unverified HTML.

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

-- Server-side fail-closed sanitizer for the existing TipTap StarterKit/Underline/Link markup.
-- No raw attributes, scripts, inline styles, SVG, embedded objects or event handlers pass.
-- Unknown markup is rejected rather than silently dropping user content.
CREATE OR REPLACE FUNCTION convay_private.studio_sanitize_rich_text(p_html text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 m text[]; token text; tag text; rest text; a text[]; key text; val text;
 attrs jsonb; stack text[]:=ARRAY[]::text[]; out_html text:=''; consumed int:=0;
 href text; target text; n int;
 allowed text[]:=ARRAY['p','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','strong','em','s','u','code','pre','a','b','i'];
BEGIN
 IF p_html IS NULL OR length(p_html)>100000 THEN RAISE EXCEPTION 'Invalid description size' USING ERRCODE='22023'; END IF;
 FOR m IN SELECT regexp_matches(p_html,'(<[^<>]*>|[^<]+|<)','g') LOOP
  token:=m[1]; consumed:=consumed+length(token);
  IF left(token,1)<>'<' THEN
    out_html:=out_html||token; CONTINUE;
  END IF;
  IF token IN ('<br>','<br/>','<br />','<hr>','<hr/>','<hr />') THEN
    out_html:=out_html||CASE WHEN left(token,3)='<br' THEN '<br>' ELSE '<hr>' END;
    CONTINUE;
  END IF;
  a:=regexp_match(token,'^</([a-z][a-z0-9]*)>$');
  IF a IS NOT NULL THEN
    n:=cardinality(stack);
    IF n=0 OR stack[n]<>a[1] THEN RAISE EXCEPTION 'Invalid rich text tag nesting' USING ERRCODE='22023'; END IF;
    stack:=COALESCE(stack[1:n-1],ARRAY[]::text[]);
    out_html:=out_html||token; CONTINUE;
  END IF;
  a:=regexp_match(token,'^<([a-z][a-z0-9]*)([^<>]*)>$');
  IF a IS NULL OR NOT a[1]=ANY(allowed) THEN
    RAISE EXCEPTION 'Unsupported or unsafe rich text tag' USING ERRCODE='22023';
  END IF;
  tag:=a[1];rest:=a[2];attrs:='{}'::jsonb;
  WHILE rest<>'' LOOP
    -- Only syntactically complete double-quoted attributes, one occurrence of each.
    a:=regexp_match(rest,'^[[:space:]]+([a-z][a-z0-9_-]*)="([^"<>]*)"');
    IF a IS NULL THEN RAISE EXCEPTION 'Invalid rich text attribute' USING ERRCODE='22023'; END IF;
    key:=a[1];val:=a[2];
    IF attrs ? key OR val ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid or duplicate rich text attribute' USING ERRCODE='22023'; END IF;
    attrs:=attrs||jsonb_build_object(key,val);
    -- Consume the exact matched prefix, not a reconstructed/decoded value.
    rest:=regexp_replace(rest,'^[[:space:]]+[a-z][a-z0-9_-]*="[^"<>]*"','');
  END LOOP;
  IF tag='a' THEN
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(attrs) k WHERE k NOT IN ('href','target','rel','class')) OR
       (attrs ? 'class' AND attrs->>'class'<>'') OR 'a'=ANY(stack) THEN
      RAISE EXCEPTION 'Unsupported link attributes' USING ERRCODE='22023';
    END IF;
    href:=attrs->>'href';target:=COALESCE(attrs->>'target','_blank');
    IF href IS NULL OR href !~* '^(https?://|mailto:|tel:)[^[:space:]<>"\\]+$' OR target NOT IN ('_blank','_self') THEN
      RAISE EXCEPTION 'Unsafe or unsupported link destination' USING ERRCODE='22023';
    END IF;
    out_html:=out_html||'<a href="'||href||'" target="'||target||'" rel="noopener noreferrer nofollow">';
  ELSIF tag='ol' THEN
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(attrs) k WHERE k<>'start') OR
       (attrs ? 'start' AND attrs->>'start' !~ '^[1-9][0-9]{0,8}$') THEN
      RAISE EXCEPTION 'Invalid ordered-list attributes' USING ERRCODE='22023';
    END IF;
    out_html:=out_html||CASE WHEN attrs ? 'start' THEN '<ol start="'||(attrs->>'start')||'">' ELSE '<ol>' END;
  ELSE
    IF attrs<>'{}'::jsonb THEN RAISE EXCEPTION 'Unexpected rich text attributes' USING ERRCODE='22023'; END IF;
    out_html:=out_html||'<'||tag||'>';
  END IF;
  stack:=array_append(stack,tag);
 END LOOP;
 IF consumed<>length(p_html) OR cardinality(stack)<>0 OR length(out_html)>100000 THEN
   RAISE EXCEPTION 'Incomplete or oversized rich text document' USING ERRCODE='22023';
 END IF;
 RETURN out_html;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_sanitize_rich_text(text) FROM PUBLIC,anon,authenticated;

-- C04 internal eligibility. No public grant or implicit Super Admin bypass.
-- Use the canonical bms.governance_memberships UUID identity contract from the
-- authoritative template runtime and lifecycle source. Never infer legacy names.
-- If its registry is not deployed/populated, body-scoped access fails closed.
CREATE OR REPLACE FUNCTION convay_private.studio_user_has_grant(p_tenant uuid,p_user uuid,p_permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS (
  SELECT 1 FROM convay_private.tenant_memberships m
  JOIN convay_private.tenants t ON t.id=m.tenant_id
  JOIN public.user_profiles u ON u.user_id=m.user_id
  JOIN public.convay_user_roles ur ON ur.user_id=u.user_id
  JOIN public.convay_roles r ON r.id=ur.role_id
  JOIN public.convay_role_permissions rp ON rp.role_id=r.id
  JOIN public.convay_permissions p ON p.id=rp.permission_id
  WHERE m.tenant_id=p_tenant AND m.user_id=p_user AND m.membership_state='active'
    AND m.revoked_at IS NULL AND m.revision>0 AND t.lifecycle_state='active'
    AND u.account_status='active' AND r.status='Active' AND p.status='Active' AND p.id=p_permission
 )
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_require_maker(p_tenant uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_actor uuid:=auth.uid();
BEGIN
 IF v_actor IS NULL OR p_tenant IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,v_actor,'agd_view')
  OR NOT convay_private.studio_user_has_grant(p_tenant,v_actor,'agd_submit') THEN
   RAISE EXCEPTION 'Current maker and active company membership required' USING ERRCODE='42501';
 END IF;
 RETURN v_actor;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_membership_date(p_value text) RETURNS date
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE d date;
BEGIN
 IF p_value IS NULL OR p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN NULL; END IF;
 BEGIN d:=p_value::date; EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RETURN NULL; END;
 IF to_char(d,'YYYY-MM-DD')<>p_value THEN RETURN NULL; END IF;
 RETURN d;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_membership_date(text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION convay_private.studio_recipient_eligible(
 p_tenant uuid,p_actor uuid,p_user uuid,p_body text,p_confidentiality text,p_kind text
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE b jsonb;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('to','cc') OR p_user IS NULL OR
    NOT convay_private.studio_user_has_grant(p_tenant,p_user,CASE WHEN p_kind='to' THEN 'agd_approve' ELSE 'agd_view' END) THEN RETURN false; END IF;
 IF p_kind='to' AND p_user=p_actor AND NOT EXISTS(
    SELECT 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=p_tenant AND m.user_id=p_actor
     AND m.membership_role='tenant_admin' AND m.membership_state='active' AND m.revoked_at IS NULL
 ) THEN RETURN false; END IF;
 -- No confirmed classification-specific grant mapping exists in current hosted
 -- permission catalog. Higher classifications intentionally fail closed until mapped.
 IF p_confidentiality IS NULL OR p_confidentiality NOT IN ('Public','Internal') THEN RETURN false; END IF;
 IF p_body IS NOT NULL THEN
  SELECT payload INTO b FROM public.convay_entity_records
   WHERE entity_key='bms.govbodies' AND tenant_id=p_tenant AND record_id=p_body AND payload->>'status'='Active';
  IF NOT FOUND OR NOT convay_private.studio_user_has_grant(p_tenant,p_actor,'gov_body_view') OR
     (SELECT count(*) FROM public.convay_entity_records m WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=p_tenant
       AND m.payload->>'user_id'=p_actor::text AND m.payload->>'status'='active'
       AND m.payload->>'gov_body_id'=COALESCE(NULLIF(b->>'body_id',''),p_body)
       AND convay_private.studio_membership_date(m.payload->>'start_date')<=current_date
       AND (NULLIF(m.payload->>'end_date','') IS NULL OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date)
     )<>1 OR (
      SELECT count(*) FROM public.convay_entity_records m WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=p_tenant
       AND m.payload->>'user_id'=p_user::text AND m.payload->>'status'='active'
       AND m.payload->>'gov_body_id'=COALESCE(NULLIF(b->>'body_id',''),p_body)
       AND convay_private.studio_membership_date(m.payload->>'start_date')<=current_date
       AND (NULLIF(m.payload->>'end_date','') IS NULL OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date)
     )<>1 THEN RETURN false; END IF;
 END IF;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_recipient_ids(
 p_tenant uuid,p_body text,p_confidentiality text,p_to jsonb,p_cc jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_actor uuid:=convay_private.studio_require_maker(p_tenant); e jsonb; k text; u uuid;
 v_to jsonb:='[]';v_cc jsonb:='[]';v_seen uuid[]:=ARRAY[]::uuid[]; n text;role_label text;
BEGIN
 IF jsonb_typeof(p_to) IS DISTINCT FROM 'array' OR jsonb_typeof(p_cc) IS DISTINCT FROM 'array' OR jsonb_array_length(p_to)=0 THEN
   RAISE EXCEPTION 'At least one To recipient required' USING ERRCODE='22023';
 END IF;
 IF p_confidentiality NOT IN ('Public','Internal') OR p_confidentiality IS NULL THEN
   RAISE EXCEPTION 'Classification-specific eligibility not certified' USING ERRCODE='23503';
 END IF;
 FOR k,e IN SELECT 'to',value FROM jsonb_array_elements(p_to) UNION ALL SELECT 'cc',value FROM jsonb_array_elements(p_cc) LOOP
   IF jsonb_typeof(e) IS DISTINCT FROM 'string' OR e#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
     RAISE EXCEPTION 'Invalid recipient identity' USING ERRCODE='22023';
   END IF;
   u:=(e#>>'{}')::uuid;
   IF u=ANY(v_seen) THEN RAISE EXCEPTION 'Duplicate or overlapping recipients' USING ERRCODE='22023'; END IF;
   IF NOT convay_private.studio_recipient_eligible(p_tenant,v_actor,u,p_body,p_confidentiality,k) THEN
     RAISE EXCEPTION 'Recipient no longer eligible in this scope' USING ERRCODE='42501';
   END IF;
   SELECT p.display_name INTO n FROM public.user_profiles p WHERE p.user_id=u;
   SELECT string_agg(DISTINCT r.name,', ' ORDER BY r.name) INTO role_label FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id WHERE ur.user_id=u AND r.status='Active';
   v_seen:=array_append(v_seen,u);
   IF k='to' THEN v_to:=v_to||jsonb_build_array(jsonb_build_object('user_id',u,'name',n,'role',COALESCE(role_label,''),'kind',k));
   ELSE v_cc:=v_cc||jsonb_build_array(jsonb_build_object('user_id',u,'name',n,'role',COALESCE(role_label,''),'kind',k)); END IF;
 END LOOP;
 RETURN jsonb_build_object('recipients_to',v_to,'recipients_cc',v_cc,'provisional',p_body IS NULL);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_search_recipients(
 p_tenant uuid,p_body text,p_confidentiality text,p_kind text,p_query text,p_cursor uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant);rows jsonb;more boolean;next_cursor text;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('to','cc') OR length(COALESCE(p_query,''))>250 THEN RAISE EXCEPTION 'Invalid recipient query' USING ERRCODE='22023'; END IF;
 IF p_confidentiality IS NULL OR p_confidentiality NOT IN ('Public','Internal') THEN RAISE EXCEPTION 'Classification-specific eligibility not certified' USING ERRCODE='23503'; END IF;
 IF p_body IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies' AND b.tenant_id=p_tenant AND b.record_id=p_body AND b.payload->>'status'='Active') THEN
   RAISE EXCEPTION 'Governance body unavailable' USING ERRCODE='42501';
 END IF;
 WITH allowed AS (
  SELECT p.user_id,p.display_name,
   COALESCE((SELECT string_agg(DISTINCT r.name,', ' ORDER BY r.name) FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id WHERE ur.user_id=p.user_id AND r.status='Active'),'') role
   FROM public.user_profiles p
   WHERE (p_cursor IS NULL OR p.user_id>p_cursor) AND p.account_status='active'
     AND (COALESCE(p_query,'')='' OR position(lower(p_query) in lower(COALESCE(p.display_name,'')))>0)
     AND convay_private.studio_recipient_eligible(p_tenant,actor,p.user_id,p_body,p_confidentiality,p_kind)
   ORDER BY p.user_id LIMIT 51
 ), first_page AS (SELECT * FROM allowed ORDER BY user_id LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id',user_id,'name',display_name,'role',role,'kind',p_kind) ORDER BY user_id) FROM first_page),'[]'),
  (SELECT count(*)>50 FROM allowed),(SELECT user_id::text FROM first_page ORDER BY user_id DESC LIMIT 1)
 INTO rows,more,next_cursor;
 RETURN jsonb_build_object('recipients',rows,'cursor',CASE WHEN more THEN next_cursor ELSE NULL END,'provisional',p_body IS NULL);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_user_has_grant(uuid,uuid,text),convay_private.studio_require_maker(uuid),convay_private.studio_recipient_eligible(uuid,uuid,uuid,text,text,text),convay_private.studio_validate_recipient_ids(uuid,text,text,jsonb,jsonb),convay_private.studio_search_recipients(uuid,text,text,text,text,uuid) FROM PUBLIC,anon,authenticated;

-- Private transaction primitives. No public RPC or registry ownership activation.
-- Lock root -> version -> ordered child rows/pins in the eventual dispatcher.
CREATE OR REPLACE FUNCTION convay_private.studio_lock_draft(p_tenant uuid,p_root text,p_version int,p_expected jsonb DEFAULT NULL)
RETURNS convay_private.studio_versions LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); r public.convay_entity_records; v convay_private.studio_versions;
BEGIN
 IF p_root IS NULL OR p_root='' OR p_version IS NULL OR p_version<1 THEN RAISE EXCEPTION 'Invalid draft identity' USING ERRCODE='22023'; END IF;
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
 IF v.state<>'Draft' OR v.archived_at IS NOT NULL OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Draft is not editable' USING ERRCODE='23514'; END IF;
 IF r.revision<>v.revision THEN RAISE EXCEPTION 'Registry and version revisions diverged' USING ERRCODE='40001'; END IF;
 IF p_expected IS NOT NULL AND convay_private.studio_parse_revision(p_expected)<>v.revision THEN RAISE EXCEPTION 'Draft revision conflict' USING ERRCODE='40001'; END IF;
 RETURN v;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_request_replay(p_tenant uuid,p_operation text,p_request_id uuid,p_request jsonb,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); prior convay_private.studio_requests; h text;
BEGIN
 IF p_request_id IS NULL OR p_operation IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid request identity' USING ERRCODE='22023'; END IF;
 -- Serialize identical request identities including create before a root exists.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||actor::text||':'||p_operation||':'||p_request_id::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=actor AND operation=p_operation AND request_id=p_request_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 h:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 IF prior.input_hash<>h OR (p_operation<>'setup_create' AND (prior.root_id IS DISTINCT FROM p_root OR prior.version_no IS DISTINCT FROM p_version)) THEN RAISE EXCEPTION 'Request identity already used for a different operation payload' USING ERRCODE='40001'; END IF;
 IF prior.root_id IS NOT NULL THEN PERFORM convay_private.studio_lock_draft(p_tenant,prior.root_id,prior.version_no,NULL); END IF;
 RETURN prior.result;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_store_receipt(p_tenant uuid,p_operation text,p_request_id uuid,p_request jsonb,p_root text,p_version int,p_revision bigint,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); v convay_private.studio_versions; o jsonb;
BEGIN
 IF p_request_id IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid receipt' USING ERRCODE='22023'; END IF;
 v:=convay_private.studio_lock_draft(p_tenant,p_root,p_version,to_jsonb(p_revision::text));
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','tenant_id',p_tenant,'actor_id',actor,'request_id',p_request_id,'operation',p_operation,'root_id',p_root,'version_no',p_version,'revision',p_revision::text,'status',v.state,'server_time',statement_timestamp(),'data',p_data);
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result)
 VALUES(p_tenant,actor,p_operation,p_request_id,p_root,p_version,encode(sha256(convert_to(p_request::text,'UTF8')),'hex'),o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data)
 VALUES(p_tenant,p_root,p_version,actor,p_operation,jsonb_build_object('request_id',p_request_id,'revision',p_revision::text));
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_lookup_receipt(p_tenant uuid,p_operation text,p_request_id uuid,p_root text DEFAULT NULL,p_version int DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); prior convay_private.studio_requests;
BEGIN
 IF p_request_id IS NULL OR p_operation IS NULL OR ((p_root IS NULL OR p_version IS NULL) AND NOT (p_operation='setup_create' AND p_root IS NULL AND p_version IS NULL)) THEN RAISE EXCEPTION 'Exact original request scope required' USING ERRCODE='22023'; END IF;
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=actor AND operation=p_operation AND request_id=p_request_id
 AND (p_root IS NULL OR root_id=p_root) AND (p_version IS NULL OR version_no=p_version);
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'request_id',p_request_id,'code','UNKNOWN_COMMIT','message','No authorized matching committed receipt','retryable',true); END IF;
 IF prior.root_id IS NOT NULL THEN PERFORM convay_private.studio_lock_draft(p_tenant,prior.root_id,prior.version_no,NULL); END IF;
 RETURN prior.result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_lock_draft(uuid,text,int,jsonb),convay_private.studio_request_replay(uuid,text,uuid,jsonb,text,int),convay_private.studio_store_receipt(uuid,text,uuid,jsonb,text,int,bigint,jsonb),convay_private.studio_lookup_receipt(uuid,text,uuid,text,int) FROM PUBLIC,anon,authenticated;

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

-- Phase 1 Studio registry isolation. Additive candidate only.
-- This never modifies, disables, or bypasses the existing tenant activation
-- trigger, RLS, legacy agenda hierarchy/review/finalization or meeting guards.
-- Exact one-row authority is consumed in the same transaction before each write.
CREATE TABLE convay_private.studio_registry_write_authority (
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,
 actor_id uuid NOT NULL,tenant_id uuid NOT NULL,root_id text NOT NULL,
 version_no int NOT NULL CHECK(version_no>0),record_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('INSERT','UPDATE','DELETE')),
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id,action)
);
ALTER TABLE convay_private.studio_registry_write_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_registry_write_authority FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_registry_protected(p_key text,p_id text,p_payload jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE
 WHEN p_key='bms.agenda' THEN
  COALESCE(p_payload ? 'studio_root_id' OR p_payload ? 'studio_version_no',false)
  OR EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=p_id)
  OR EXISTS(SELECT 1 FROM public.convay_entity_records a WHERE a.entity_key='bms.agenda'
      AND a.record_id=p_payload->>'parent_agenda_id' AND (a.payload ? 'studio_root_id' OR a.payload ? 'studio_version_no'))
 WHEN p_key IN ('bms.agendaDocumentLinks','bms.meetingAgendaLinks') THEN
  EXISTS(SELECT 1 FROM public.convay_entity_records a WHERE a.entity_key='bms.agenda'
    AND a.record_id=p_payload->>'agenda_id' AND (a.payload ? 'studio_root_id' OR a.payload ? 'studio_version_no'))
 ELSE false END
$$;
REVOKE ALL ON FUNCTION convay_private.studio_registry_protected(text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_registry_mutation() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_studio_registry_authority_guard BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_guard_registry_mutation();

CREATE FUNCTION convay_private.studio_write_agenda_row(
 p_tenant uuid,p_root text,p_version int,p_id text,p_action text,p_payload jsonb,p_expected bigint
) RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); old_row public.convay_entity_records; proposed jsonb; rev bigint;
BEGIN
 IF p_action NOT IN ('INSERT','UPDATE','DELETE') OR p_id IS NULL OR p_root IS NULL OR p_version IS NULL OR p_version<1 THEN
  RAISE EXCEPTION 'Invalid internal write intent' USING ERRCODE='22023';
 END IF;
 IF p_action='INSERT' THEN
  IF p_expected IS NOT NULL THEN RAISE EXCEPTION 'Unexpected insert revision' USING ERRCODE='22023'; END IF;
  proposed:=p_payload;
 ELSE
  SELECT * INTO old_row FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_id AND tenant_id=p_tenant FOR UPDATE;
  IF NOT FOUND OR old_row.created_by IS DISTINCT FROM actor OR old_row.payload->>'studio_root_id' IS DISTINCT FROM p_root
   OR old_row.payload->>'studio_version_no' IS DISTINCT FROM p_version::text THEN RAISE EXCEPTION 'Studio row unavailable' USING ERRCODE='42501'; END IF;
  IF p_expected IS NULL OR old_row.revision<>p_expected THEN RAISE EXCEPTION 'Studio row revision conflict' USING ERRCODE='40001'; END IF;
  proposed:=CASE WHEN p_action='DELETE' THEN old_row.payload ELSE p_payload END;
 END IF;
 IF jsonb_typeof(proposed) IS DISTINCT FROM 'object' OR proposed->>'id' IS DISTINCT FROM p_id
  OR proposed->>'studio_root_id' IS DISTINCT FROM p_root OR proposed->>'studio_version_no' IS DISTINCT FROM p_version::text
  OR proposed->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(proposed->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Invalid Studio row intent' USING ERRCODE='42501';
 END IF;
 IF p_action='INSERT' AND p_id=p_root THEN
  IF p_version<>1 OR proposed->>'parent_agenda_id' IS NOT NULL OR EXISTS(SELECT 1 FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root) THEN
   RAISE EXCEPTION 'Invalid new Studio root' USING ERRCODE='42501'; END IF;
 ELSE
  -- Existing version and root must remain locked/authorized on every write.
  PERFORM convay_private.studio_lock_draft(p_tenant,p_root,p_version,NULL);
 END IF;
 INSERT INTO convay_private.studio_registry_write_authority(transaction_id,backend_pid,actor_id,tenant_id,root_id,version_no,record_id,action,payload_sha256)
 VALUES(txid_current(),pg_backend_pid(),actor,p_tenant,p_root,p_version,p_id,p_action,encode(sha256(convert_to(proposed::text,'UTF8')),'hex'));
 IF p_action='INSERT' THEN
  INSERT INTO public.convay_entity_records(entity_key,record_id,payload,tenant_id,created_by) VALUES('bms.agenda',p_id,proposed,p_tenant,actor) RETURNING revision INTO rev;
 ELSIF p_action='UPDATE' THEN
  UPDATE public.convay_entity_records SET payload=proposed WHERE entity_key='bms.agenda' AND record_id=p_id AND tenant_id=p_tenant AND revision=p_expected RETURNING revision INTO rev;
 ELSE
  DELETE FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_id AND tenant_id=p_tenant AND revision=p_expected RETURNING revision INTO rev;
 END IF;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid()) THEN
  RAISE EXCEPTION 'Studio write did not consume exact row authority' USING ERRCODE='40001';
 END IF;
 RETURN rev;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_write_agenda_row(uuid,text,int,text,text,jsonb,bigint) FROM PUBLIC,anon,authenticated,service_role;

-- C01/C02/C03 private candidate. Public registry is the only mutable draft store.
-- Do not install in production without activated tenant ownership, generic-bypass
-- protection, real-schema replay, independent recovery and owner-reviewed API mapping.
CREATE OR REPLACE FUNCTION convay_private.studio_clear_template(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT p||jsonb_build_object('template_confirmed',false,'template_confirmed_sha256',NULL,'template_confirmed_revision',NULL)
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_lock_tree(p_tenant uuid,p_root text,p_version int,p_expected jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; o jsonb; actor uuid;
BEGIN
 v:=convay_private.studio_lock_draft(p_tenant,p_root,p_version,p_expected);
 actor:=convay_private.studio_require_maker(p_tenant);
 -- Scope markers are server-assigned on Studio-created rows; legacy rows are never imported implicitly.
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root ORDER BY e.record_id COLLATE "C" FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root AND (e.created_by IS DISTINCT FROM actor OR e.payload->>'id' IS DISTINCT FROM e.record_id
 OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR e.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(e.payload->>'archived_at','') IS NOT NULL)) THEN RAISE EXCEPTION 'Invalid Studio row identity' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.record_id,'parent',NULLIF(e.payload->>'parent_agenda_id',''),'level',e.payload->'agenda_level','order',e.payload->'display_order','title',e.payload->>'agenda_title','revision',e.revision::text) ORDER BY e.record_id COLLATE "C"),'[]') INTO o
 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant AND e.payload->>'studio_root_id'=p_root;
 IF NOT convay_private.studio_tree_valid(p_root,o) THEN RAISE EXCEPTION 'Incomplete or invalid Studio tree' USING ERRCODE='23514'; END IF;
 -- Never hide an attached row that lacks the expected marker/version or belongs to a foreign tenant.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.payload->>'parent_agenda_id' IN (SELECT x->>'id' FROM jsonb_array_elements(o) x)
 AND (e.tenant_id IS DISTINCT FROM p_tenant OR e.payload->>'studio_root_id' IS DISTINCT FROM p_root OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text)) THEN RAISE EXCEPTION 'Unscoped descendant detected' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version ORDER BY l.link_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(o) x WHERE x->>'id'=l.item_id)) THEN RAISE EXCEPTION 'Orphan attachment pin' USING ERRCODE='23514'; END IF;
 -- Existing generic link rows cannot silently disappear in the new projection.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agendaDocumentLinks' AND e.payload->>'agenda_id' IN(SELECT x->>'id' FROM jsonb_array_elements(o) x)) THEN RAISE EXCEPTION 'Legacy attachment reconciliation required' USING ERRCODE='23503'; END IF;
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_read_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 root:=jsonb_set(root,'{agenda_studio,staged_attachments}',staged,true);
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_next_root_id() RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE prefix text:='AGD-'||to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY')||'-'; n bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-agenda-reference:'||prefix,0));
 SELECT COALESCE(max(substring(record_id from length(prefix)+1)::bigint),0)+1 INTO n
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id LIKE prefix||'%' AND substring(record_id from length(prefix)+1) ~ '^[0-9]{1,15}$';
 RETURN prefix||lpad(n::text,greatest(length(n::text),4),'0');
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_create_draft(p_tenant uuid,p_title text,p_to jsonb,p_cc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); id text; root jsonb; meta jsonb; recipients jsonb; name text; rev bigint; title text;
BEGIN
 title:=convay_private.studio_validate_field_patch(jsonb_build_object('agenda_title',p_title),1,'Internal')->>'agenda_title';
 recipients:=convay_private.studio_validate_recipient_ids(p_tenant,NULL,'Internal',p_to,p_cc);
 SELECT display_name INTO name FROM public.user_profiles WHERE user_id=actor AND account_status='active';
 IF name IS NULL THEN RAISE EXCEPTION 'Current actor profile required' USING ERRCODE='42501'; END IF;
 id:=convay_private.studio_next_root_id();
 meta:=convay_private.studio_clear_template(jsonb_build_object('business_version',1,'approved_version',NULL,'template_key','classic_board','template_revision',1,'recipients_to',recipients->'recipients_to','recipients_cc',recipients->'recipients_cc','subject','','message','','round_version',1,'round_decisions','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'snapshots','[]'::jsonb,'staged_attachments','[]'::jsonb));
 root:=jsonb_build_object('id',id,'agenda_id',id,'agenda_title',title,'agenda_reference',id,'parent_agenda_id',NULL,'agenda_level',1,'display_order',1,'approval_status','Draft','meeting_id','','meeting_title','','committee','','governance_body_id','','meeting_type','','agenda_category','Governance','submitted_by',name,'submitting_division','','owner_user_id',actor::text,'presenter_user_id','','purpose','For Discussion','proposed_decision','','priority','Normal','confidentiality','Internal','estimated_duration','','voting_required','No','financial_impact','','description','','background_summary','','preferred_meeting_date','','submission_date','','created_at',statement_timestamp(),'studio_root_id',id,'studio_version_no',1,'agenda_studio',meta);
 -- Existing tenant-activation guard remains in force. No bypass or unscoped fallback.
 rev:=convay_private.studio_write_agenda_row(p_tenant,id,1,id,'INSERT',root,NULL);
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,state,created_by,revision) VALUES(p_tenant,id,1,'Draft',actor,rev);
 RETURN convay_private.studio_read_draft(p_tenant,id,1);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_update_root_revision(p_tenant uuid,p_root text,p_version int,p_root_payload jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE rev bigint; oldrev bigint;
BEGIN
 SELECT revision INTO oldrev FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND state='Draft' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft not editable' USING ERRCODE='23514'; END IF;
 rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,p_root,'UPDATE',p_root_payload,oldrev);
 IF rev IS DISTINCT FROM oldrev+1 THEN RAISE EXCEPTION 'Registry revision did not advance exactly once' USING ERRCODE='40001'; END IF;
 UPDATE convay_private.studio_versions SET revision=rev WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 RETURN rev;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_setup_update(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_title text,p_to jsonb,p_cc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE root jsonb; meta jsonb; recipients jsonb; title text;
BEGIN
 PERFORM convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 SELECT payload INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 title:=convay_private.studio_validate_field_patch(jsonb_build_object('agenda_title',p_title),1,root->>'confidentiality')->>'agenda_title';
 recipients:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),root->>'confidentiality',p_to,p_cc);
 meta:=convay_private.studio_clear_template(root->'agenda_studio'||jsonb_build_object('recipients_to',recipients->'recipients_to','recipients_cc',recipients->'recipients_cc'));
 root:=root||jsonb_build_object('agenda_title',title,'agenda_studio',meta);
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_clear_template(jsonb),convay_private.studio_lock_tree(uuid,text,int,jsonb),convay_private.studio_read_draft(uuid,text,int),convay_private.studio_next_root_id(),convay_private.studio_create_draft(uuid,text,jsonb,jsonb),convay_private.studio_update_root_revision(uuid,text,int,jsonb),convay_private.studio_setup_update(uuid,text,int,jsonb,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;


CREATE OR REPLACE FUNCTION convay_private.studio_save_batch(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_items jsonb,p_cover jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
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
 IF NULLIF(root->>'owner_user_id','') IS NOT NULL AND root->>'owner_user_id'=root->>'presenter_user_id' THEN RAISE EXCEPTION 'Owner and presenter must be distinct' USING ERRCODE='22023'; END IF;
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
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_apply_hierarchy(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; plan jsonb; root jsonb; q jsonb; row_data jsonb; id text; source text; rev bigint; oldrev bigint; actor uuid:=convay_private.studio_require_maker(p_tenant); v_name text; created jsonb; deleted jsonb; pin record;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 plan:=convay_private.studio_plan_hierarchy(p_root,tree,p_args);
 SELECT payload INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 SELECT display_name INTO v_name FROM public.user_profiles WHERE user_id=actor;
 created:=plan->'created_ids';deleted:=plan->'deleted_ids';
 -- Revalidate every copied pin against the currently authorized exact provider object.
 IF p_args->>'action'='duplicate' THEN
  FOR pin IN SELECT l.item_id,l.link_id FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version AND (plan->'copy_map') ? l.item_id ORDER BY l.link_id LOOP
   PERFORM convay_private.studio_attachment_object(p_tenant,p_root,p_version,pin.item_id,pin.link_id);
  END LOOP;
 END IF;
 FOR q IN SELECT value FROM jsonb_array_elements(plan->'tree') WHERE created ? (value->>'id') ORDER BY (value->>'level')::int,value->>'id' LOOP
  id:=q->>'id';
  SELECT key INTO source FROM jsonb_each_text(plan->'copy_map') WHERE value=id;
  IF FOUND THEN
   SELECT payload INTO row_data FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=source;
   SELECT COALESCE(jsonb_object_agg(key,value),'{}') INTO row_data FROM jsonb_each(row_data) WHERE key IN ('agenda_category','priority','confidentiality','purpose','proposed_decision','financial_impact','estimated_duration','voting_required','description','background_summary','preferred_meeting_date','presenter_user_id');
  ELSE
   row_data:=jsonb_build_object('agenda_category',root->>'agenda_category','priority','Normal','confidentiality',root->>'confidentiality','purpose','For Discussion','proposed_decision','','financial_impact','','estimated_duration','','voting_required','No','description','','background_summary','','preferred_meeting_date','','presenter_user_id','');
  END IF;
  row_data:=row_data||jsonb_build_object('id',id,'agenda_id',id,'agenda_reference',root->>'agenda_reference','agenda_title',q->>'title','parent_agenda_id',q->>'parent','agenda_level',q->'level','display_order',q->'order','approval_status','Draft','meeting_id','','meeting_title','','committee','','meeting_type','','submitted_by',v_name,'submitting_division','','submission_date','','created_at',statement_timestamp(),'studio_root_id',p_root,'studio_version_no',p_version);
  PERFORM convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'INSERT',row_data,NULL);
  IF source IS NOT NULL THEN
   INSERT INTO convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes)
   SELECT p_tenant,p_root,p_version,id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes FROM convay_private.studio_attachment_link
   WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=source;
  END IF;
 END LOOP;
 FOR q IN SELECT value FROM jsonb_array_elements(plan->'tree') WHERE (plan->'changed_ids') ? (value->>'id') AND value->>'id'<>p_root ORDER BY (value->>'level')::int,value->>'id' LOOP
  id:=q->>'id'; oldrev:=(q->>'revision')::bigint;
  SELECT payload||jsonb_build_object('agenda_title',q->>'title','parent_agenda_id',q->>'parent','agenda_level',q->'level','display_order',q->'order') INTO row_data
  FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=id;
  rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'UPDATE',row_data,oldrev);
  IF rev IS DISTINCT FROM oldrev+1 THEN RAISE EXCEPTION 'Hierarchy revision conflict' USING ERRCODE='40001'; END IF;
 END LOOP;
 FOR q IN SELECT value FROM jsonb_array_elements(tree) WHERE deleted ? (value->>'id') ORDER BY (value->>'level')::int DESC,value->>'id' LOOP
  id:=q->>'id';
  DELETE FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=id;
  rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'DELETE',NULL,(q->>'revision')::bigint);
  IF rev IS DISTINCT FROM (q->>'revision')::bigint THEN RAISE EXCEPTION 'Hierarchy deletion conflict' USING ERRCODE='40001'; END IF;
 END LOOP;
 SELECT value INTO q FROM jsonb_array_elements(plan->'tree') WHERE value->>'id'=p_root;
 root:=root||jsonb_build_object('agenda_title',q->>'title','agenda_studio',convay_private.studio_clear_template(root->'agenda_studio'));
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version)||jsonb_build_object('created_ids',created,'deleted_ids',deleted,'changed_ids',plan->'changed_ids','copy_map',plan->'copy_map');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_save_batch(uuid,text,int,jsonb,jsonb,jsonb),convay_private.studio_apply_hierarchy(uuid,text,int,jsonb,jsonb) FROM PUBLIC,anon,authenticated;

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
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND upload_id=p_upload AND creator_id=actor AND state='verified' FOR SHARE;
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
   -- Recheck exact current document ACL for the persisted ticket actor, not
   -- merely their generic doc_view permission. No legacy or foreign grant.
   IF t.bucket<>'convay-documents' OR (l.library_storage_path,l.library_storage_version) IS DISTINCT FROM (t.storage_path,t.storage_version)
    OR NOT convay_private.studio_library_actor_allowed(t.tenant_id,t.actor_id,l.document_id)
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

-- C06 server-owned confirmation. No client-supplied root, item or pin payload.
CREATE OR REPLACE FUNCTION convay_private.studio_validate_progression(p_tenant uuid,p_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE root jsonb:=p_data->'root'; meta jsonb:=root->'agenda_studio'; actor uuid:=convay_private.studio_require_maker(p_tenant); body_id text; conf text; row_data jsonb; k text; user_id text; html text; visible text;
BEGIN
 body_id:=NULLIF(root->>'governance_body_id','');conf:=root->>'confidentiality';
 FOREACH k IN ARRAY ARRAY['agenda_title','governance_body_id','committee','meeting_type','agenda_category','submitting_division','owner_user_id','presenter_user_id','purpose','priority','confidentiality'] LOOP
  IF NULLIF(convay_private.studio_js_trim(root->>k),'') IS NULL THEN RAISE EXCEPTION 'Required root field missing: %',k USING ERRCODE='22023'; END IF;
 END LOOP;
 IF root->>'owner_user_id'=root->>'presenter_user_id' THEN RAISE EXCEPTION 'Owner and presenter must be distinct' USING ERRCODE='22023'; END IF;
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
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_confirm_template(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_key text,p_template_revision int,p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; d jsonb; root jsonb; meta jsonb; actual text; rev bigint; l record; raw_root jsonb;
BEGIN
 v:=convay_private.studio_lock_draft(p_tenant,p_root,p_version,p_expected);
 IF p_key IS NULL OR p_key NOT IN ('classic_board','modern_corporate','formal_governance','compact_agenda') OR p_template_revision IS DISTINCT FROM 1 OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid template identity or SHA-256' USING ERRCODE='22023'; END IF;
 d:=convay_private.studio_read_draft(p_tenant,p_root,p_version);
 PERFORM convay_private.studio_validate_progression(p_tenant,d);
 FOR l IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,p_root,p_version,l.item_id,l.link_id);
 END LOOP;
 root:=d->'root';meta:=root->'agenda_studio'||jsonb_build_object('template_key',p_key,'template_revision',p_template_revision);
 IF meta->'business_version' IS DISTINCT FROM to_jsonb(p_version) THEN RAISE EXCEPTION 'Template business version mismatch' USING ERRCODE='23514'; END IF;
 actual:=convay_private.studio_content_hash(root,d->'items',meta,d->'links',d->'staged_attachments');
 IF actual<>p_hash THEN RAISE EXCEPTION 'Authoritative content SHA-256 does not match preview' USING ERRCODE='40001'; END IF;
 SELECT payload INTO raw_root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 meta:=raw_root->'agenda_studio'||jsonb_build_object('template_key',p_key,'template_revision',p_template_revision,'template_confirmed',true,'template_confirmed_sha256',actual,'template_confirmed_revision',(v.revision+1)::text);
 rev:=convay_private.studio_update_root_revision(p_tenant,p_root,p_version,raw_root||jsonb_build_object('agenda_studio',meta));
 IF rev<>v.revision+1 THEN RAISE EXCEPTION 'Confirmation revision mismatch' USING ERRCODE='40001'; END IF;
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version)||jsonb_build_object('content_sha256',actual,'template_confirmed_sha256',actual,'template_confirmed_revision',rev::text,'template_key',p_key,'template_revision',p_template_revision);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_validate_progression(uuid,jsonb),convay_private.studio_confirm_template(uuid,text,int,jsonb,text,int,text) FROM PUBLIC,anon,authenticated;

-- Phase 1 register for the authenticated maker's own active Studio drafts.
-- The response is a list projection; draft_read still authorizes the full tree.
CREATE FUNCTION convay_private.studio_list_active_drafts(p_tenant uuid,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 actor uuid:=convay_private.studio_require_maker(p_tenant);
 query text; page_size int; page_offset int; result jsonb;
BEGIN
 IF (p_args->>'query' IS NOT NULL AND jsonb_typeof(p_args->'query') IS DISTINCT FROM 'string')
 OR (p_args->>'limit' IS NOT NULL AND (jsonb_typeof(p_args->'limit') IS DISTINCT FROM 'number' OR p_args->>'limit' !~ '^[1-9][0-9]{0,2}$'))
 OR (p_args->>'offset' IS NOT NULL AND (jsonb_typeof(p_args->'offset') IS DISTINCT FROM 'number' OR p_args->>'offset' !~ '^(0|[1-9][0-9]{0,8})$'))
 THEN RAISE EXCEPTION 'Invalid draft register query' USING ERRCODE='22023'; END IF;
 query:=lower(convay_private.studio_js_trim(p_args->>'query'));
 page_size:=COALESCE((p_args->>'limit')::int,20);
 page_offset:=COALESCE((p_args->>'offset')::int,0);
 IF length(query)>180 OR page_size>100
 THEN RAISE EXCEPTION 'Invalid draft register page' USING ERRCODE='22023'; END IF;
 WITH scoped AS (
  SELECT v.root_id,v.version_no,v.revision::text AS revision,e.payload->>'agenda_title' AS title,
   e.payload->>'agenda_reference' AS reference,COALESCE(last_event.occurred_at,v.created_at) AS updated_at
  FROM convay_private.studio_versions v
  JOIN public.convay_entity_records e ON e.entity_key='bms.agenda' AND e.record_id=v.root_id AND e.tenant_id=v.tenant_id
  LEFT JOIN LATERAL (
   SELECT ev.occurred_at FROM convay_private.studio_events ev
   WHERE ev.tenant_id=v.tenant_id AND ev.root_id=v.root_id AND ev.version_no=v.version_no
   ORDER BY ev.occurred_at DESC LIMIT 1
  ) last_event ON true
  WHERE v.tenant_id=p_tenant AND v.created_by=actor AND v.state='Draft' AND v.archived_at IS NULL
   AND e.created_by=actor AND e.payload->>'studio_root_id'=v.root_id AND e.payload->>'id'=v.root_id
   AND e.payload->>'studio_version_no'=v.version_no::text AND e.payload->>'approval_status'='Draft'
   AND NULLIF(e.payload->>'parent_agenda_id','') IS NULL AND NULLIF(e.payload->>'archived_at','') IS NULL
   AND (query='' OR strpos(lower(e.payload->>'agenda_title'),query)>0 OR strpos(lower(e.payload->>'agenda_reference'),query)>0)
 ), page AS (
  SELECT * FROM scoped ORDER BY updated_at DESC,root_id COLLATE "C" LIMIT page_size OFFSET page_offset
 )
 SELECT jsonb_build_object(
  'total',(SELECT count(*) FROM scoped),'limit',page_size,'offset',page_offset,
  'rows',COALESCE((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('status','Draft') ORDER BY updated_at DESC,root_id COLLATE "C") FROM page p),'[]'::jsonb))
 INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_list_active_drafts(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Private candidate dispatcher. The trusted caller must resolve an active tenant from
-- authenticated server context; no public RPC, capability or transfer URL is enabled.
CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1_internal(p_tenant uuid,p_operation text,p_request jsonb,p_trusted_transfer boolean,p_storage_version text,p_stored_bytes bytea,p_office_proof jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid; req uuid; root text; ver int; exp jsonb; a jsonb; d jsonb; prior jsonb; v convay_private.studio_versions; op text:=p_operation; keys text[]; err text; code text; msg text; mutation boolean; original_op text;
BEGIN
 actor:=convay_private.studio_require_maker(p_tenant);
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','args','tenant_id'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 -- A tenant hint never grants authority; match only the already validated server scope.
 IF p_request ? 'tenant_id' AND p_request->'tenant_id' <> 'null'::jsonb
 AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Tenant context mismatch' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;a:=p_request->'args';root:=p_request->>'root_id';exp:=NULLIF(p_request->'expected_revision','null'::jsonb);
 IF root IS NOT NULL AND (jsonb_typeof(p_request->'root_id')<>'string' OR length(root) NOT BETWEEN 1 AND 180 OR root<>btrim(root)) THEN RAISE EXCEPTION 'Invalid root identity' USING ERRCODE='22023'; END IF;
 IF p_request->>'version_no' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'version_no')<>'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'Invalid version identity' USING ERRCODE='22023'; END IF;
  ver:=(p_request->>'version_no')::int;
 END IF;
 IF op IS NULL THEN RAISE EXCEPTION 'Operation required' USING ERRCODE='22023'; END IF;
 mutation:=op IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm');
 keys:=CASE op
 WHEN 'capabilities' THEN ARRAY[]::text[]
 WHEN 'result' THEN ARRAY['lookup_request_id','expected_operation','expected_version_no']
 WHEN 'setup_create' THEN ARRAY['title','to_user_ids','cc_user_ids']
 WHEN 'setup_update' THEN ARRAY['title','to_user_ids','cc_user_ids']
 WHEN 'draft_read' THEN ARRAY[]::text[]
 WHEN 'draft_list' THEN ARRAY['query','limit','offset']
 WHEN 'draft_save_batch' THEN ARRAY['items','cover']
 WHEN 'item_mutate' THEN ARRAY['action','source_id','target_parent_id','target_order','title','revisions']
 WHEN 'recipients_search' THEN ARRAY['query','body_id','confidentiality','kind','cursor']
 WHEN 'attachment_list_library' THEN ARRAY['query','cursor']
 WHEN 'attachment_reserve' THEN ARRAY['item_id','file_name','mime_type','bytes','sha256']
 WHEN 'attachment_complete' THEN ARRAY['item_id','upload_id','file_name','mime_type','bytes','sha256','storage_path']
 WHEN 'attachment_link' THEN ARRAY['item_id','origin','upload_id','document_id','document_version_id']
 WHEN 'attachment_unlink' THEN ARRAY['item_id','link_id']
 WHEN 'attachment_read' THEN ARRAY['item_id','link_id']
 WHEN 'template_confirm' THEN ARRAY['template_key','template_revision','content_sha256']
 ELSE NULL END;
 IF keys IS NULL THEN RAISE EXCEPTION 'Operation outside Phase 1' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(a) k WHERE NOT(k=ANY(keys))) THEN RAISE EXCEPTION 'Unknown operation argument' USING ERRCODE='22023'; END IF;
 -- Evidence is an internal argument, never accepted inside the wire envelope.
 IF p_trusted_transfer IS NOT TRUE AND (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='42501';
 END IF;
 IF (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) AND NOT (op='attachment_complete' OR (op='attachment_link' AND a->>'origin'='library')) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='22023';
 END IF;
 IF op='result' THEN
  original_op:=a->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')
  OR a->>'lookup_request_id' IS DISTINCT FROM req::text OR exp IS NOT NULL
  OR ((root IS NULL OR ver IS NULL) AND NOT(original_op='setup_create' AND root IS NULL AND ver IS NULL)) THEN RAISE EXCEPTION 'Exact original request scope required' USING ERRCODE='22023'; END IF;
  IF a ? 'expected_version_no' AND (jsonb_typeof(a->'expected_version_no') IS DISTINCT FROM 'number' OR a->>'expected_version_no' IS DISTINCT FROM ver::text) THEN RAISE EXCEPTION 'Lookup version mismatch' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_lookup_receipt(p_tenant,original_op,req,root,ver);
  IF d->>'code'='UNKNOWN_COMMIT' THEN RETURN d||jsonb_build_object('operation',original_op,'root_id',root,'version_no',ver,'tenant_id',p_tenant,'actor_id',actor,'outcome','unknown','status','unknown'); END IF;
  -- Preserve stored receipt and business state; expose explicit terminal lookup status only on the read adapter.
  IF d->'ok'='true'::jsonb AND d->'committed'='true'::jsonb AND d->>'outcome'='committed' AND d->>'status'='Draft' THEN
   RETURN d||jsonb_build_object('status','committed','draft_status',d->'status');
  END IF;
  -- A definitive rejection must be identical to the original stored failure.
  -- Never turn malformed or unresolved evidence into a terminal outcome.
  RETURN d;
 END IF;
 IF op IN ('capabilities','setup_create') THEN
  IF root IS NOT NULL OR ver IS NOT NULL OR exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected create or capability scope' USING ERRCODE='22023'; END IF;
 ELSIF op IN ('recipients_search','attachment_list_library','draft_list') AND root IS NULL AND ver IS NULL THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
 ELSE
  -- The current React client uses a null version for a fresh working-draft read.
  -- Resolve only the unique active draft owned by this authorized actor. No
  -- historical/latest fallback and no relaxation of mutation/receipt scope.
  IF op='draft_read' AND root IS NOT NULL AND ver IS NULL THEN
   SELECT min(version_no) INTO ver FROM convay_private.studio_versions
    WHERE tenant_id=p_tenant AND root_id=root AND created_by=actor AND state='Draft' AND archived_at IS NULL
    HAVING count(*)=1;
   IF ver IS NULL THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
  END IF;
  IF root IS NULL OR ver IS NULL THEN RAISE EXCEPTION 'Exact draft scope required' USING ERRCODE='22023'; END IF;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
 END IF;
 IF NOT mutation THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
  CASE op
   WHEN 'capabilities' THEN d:=jsonb_build_object('enabled',false,'operations','[]'::jsonb,'reason','Candidate not activated');
   WHEN 'draft_read' THEN d:=convay_private.studio_read_draft(p_tenant,root,ver);
   WHEN 'draft_list' THEN d:=convay_private.studio_list_active_drafts(p_tenant,a);
   WHEN 'recipients_search' THEN d:=convay_private.studio_search_recipients(p_tenant,a->>'body_id',a->>'confidentiality',a->>'kind',a->>'query',NULLIF(a->>'cursor','')::uuid);
   WHEN 'attachment_list_library' THEN d:=convay_private.studio_list_library(p_tenant,a->>'query',a->>'cursor');
   WHEN 'attachment_read' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    d:=convay_private.studio_attachment_object(p_tenant,root,ver,a->>'item_id',(a->>'link_id')::uuid);
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  RETURN jsonb_build_object('ok',true,'tenant_id',p_tenant,'actor_id',actor,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'status',v.state,'server_time',statement_timestamp(),'data',d);
 END IF;
 IF op<>'setup_create' THEN PERFORM convay_private.studio_parse_revision(exp); END IF;
 prior:=convay_private.studio_request_replay(p_tenant,op,req,p_request,root,ver);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 BEGIN
  IF op<>'setup_create' THEN v:=convay_private.studio_lock_draft(p_tenant,root,ver,exp); END IF;
  CASE op
   WHEN 'setup_create' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_create_draft(p_tenant,a->>'title',a->'to_user_ids',a->'cc_user_ids');root:=d->'root'->>'id';ver:=1;
   WHEN 'setup_update' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_setup_update(p_tenant,root,ver,exp,a->>'title',a->'to_user_ids',a->'cc_user_ids');
   WHEN 'draft_save_batch' THEN d:=convay_private.studio_save_batch(p_tenant,root,ver,exp,a->'items',a->'cover');
   WHEN 'item_mutate' THEN d:=convay_private.studio_apply_hierarchy(p_tenant,root,ver,exp,a);
   WHEN 'attachment_unlink' THEN d:=convay_private.studio_unlink_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'link_id')::uuid);
   WHEN 'attachment_reserve' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    IF jsonb_typeof(a->'bytes') IS DISTINCT FROM 'number' OR a->>'bytes' !~ '^[1-9][0-9]{0,7}$' THEN RAISE EXCEPTION 'Invalid attachment size' USING ERRCODE='22023'; END IF;
    -- Store only the reservation identity, not the provider path or bearer token.
    d:=convay_private.studio_reserve_attachment(p_tenant,root,ver,exp,a->>'item_id',a->>'file_name',a->>'mime_type',(a->>'bytes')::bigint,a->>'sha256')-'storage_path';
   WHEN 'attachment_complete' THEN
    IF p_trusted_transfer IS NOT TRUE OR p_storage_version IS NULL OR p_stored_bytes IS NULL THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    -- Optional wire metadata is a correlation check, never evidence of provider content.
    IF (a ? 'file_name' OR a ? 'mime_type' OR a ? 'bytes' OR a ? 'sha256' OR a ? 'storage_path') AND NOT EXISTS(
     SELECT 1 FROM convay_private.studio_uploads u WHERE u.tenant_id=p_tenant AND u.root_id=root AND u.version_no=ver AND u.upload_id=(a->>'upload_id')::uuid AND u.reserved_item_id=a->>'item_id' AND u.creator_id=actor
     AND (NOT a ? 'file_name' OR a->>'file_name'=u.file_name)
     AND (NOT a ? 'mime_type' OR a->>'mime_type'=u.mime_type)
     AND (NOT a ? 'bytes' OR (jsonb_typeof(a->'bytes')='number' AND a->>'bytes'=u.bytes::text))
     AND (NOT a ? 'sha256' OR a->>'sha256'=u.sha256)
     AND (NOT a ? 'storage_path' OR a->>'storage_path' IN ('',u.storage_path))
     ) THEN RAISE EXCEPTION 'Reservation metadata mismatch' USING ERRCODE='23514'; END IF;
    d:=convay_private.studio_complete_stored_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid,p_storage_version,p_stored_bytes,p_office_proof);
   WHEN 'attachment_link' THEN
    IF a->>'origin'='staged' AND NOT (a ? 'document_id' OR a ? 'document_version_id') THEN
     d:=convay_private.studio_link_staged_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid);
    ELSIF a->>'origin'='library' AND NOT a ? 'upload_id' AND p_trusted_transfer IS TRUE AND p_storage_version IS NOT NULL AND p_stored_bytes IS NOT NULL THEN
     d:=convay_private.studio_link_library_stored(p_tenant,root,ver,exp,a->>'item_id',a->>'document_id',a->>'document_version_id',p_storage_version,p_stored_bytes,p_office_proof);
    ELSE RAISE EXCEPTION 'Certified Library byte transport required' USING ERRCODE='23503'; END IF;
   WHEN 'template_confirm' THEN
    IF jsonb_typeof(a->'template_revision') IS DISTINCT FROM 'number' OR a->>'template_revision' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'Invalid template revision' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_confirm_template(p_tenant,root,ver,exp,a->>'template_key',1,a->>'content_sha256');
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
  RETURN convay_private.studio_store_receipt(p_tenant,op,req,p_request,root,ver,v.revision,d);
 EXCEPTION WHEN SQLSTATE '22023' OR SQLSTATE '22P02' OR SQLSTATE '40001' OR SQLSTATE '23503' OR SQLSTATE '23514' OR SQLSTATE '23505' OR SQLSTATE '42501' THEN
  GET STACKED DIAGNOSTICS err=RETURNED_SQLSTATE;
  IF op='setup_create' THEN root:=NULL;ver:=NULL;v:=NULL; END IF;
  code:=CASE err WHEN '40001' THEN 'CONFLICT' WHEN '23503' THEN 'DEPENDENCY_UNAVAILABLE' WHEN '42501' THEN 'FORBIDDEN' WHEN '23514' THEN 'INVALID_STATE' WHEN '23505' THEN 'CONFLICT' ELSE 'VALIDATION' END;
  msg:=CASE code WHEN 'CONFLICT' THEN 'Draft revision conflict' WHEN 'DEPENDENCY_UNAVAILABLE' THEN 'Required dependency unavailable' WHEN 'FORBIDDEN' THEN 'Operation not permitted' WHEN 'INVALID_STATE' THEN 'Operation is not valid for the current draft state' ELSE 'Invalid operation input' END;
  d:=jsonb_build_object('ok',false,'committed',false,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'tenant_id',p_tenant,'actor_id',actor,'code',code,'message',msg,'status','rejected','retryable',code IN ('CONFLICT','DEPENDENCY_UNAVAILABLE'),'outcome','definitive_noncommit','server_time',statement_timestamp());
  INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result)
  VALUES(p_tenant,actor,op,req,root,ver,encode(sha256(convert_to(p_request::text,'UTF8')),'hex'),d);
  RETURN d;
 END;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_phase1_internal(uuid,text,jsonb,boolean,text,bytea,jsonb) FROM PUBLIC,anon,authenticated;
-- Preserve the existing private dispatcher, without transfer authority.
CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.studio_dispatch_phase1_internal(p_tenant,p_operation,p_request,false,NULL,NULL,NULL)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_phase1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
-- Trusted server integration boundary only; no grants, public RPC or activation.
-- A future approved gateway must authenticate the real actor, resolve tenant scope,
-- obtain stored bytes and provider version independently, and separately issue tickets.
-- OOXML is rejected unless exact trusted private verifier evidence accompanies the bytes.
CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1_transfer(p_tenant uuid,p_operation text,p_request jsonb,p_storage_version text,p_stored_bytes bytea,p_office_proof jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.studio_dispatch_phase1_internal(p_tenant,p_operation,p_request,true,p_storage_version,p_stored_bytes,p_office_proof)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_phase1_transfer(uuid,text,jsonb,text,bytea,jsonb) FROM PUBLIC,anon,authenticated;

-- A09 narrow authenticated candidate boundary. Installation is deliberately
-- disabled, until the existing company activation, generic bypass protection,
-- exact gateway and full integrated release gates are certified.
-- No tenant/provider activation or existing schema/RLS/trigger replacement.
CREATE TABLE convay_private.studio_runtime_contract (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 phase1_enabled boolean NOT NULL DEFAULT false,
 CHECK(singleton)
);
INSERT INTO convay_private.studio_runtime_contract(singleton) VALUES(true);
ALTER TABLE convay_private.studio_runtime_contract ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_runtime_contract FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_resolve_tenant_context(p_operation text,p_request jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); hint uuid; result uuid; candidates uuid[];
DECLARE requested_root text; ver int; req uuid; orig_op text;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.user_id=actor AND p.account_status='active') THEN
  RAISE EXCEPTION 'Active authenticated account required' USING ERRCODE='42501';
 END IF;
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR p_operation IS NULL THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 IF p_request ? 'tenant_id' AND p_request->'tenant_id'<>'null'::jsonb THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
   RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023';
  END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 IF p_request->>'root_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
   OR (p_request->>'version_no' IS NULL AND p_operation IS DISTINCT FROM 'draft_read')
   OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$')) THEN
   RAISE EXCEPTION 'Exact root and version required' USING ERRCODE='22023';
  END IF;
  requested_root:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
  SELECT array_agg(v.tenant_id) INTO candidates FROM convay_private.studio_versions v
   WHERE v.root_id=requested_root AND v.created_by=actor AND (hint IS NULL OR v.tenant_id=hint)
   AND (v.version_no=ver OR (ver IS NULL AND p_operation='draft_read' AND v.state='Draft' AND v.archived_at IS NULL))
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_submit');
 ELSE
  SELECT array_agg(m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
   WHERE m.user_id=actor AND (hint IS NULL OR m.tenant_id=hint)
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_submit');
  -- Before root assignment, an exact result lookup can resolve an unambiguous
  -- original receipt for the current actor. It never selects another user's scope.
  IF cardinality(candidates)>1 AND p_operation='result'
   AND p_request->>'request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   AND p_request->'args'->>'expected_operation'='setup_create'
   AND p_request->'args'->>'lookup_request_id'=p_request->>'request_id' THEN
   req:=(p_request->>'request_id')::uuid;orig_op:='setup_create';
   SELECT array_agg(r.tenant_id) INTO candidates FROM convay_private.studio_requests r
    WHERE r.tenant_id=ANY(candidates) AND r.actor_id=actor AND r.operation=orig_op AND r.request_id=req;
  END IF;
 END IF;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company context required' USING ERRCODE='42501'; END IF;
 result:=candidates[1];
 PERFORM convay_private.studio_require_maker(result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_tenant_context(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Capability declaration is an executable registry, not proof of production activation.
-- Do not advertise the C05 set until the gateway is fully wired, reviewed and certified.
CREATE FUNCTION convay_private.studio_capability_registry() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object('contract_revision','v2.0','enabled',c.phase1_enabled,
  'operations',CASE WHEN c.phase1_enabled THEN '["capabilities","result","setup_create","setup_update","draft_read","draft_list","draft_save_batch","item_mutate","recipients_search","template_confirm"]'::jsonb ELSE '[]'::jsonb END,
  'private_upload_staging',false,'template_hash_confirmation',c.phase1_enabled,
  'trusted_storage_origins','[]'::jsonb,'signed_url_requires_expiry',true,
  'reason',CASE WHEN c.phase1_enabled THEN 'Private attachment transfer not activated' ELSE 'Phase 1 candidate not activated' END)
 FROM convay_private.studio_runtime_contract c WHERE c.singleton
$$;
REVOKE ALL ON FUNCTION convay_private.studio_capability_registry() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb;
BEGIN
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();
 IF cap IS NULL THEN RAISE EXCEPTION 'Studio contract unavailable' USING ERRCODE='23503'; END IF;
 IF p_operation='capabilities' THEN
  out:=convay_private.studio_dispatch_phase1(t,p_operation,p_request);
  RETURN out||jsonb_build_object('data',cap);
 END IF;
 -- Receipt lookup stays authorized during pause; never hide a committed outcome.
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request); END IF;
 IF cap->>'enabled'<>'true' OR NOT (cap->'operations' ? p_operation) THEN
  RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';
 END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Exact frozen A09 RPC signature. Private definer checks the real session and
-- current active membership; the exposed wrapper has no direct table privilege.
CREATE FUNCTION public.convay_agenda_studio(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 -- The immutable internal receipt retains business state (Draft etc.).
 -- The transport status must describe the commit, not business state:
 -- the current React transport correctly treats a non-commit status as
 -- an ambiguous outcome. Never normalize a rejected/unknown result.
 WITH response AS MATERIALIZED (
  SELECT convay_private.studio_authenticated_entry(p_operation,p_request) AS body
 )
 SELECT CASE WHEN body->'ok'='true'::jsonb AND body->'committed'='true'::jsonb
  AND body->>'outcome'='committed' AND body->>'status'='Draft'
  AND body->>'operation' IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')
  AND (p_operation=body->>'operation' OR (p_operation='result'
   AND p_request->'args'->>'expected_operation'=body->>'operation'
   AND p_request->'args'->>'lookup_request_id'=body->>'request_id'
   AND p_request->>'request_id'=body->>'request_id'))
 THEN body||jsonb_build_object('status','committed','draft_status',body->'status')
 ELSE body END FROM response
$$;
REVOKE ALL ON FUNCTION public.convay_agenda_studio(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Schema USAGE is already part of the current guarded public wrapper pattern.
-- Never grant it on an exposed schema or add default private grants.
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.convay_agenda_studio(text,jsonb) TO authenticated;

-- Proposed Agenda-specific activation integration. No production activation
-- or global tenant ownership activation. Install only in disposable full-source
-- replay until existing company owner, security/recovery and release gates pass.
CREATE TABLE convay_private.studio_tenant_activation (
 tenant_id uuid PRIMARY KEY REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 enabled boolean NOT NULL DEFAULT false
);
ALTER TABLE convay_private.studio_tenant_activation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_tenant_activation FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_tenant_enabled(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract c
 JOIN convay_private.studio_tenant_activation a ON a.tenant_id=p_tenant AND a.enabled
 JOIN convay_private.tenants t ON t.id=a.tenant_id AND t.lifecycle_state='active'
 WHERE c.singleton AND c.phase1_enabled)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_tenant_enabled(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- This is the existing ownership guard's scoped activation branch, NOT a
-- disabled trigger, role bypass or permission granted to ordinary registry writes.
-- The original rejection remains for every other tenant-owned INSERT and for
-- all tenant reassignment. The later Studio registry trigger still consumes
-- the exact private write authority; both guards must pass.
CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;

-- Studio reads must go through the exact actor/tenant/version RPC, not through
-- the legacy broad registry SELECT. Other registry rows remain unchanged.
CREATE POLICY convay_studio_private_registry_read ON public.convay_entity_records
 AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (entity_key='bms.agenda' AND (payload ? 'studio_root_id' OR payload ? 'studio_version_no')));

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean;
BEGIN
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();
 IF cap IS NULL THEN RAISE EXCEPTION 'Studio contract unavailable' USING ERRCODE='23503'; END IF;
 enabled:=convay_private.studio_tenant_enabled(t);
 IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
 IF p_operation='capabilities' THEN
  out:=convay_private.studio_dispatch_phase1(t,p_operation,p_request);
  RETURN out||jsonb_build_object('data',cap);
 END IF;
 -- Original committed receipts remain recoverable under current authorization.
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request); END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503'; END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
$convay_package_check$,'UTF8')),'hex') <> 'a4875a06185056dc2310ee0760dee87e783dc9ebfc2d902a0892160eca878a6f' THEN RAISE EXCEPTION 'Release package checksum mismatch'; END IF; IF to_regclass('convay_private.studio_runtime_contract') IS NOT NULL OR EXISTS(SELECT 1 FROM convay_private.tenants) OR EXISTS(SELECT 1 FROM public.convay_entity_records WHERE tenant_id IS NOT NULL OR payload ? 'studio_root_id' OR payload ? 'studio_version_no') OR encode(sha256(convert_to(pg_get_functiondef('convay_private.deny_unactivated_tenant_claim()'::regprocedure),'UTF8')),'hex') <> 'a51c804b5140981c2e383183c2074c75bc759e9bc8b49ae8237e60093b07ed09' THEN RAISE EXCEPTION 'Production baseline changed'; END IF; END $pre$;
CREATE OR REPLACE FUNCTION convay_private.studio_tree_valid(p_root text,p_nodes jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 WITH RECURSIVE nodes AS (
   SELECT e->>'id' id, e->>'parent' parent, e->'order' ord,
     CASE WHEN jsonb_typeof(e->'order')='number' AND e->>'order' ~ '^[0-9]{1,9}$'
          THEN (e->>'order')::int END AS pos,
     jsonb_typeof(e)='object' AND jsonb_typeof(e->'id')='string' AND length(e->>'id') BETWEEN 1 AND 180
       AND (e ? 'parent') AND jsonb_typeof(e->'parent') IN ('string','null') AS shape
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_nodes)='array' THEN p_nodes ELSE '[]'::jsonb END) e
 ), walk AS (
   SELECT id,1 depth,ARRAY[id] path FROM nodes WHERE id=p_root AND parent IS NULL
   UNION ALL
   SELECT n.id,w.depth+1,w.path||n.id FROM walk w JOIN nodes n ON n.parent=w.id
     WHERE w.depth<3 AND NOT n.id=ANY(w.path)
 ), siblings AS (
   SELECT parent,count(*) n,count(DISTINCT pos) distinct_n,min(pos) lo,max(pos) hi
   FROM nodes WHERE parent IS NOT NULL GROUP BY parent
 )
 SELECT COALESCE(jsonb_typeof(p_nodes)='array' AND length(p_root) BETWEEN 1 AND 180
 AND (SELECT count(*) FROM nodes)>0
 AND (SELECT count(*) FROM nodes WHERE id=p_root AND parent IS NULL)=1
 AND NOT EXISTS(SELECT 1 FROM nodes WHERE shape IS NOT TRUE OR (id<>p_root AND (parent IS NULL OR pos IS NULL)))
 AND (SELECT count(*) FROM nodes)=(SELECT count(DISTINCT id) FROM nodes)
 AND (SELECT count(*) FROM nodes)=(SELECT count(DISTINCT id) FROM walk)
 AND NOT EXISTS(SELECT 1 FROM siblings WHERE distinct_n<>n OR lo<>1 OR hi<>n),false)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_tree_valid(text,jsonb) FROM PUBLIC,anon,authenticated;

-- Frozen A03/A04, C02 validation. Internal helpers, no application grants.
-- A draft may remain incomplete. Validating a patch never confers progression readiness.
CREATE OR REPLACE FUNCTION convay_private.studio_parse_revision(p_value jsonb)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v text;
BEGIN
 IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Expected revision must be a decimal string' USING ERRCODE='22023'; END IF;
 v:=p_value#>>'{}';
 IF v !~ '^[1-9][0-9]{0,18}$' THEN RAISE EXCEPTION 'Invalid expected revision' USING ERRCODE='22023'; END IF;
 IF v::numeric>9223372036854775807::numeric THEN RAISE EXCEPTION 'Invalid expected revision' USING ERRCODE='22023'; END IF;
 RETURN v::bigint;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_confidentiality_rank(p_value text)
RETURNS integer LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE p_value WHEN 'Public' THEN 1 WHEN 'Internal' THEN 2 WHEN 'Confidential' THEN 3 WHEN 'Strictly Confidential' THEN 4 WHEN 'Restricted' THEN 4 END
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_cover(p_cover jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; v jsonb; t text; o jsonb:='{}';
BEGIN
 IF jsonb_typeof(p_cover) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid cover' USING ERRCODE='22023'; END IF;
 FOR k,v IN SELECT key,value FROM jsonb_each(p_cover) LOOP
  IF k NOT IN ('subject','message') OR jsonb_typeof(v) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid cover field' USING ERRCODE='22023'; END IF;
  t:=btrim(v#>>'{}', E' \t\r\n');
  IF length(t)>(CASE WHEN k='subject' THEN 180 ELSE 4000 END) THEN RAISE EXCEPTION 'Cover field is too long' USING ERRCODE='22023'; END IF;
  o:=o||jsonb_build_object(k,t);
 END LOOP;
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_field_patch(p_patch jsonb,p_level integer,p_root_confidentiality text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; v jsonb; t text; n integer; d date; o jsonb:='{}';
BEGIN
 IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_level IS NULL OR p_level NOT BETWEEN 1 AND 3 THEN
  RAISE EXCEPTION 'Invalid field patch' USING ERRCODE='22023';
 END IF;
 FOR k,v IN SELECT key,value FROM jsonb_each(p_patch) LOOP
  IF k NOT IN ('agenda_title','governance_body_id','meeting_type','agenda_category','submitting_division',
      'owner_user_id','presenter_user_id','purpose','priority','confidentiality','estimated_duration',
      'preferred_meeting_date','voting_required','proposed_decision','financial_impact','description','background_summary') THEN
   RAISE EXCEPTION 'Read-only or unknown agenda field' USING ERRCODE='22023';
  END IF;
  IF p_level<>1 AND k IN ('governance_body_id','meeting_type','submitting_division','owner_user_id') THEN
   RAISE EXCEPTION 'Field belongs to root' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(v)='null' AND k IN ('preferred_meeting_date','owner_user_id','presenter_user_id','governance_body_id','estimated_duration') THEN
   t:='';
  ELSIF jsonb_typeof(v)='number' AND k='estimated_duration' THEN
   t:=v#>>'{}';
  ELSIF jsonb_typeof(v)='string' THEN
   t:=btrim(v#>>'{}', E' \t\r\n');
  ELSE
   RAISE EXCEPTION 'Invalid agenda field type' USING ERRCODE='22023';
  END IF;
  CASE k
   WHEN 'agenda_title' THEN
    IF length(t) NOT BETWEEN 1 AND 250 OR t ~ '[<>]' THEN RAISE EXCEPTION 'Title must be plain text, 1 to 250 characters' USING ERRCODE='22023'; END IF;
   WHEN 'submitting_division' THEN
    IF length(t)>250 OR t ~ '[<>]' THEN RAISE EXCEPTION 'Invalid division text' USING ERRCODE='22023'; END IF;
   WHEN 'governance_body_id' THEN
    IF length(t)>180 THEN RAISE EXCEPTION 'Invalid governance body identity' USING ERRCODE='22023'; END IF;
   WHEN 'owner_user_id','presenter_user_id' THEN
    IF t<>'' THEN
     IF t !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid user identity' USING ERRCODE='22023'; END IF;
     t:=(t::uuid)::text;
    END IF;
   WHEN 'meeting_type' THEN
    IF t NOT IN ('','Regular','Special','Emergency','Annual','Extraordinary') THEN RAISE EXCEPTION 'Invalid meeting type' USING ERRCODE='22023'; END IF;
   WHEN 'agenda_category' THEN
    IF t NOT IN ('','Governance','Financial','Compliance','Operational','Strategic','Regulatory','Human Resources','Technology','Risk Management') THEN RAISE EXCEPTION 'Invalid category' USING ERRCODE='22023'; END IF;
   WHEN 'purpose' THEN
    IF t NOT IN ('','For Information','For Discussion','For Review','For Approval','For Decision') THEN RAISE EXCEPTION 'Invalid agenda purpose' USING ERRCODE='22023'; END IF;
   WHEN 'priority' THEN
    IF t NOT IN ('High','Normal','Low') THEN RAISE EXCEPTION 'Invalid priority' USING ERRCODE='22023'; END IF;
   WHEN 'confidentiality' THEN
    IF t='Restricted' THEN t:='Strictly Confidential'; END IF;
    IF convay_private.studio_confidentiality_rank(t) IS NULL OR
       (p_level<>1 AND (convay_private.studio_confidentiality_rank(p_root_confidentiality) IS NULL OR
        convay_private.studio_confidentiality_rank(t)<convay_private.studio_confidentiality_rank(p_root_confidentiality))) THEN
       RAISE EXCEPTION 'Invalid confidentiality or lower than root restriction' USING ERRCODE='22023';
    END IF;
   WHEN 'estimated_duration' THEN
    IF t<>'' THEN
     IF t !~ '^[1-9][0-9]{0,2}( min)?$' THEN RAISE EXCEPTION 'Duration must be whole minutes' USING ERRCODE='22023'; END IF;
     n:=split_part(t,' ',1)::int;
     IF n NOT BETWEEN 1 AND 480 THEN RAISE EXCEPTION 'Duration must be 1 to 480 minutes' USING ERRCODE='22023'; END IF;
     t:=n::text||' min';
    END IF;
   WHEN 'preferred_meeting_date' THEN
    IF t<>'' THEN
     IF t !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR left(t,4)='0000' THEN RAISE EXCEPTION 'Invalid preferred date' USING ERRCODE='22023'; END IF;
     BEGIN d:=t::date; EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'Invalid calendar date' USING ERRCODE='22023'; END;
     IF to_char(d,'YYYY-MM-DD')<>t THEN RAISE EXCEPTION 'Invalid preferred date' USING ERRCODE='22023'; END IF;
    END IF;
   WHEN 'voting_required' THEN
    IF t NOT IN ('Yes','No') THEN RAISE EXCEPTION 'Voting must be Yes or No' USING ERRCODE='22023'; END IF;
   WHEN 'proposed_decision','financial_impact','background_summary' THEN
    IF length(t)>4000 THEN RAISE EXCEPTION 'Agenda text exceeds 4,000 characters' USING ERRCODE='22023'; END IF;
   WHEN 'description' THEN
    IF length(t)>100000 THEN RAISE EXCEPTION 'Description exceeds 100,000 characters' USING ERRCODE='22023'; END IF;
    -- Rich text must be passed through the approved server HTML sanitizer before persistence.
    -- This helper validates shape/size only. Do NOT treat this result as XSS-safe HTML.
   ELSE RAISE EXCEPTION 'Unsupported field' USING ERRCODE='22023';
  END CASE;
  o:=o||jsonb_build_object(k,t);
 END LOOP;
 RETURN o;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_parse_revision(jsonb),convay_private.studio_confidentiality_rank(text),convay_private.studio_validate_cover(jsonb),convay_private.studio_validate_field_patch(jsonb,integer,text) FROM PUBLIC,anon,authenticated;
-- Governance/owner/presenter identity is not established by syntactic validation.
-- A C02 write must validate these against the effective tenant/body directory after locking;
-- it must derive committee label from the selected authorized body and reject unverified HTML.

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

-- Server-side fail-closed sanitizer for the existing TipTap StarterKit/Underline/Link markup.
-- No raw attributes, scripts, inline styles, SVG, embedded objects or event handlers pass.
-- Unknown markup is rejected rather than silently dropping user content.
CREATE OR REPLACE FUNCTION convay_private.studio_sanitize_rich_text(p_html text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 m text[]; token text; tag text; rest text; a text[]; key text; val text;
 attrs jsonb; stack text[]:=ARRAY[]::text[]; out_html text:=''; consumed int:=0;
 href text; target text; n int;
 allowed text[]:=ARRAY['p','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','strong','em','s','u','code','pre','a','b','i'];
BEGIN
 IF p_html IS NULL OR length(p_html)>100000 THEN RAISE EXCEPTION 'Invalid description size' USING ERRCODE='22023'; END IF;
 FOR m IN SELECT regexp_matches(p_html,'(<[^<>]*>|[^<]+|<)','g') LOOP
  token:=m[1]; consumed:=consumed+length(token);
  IF left(token,1)<>'<' THEN
    out_html:=out_html||token; CONTINUE;
  END IF;
  IF token IN ('<br>','<br/>','<br />','<hr>','<hr/>','<hr />') THEN
    out_html:=out_html||CASE WHEN left(token,3)='<br' THEN '<br>' ELSE '<hr>' END;
    CONTINUE;
  END IF;
  a:=regexp_match(token,'^</([a-z][a-z0-9]*)>$');
  IF a IS NOT NULL THEN
    n:=cardinality(stack);
    IF n=0 OR stack[n]<>a[1] THEN RAISE EXCEPTION 'Invalid rich text tag nesting' USING ERRCODE='22023'; END IF;
    stack:=COALESCE(stack[1:n-1],ARRAY[]::text[]);
    out_html:=out_html||token; CONTINUE;
  END IF;
  a:=regexp_match(token,'^<([a-z][a-z0-9]*)([^<>]*)>$');
  IF a IS NULL OR NOT a[1]=ANY(allowed) THEN
    RAISE EXCEPTION 'Unsupported or unsafe rich text tag' USING ERRCODE='22023';
  END IF;
  tag:=a[1];rest:=a[2];attrs:='{}'::jsonb;
  WHILE rest<>'' LOOP
    -- Only syntactically complete double-quoted attributes, one occurrence of each.
    a:=regexp_match(rest,'^[[:space:]]+([a-z][a-z0-9_-]*)="([^"<>]*)"');
    IF a IS NULL THEN RAISE EXCEPTION 'Invalid rich text attribute' USING ERRCODE='22023'; END IF;
    key:=a[1];val:=a[2];
    IF attrs ? key OR val ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid or duplicate rich text attribute' USING ERRCODE='22023'; END IF;
    attrs:=attrs||jsonb_build_object(key,val);
    -- Consume the exact matched prefix, not a reconstructed/decoded value.
    rest:=regexp_replace(rest,'^[[:space:]]+[a-z][a-z0-9_-]*="[^"<>]*"','');
  END LOOP;
  IF tag='a' THEN
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(attrs) k WHERE k NOT IN ('href','target','rel','class')) OR
       (attrs ? 'class' AND attrs->>'class'<>'') OR 'a'=ANY(stack) THEN
      RAISE EXCEPTION 'Unsupported link attributes' USING ERRCODE='22023';
    END IF;
    href:=attrs->>'href';target:=COALESCE(attrs->>'target','_blank');
    IF href IS NULL OR href !~* '^(https?://|mailto:|tel:)[^[:space:]<>"\\]+$' OR target NOT IN ('_blank','_self') THEN
      RAISE EXCEPTION 'Unsafe or unsupported link destination' USING ERRCODE='22023';
    END IF;
    out_html:=out_html||'<a href="'||href||'" target="'||target||'" rel="noopener noreferrer nofollow">';
  ELSIF tag='ol' THEN
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(attrs) k WHERE k<>'start') OR
       (attrs ? 'start' AND attrs->>'start' !~ '^[1-9][0-9]{0,8}$') THEN
      RAISE EXCEPTION 'Invalid ordered-list attributes' USING ERRCODE='22023';
    END IF;
    out_html:=out_html||CASE WHEN attrs ? 'start' THEN '<ol start="'||(attrs->>'start')||'">' ELSE '<ol>' END;
  ELSE
    IF attrs<>'{}'::jsonb THEN RAISE EXCEPTION 'Unexpected rich text attributes' USING ERRCODE='22023'; END IF;
    out_html:=out_html||'<'||tag||'>';
  END IF;
  stack:=array_append(stack,tag);
 END LOOP;
 IF consumed<>length(p_html) OR cardinality(stack)<>0 OR length(out_html)>100000 THEN
   RAISE EXCEPTION 'Incomplete or oversized rich text document' USING ERRCODE='22023';
 END IF;
 RETURN out_html;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_sanitize_rich_text(text) FROM PUBLIC,anon,authenticated;

-- C04 internal eligibility. No public grant or implicit Super Admin bypass.
-- Use the canonical bms.governance_memberships UUID identity contract from the
-- authoritative template runtime and lifecycle source. Never infer legacy names.
-- If its registry is not deployed/populated, body-scoped access fails closed.
CREATE OR REPLACE FUNCTION convay_private.studio_user_has_grant(p_tenant uuid,p_user uuid,p_permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS (
  SELECT 1 FROM convay_private.tenant_memberships m
  JOIN convay_private.tenants t ON t.id=m.tenant_id
  JOIN public.user_profiles u ON u.user_id=m.user_id
  JOIN public.convay_user_roles ur ON ur.user_id=u.user_id
  JOIN public.convay_roles r ON r.id=ur.role_id
  JOIN public.convay_role_permissions rp ON rp.role_id=r.id
  JOIN public.convay_permissions p ON p.id=rp.permission_id
  WHERE m.tenant_id=p_tenant AND m.user_id=p_user AND m.membership_state='active'
    AND m.revoked_at IS NULL AND m.revision>0 AND t.lifecycle_state='active'
    AND u.account_status='active' AND r.status='Active' AND p.status='Active' AND p.id=p_permission
 )
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_require_maker(p_tenant uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_actor uuid:=auth.uid();
BEGIN
 IF v_actor IS NULL OR p_tenant IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,v_actor,'agd_view')
  OR NOT convay_private.studio_user_has_grant(p_tenant,v_actor,'agd_submit') THEN
   RAISE EXCEPTION 'Current maker and active company membership required' USING ERRCODE='42501';
 END IF;
 RETURN v_actor;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_membership_date(p_value text) RETURNS date
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE d date;
BEGIN
 IF p_value IS NULL OR p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN NULL; END IF;
 BEGIN d:=p_value::date; EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RETURN NULL; END;
 IF to_char(d,'YYYY-MM-DD')<>p_value THEN RETURN NULL; END IF;
 RETURN d;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_membership_date(text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION convay_private.studio_recipient_eligible(
 p_tenant uuid,p_actor uuid,p_user uuid,p_body text,p_confidentiality text,p_kind text
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE b jsonb;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('to','cc') OR p_user IS NULL OR
    NOT convay_private.studio_user_has_grant(p_tenant,p_user,CASE WHEN p_kind='to' THEN 'agd_approve' ELSE 'agd_view' END) THEN RETURN false; END IF;
 IF p_kind='to' AND p_user=p_actor AND NOT EXISTS(
    SELECT 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=p_tenant AND m.user_id=p_actor
     AND m.membership_role='tenant_admin' AND m.membership_state='active' AND m.revoked_at IS NULL
 ) THEN RETURN false; END IF;
 -- No confirmed classification-specific grant mapping exists in current hosted
 -- permission catalog. Higher classifications intentionally fail closed until mapped.
 IF p_confidentiality IS NULL OR p_confidentiality NOT IN ('Public','Internal') THEN RETURN false; END IF;
 IF p_body IS NOT NULL THEN
  SELECT payload INTO b FROM public.convay_entity_records
   WHERE entity_key='bms.govbodies' AND tenant_id=p_tenant AND record_id=p_body AND payload->>'status'='Active';
  IF NOT FOUND OR NOT convay_private.studio_user_has_grant(p_tenant,p_actor,'gov_body_view') OR
     (SELECT count(*) FROM public.convay_entity_records m WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=p_tenant
       AND m.payload->>'user_id'=p_actor::text AND m.payload->>'status'='active'
       AND m.payload->>'gov_body_id'=COALESCE(NULLIF(b->>'body_id',''),p_body)
       AND convay_private.studio_membership_date(m.payload->>'start_date')<=current_date
       AND (NULLIF(m.payload->>'end_date','') IS NULL OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date)
     )<>1 OR (
      SELECT count(*) FROM public.convay_entity_records m WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=p_tenant
       AND m.payload->>'user_id'=p_user::text AND m.payload->>'status'='active'
       AND m.payload->>'gov_body_id'=COALESCE(NULLIF(b->>'body_id',''),p_body)
       AND convay_private.studio_membership_date(m.payload->>'start_date')<=current_date
       AND (NULLIF(m.payload->>'end_date','') IS NULL OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date)
     )<>1 THEN RETURN false; END IF;
 END IF;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_recipient_ids(
 p_tenant uuid,p_body text,p_confidentiality text,p_to jsonb,p_cc jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_actor uuid:=convay_private.studio_require_maker(p_tenant); e jsonb; k text; u uuid;
 v_to jsonb:='[]';v_cc jsonb:='[]';v_seen uuid[]:=ARRAY[]::uuid[]; n text;role_label text;
BEGIN
 IF jsonb_typeof(p_to) IS DISTINCT FROM 'array' OR jsonb_typeof(p_cc) IS DISTINCT FROM 'array' OR jsonb_array_length(p_to)=0 THEN
   RAISE EXCEPTION 'At least one To recipient required' USING ERRCODE='22023';
 END IF;
 IF p_confidentiality NOT IN ('Public','Internal') OR p_confidentiality IS NULL THEN
   RAISE EXCEPTION 'Classification-specific eligibility not certified' USING ERRCODE='23503';
 END IF;
 FOR k,e IN SELECT 'to',value FROM jsonb_array_elements(p_to) UNION ALL SELECT 'cc',value FROM jsonb_array_elements(p_cc) LOOP
   IF jsonb_typeof(e) IS DISTINCT FROM 'string' OR e#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
     RAISE EXCEPTION 'Invalid recipient identity' USING ERRCODE='22023';
   END IF;
   u:=(e#>>'{}')::uuid;
   IF u=ANY(v_seen) THEN RAISE EXCEPTION 'Duplicate or overlapping recipients' USING ERRCODE='22023'; END IF;
   IF NOT convay_private.studio_recipient_eligible(p_tenant,v_actor,u,p_body,p_confidentiality,k) THEN
     RAISE EXCEPTION 'Recipient no longer eligible in this scope' USING ERRCODE='42501';
   END IF;
   SELECT p.display_name INTO n FROM public.user_profiles p WHERE p.user_id=u;
   SELECT string_agg(DISTINCT r.name,', ' ORDER BY r.name) INTO role_label FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id WHERE ur.user_id=u AND r.status='Active';
   v_seen:=array_append(v_seen,u);
   IF k='to' THEN v_to:=v_to||jsonb_build_array(jsonb_build_object('user_id',u,'name',n,'role',COALESCE(role_label,''),'kind',k));
   ELSE v_cc:=v_cc||jsonb_build_array(jsonb_build_object('user_id',u,'name',n,'role',COALESCE(role_label,''),'kind',k)); END IF;
 END LOOP;
 RETURN jsonb_build_object('recipients_to',v_to,'recipients_cc',v_cc,'provisional',p_body IS NULL);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_search_recipients(
 p_tenant uuid,p_body text,p_confidentiality text,p_kind text,p_query text,p_cursor uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant);rows jsonb;more boolean;next_cursor text;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('to','cc') OR length(COALESCE(p_query,''))>250 THEN RAISE EXCEPTION 'Invalid recipient query' USING ERRCODE='22023'; END IF;
 IF p_confidentiality IS NULL OR p_confidentiality NOT IN ('Public','Internal') THEN RAISE EXCEPTION 'Classification-specific eligibility not certified' USING ERRCODE='23503'; END IF;
 IF p_body IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies' AND b.tenant_id=p_tenant AND b.record_id=p_body AND b.payload->>'status'='Active') THEN
   RAISE EXCEPTION 'Governance body unavailable' USING ERRCODE='42501';
 END IF;
 WITH allowed AS (
  SELECT p.user_id,p.display_name,
   COALESCE((SELECT string_agg(DISTINCT r.name,', ' ORDER BY r.name) FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id WHERE ur.user_id=p.user_id AND r.status='Active'),'') role
   FROM public.user_profiles p
   WHERE (p_cursor IS NULL OR p.user_id>p_cursor) AND p.account_status='active'
     AND (COALESCE(p_query,'')='' OR position(lower(p_query) in lower(COALESCE(p.display_name,'')))>0)
     AND convay_private.studio_recipient_eligible(p_tenant,actor,p.user_id,p_body,p_confidentiality,p_kind)
   ORDER BY p.user_id LIMIT 51
 ), first_page AS (SELECT * FROM allowed ORDER BY user_id LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id',user_id,'name',display_name,'role',role,'kind',p_kind) ORDER BY user_id) FROM first_page),'[]'),
  (SELECT count(*)>50 FROM allowed),(SELECT user_id::text FROM first_page ORDER BY user_id DESC LIMIT 1)
 INTO rows,more,next_cursor;
 RETURN jsonb_build_object('recipients',rows,'cursor',CASE WHEN more THEN next_cursor ELSE NULL END,'provisional',p_body IS NULL);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_user_has_grant(uuid,uuid,text),convay_private.studio_require_maker(uuid),convay_private.studio_recipient_eligible(uuid,uuid,uuid,text,text,text),convay_private.studio_validate_recipient_ids(uuid,text,text,jsonb,jsonb),convay_private.studio_search_recipients(uuid,text,text,text,text,uuid) FROM PUBLIC,anon,authenticated;

-- Private transaction primitives. No public RPC or registry ownership activation.
-- Lock root -> version -> ordered child rows/pins in the eventual dispatcher.
CREATE OR REPLACE FUNCTION convay_private.studio_lock_draft(p_tenant uuid,p_root text,p_version int,p_expected jsonb DEFAULT NULL)
RETURNS convay_private.studio_versions LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); r public.convay_entity_records; v convay_private.studio_versions;
BEGIN
 IF p_root IS NULL OR p_root='' OR p_version IS NULL OR p_version<1 THEN RAISE EXCEPTION 'Invalid draft identity' USING ERRCODE='22023'; END IF;
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
 IF v.state<>'Draft' OR v.archived_at IS NOT NULL OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Draft is not editable' USING ERRCODE='23514'; END IF;
 IF r.revision<>v.revision THEN RAISE EXCEPTION 'Registry and version revisions diverged' USING ERRCODE='40001'; END IF;
 IF p_expected IS NOT NULL AND convay_private.studio_parse_revision(p_expected)<>v.revision THEN RAISE EXCEPTION 'Draft revision conflict' USING ERRCODE='40001'; END IF;
 RETURN v;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_request_replay(p_tenant uuid,p_operation text,p_request_id uuid,p_request jsonb,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); prior convay_private.studio_requests; h text;
BEGIN
 IF p_request_id IS NULL OR p_operation IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid request identity' USING ERRCODE='22023'; END IF;
 -- Serialize identical request identities including create before a root exists.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||actor::text||':'||p_operation||':'||p_request_id::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=actor AND operation=p_operation AND request_id=p_request_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 h:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 IF prior.input_hash<>h OR (p_operation<>'setup_create' AND (prior.root_id IS DISTINCT FROM p_root OR prior.version_no IS DISTINCT FROM p_version)) THEN RAISE EXCEPTION 'Request identity already used for a different operation payload' USING ERRCODE='40001'; END IF;
 IF prior.root_id IS NOT NULL THEN PERFORM convay_private.studio_lock_draft(p_tenant,prior.root_id,prior.version_no,NULL); END IF;
 RETURN prior.result;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_store_receipt(p_tenant uuid,p_operation text,p_request_id uuid,p_request jsonb,p_root text,p_version int,p_revision bigint,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); v convay_private.studio_versions; o jsonb;
BEGIN
 IF p_request_id IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid receipt' USING ERRCODE='22023'; END IF;
 v:=convay_private.studio_lock_draft(p_tenant,p_root,p_version,to_jsonb(p_revision::text));
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','tenant_id',p_tenant,'actor_id',actor,'request_id',p_request_id,'operation',p_operation,'root_id',p_root,'version_no',p_version,'revision',p_revision::text,'status',v.state,'server_time',statement_timestamp(),'data',p_data);
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result)
 VALUES(p_tenant,actor,p_operation,p_request_id,p_root,p_version,encode(sha256(convert_to(p_request::text,'UTF8')),'hex'),o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data)
 VALUES(p_tenant,p_root,p_version,actor,p_operation,jsonb_build_object('request_id',p_request_id,'revision',p_revision::text));
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_lookup_receipt(p_tenant uuid,p_operation text,p_request_id uuid,p_root text DEFAULT NULL,p_version int DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); prior convay_private.studio_requests;
BEGIN
 IF p_request_id IS NULL OR p_operation IS NULL OR ((p_root IS NULL OR p_version IS NULL) AND NOT (p_operation='setup_create' AND p_root IS NULL AND p_version IS NULL)) THEN RAISE EXCEPTION 'Exact original request scope required' USING ERRCODE='22023'; END IF;
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=actor AND operation=p_operation AND request_id=p_request_id
 AND (p_root IS NULL OR root_id=p_root) AND (p_version IS NULL OR version_no=p_version);
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'request_id',p_request_id,'code','UNKNOWN_COMMIT','message','No authorized matching committed receipt','retryable',true); END IF;
 IF prior.root_id IS NOT NULL THEN PERFORM convay_private.studio_lock_draft(p_tenant,prior.root_id,prior.version_no,NULL); END IF;
 RETURN prior.result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_lock_draft(uuid,text,int,jsonb),convay_private.studio_request_replay(uuid,text,uuid,jsonb,text,int),convay_private.studio_store_receipt(uuid,text,uuid,jsonb,text,int,bigint,jsonb),convay_private.studio_lookup_receipt(uuid,text,uuid,text,int) FROM PUBLIC,anon,authenticated;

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

-- Phase 1 Studio registry isolation. Additive candidate only.
-- This never modifies, disables, or bypasses the existing tenant activation
-- trigger, RLS, legacy agenda hierarchy/review/finalization or meeting guards.
-- Exact one-row authority is consumed in the same transaction before each write.
CREATE TABLE convay_private.studio_registry_write_authority (
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,
 actor_id uuid NOT NULL,tenant_id uuid NOT NULL,root_id text NOT NULL,
 version_no int NOT NULL CHECK(version_no>0),record_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('INSERT','UPDATE','DELETE')),
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id,action)
);
ALTER TABLE convay_private.studio_registry_write_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_registry_write_authority FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_registry_protected(p_key text,p_id text,p_payload jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE
 WHEN p_key='bms.agenda' THEN
  COALESCE(p_payload ? 'studio_root_id' OR p_payload ? 'studio_version_no',false)
  OR EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=p_id)
  OR EXISTS(SELECT 1 FROM public.convay_entity_records a WHERE a.entity_key='bms.agenda'
      AND a.record_id=p_payload->>'parent_agenda_id' AND (a.payload ? 'studio_root_id' OR a.payload ? 'studio_version_no'))
 WHEN p_key IN ('bms.agendaDocumentLinks','bms.meetingAgendaLinks') THEN
  EXISTS(SELECT 1 FROM public.convay_entity_records a WHERE a.entity_key='bms.agenda'
    AND a.record_id=p_payload->>'agenda_id' AND (a.payload ? 'studio_root_id' OR a.payload ? 'studio_version_no'))
 ELSE false END
$$;
REVOKE ALL ON FUNCTION convay_private.studio_registry_protected(text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_registry_mutation() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_studio_registry_authority_guard BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_guard_registry_mutation();

CREATE FUNCTION convay_private.studio_write_agenda_row(
 p_tenant uuid,p_root text,p_version int,p_id text,p_action text,p_payload jsonb,p_expected bigint
) RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); old_row public.convay_entity_records; proposed jsonb; rev bigint;
BEGIN
 IF p_action NOT IN ('INSERT','UPDATE','DELETE') OR p_id IS NULL OR p_root IS NULL OR p_version IS NULL OR p_version<1 THEN
  RAISE EXCEPTION 'Invalid internal write intent' USING ERRCODE='22023';
 END IF;
 IF p_action='INSERT' THEN
  IF p_expected IS NOT NULL THEN RAISE EXCEPTION 'Unexpected insert revision' USING ERRCODE='22023'; END IF;
  proposed:=p_payload;
 ELSE
  SELECT * INTO old_row FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_id AND tenant_id=p_tenant FOR UPDATE;
  IF NOT FOUND OR old_row.created_by IS DISTINCT FROM actor OR old_row.payload->>'studio_root_id' IS DISTINCT FROM p_root
   OR old_row.payload->>'studio_version_no' IS DISTINCT FROM p_version::text THEN RAISE EXCEPTION 'Studio row unavailable' USING ERRCODE='42501'; END IF;
  IF p_expected IS NULL OR old_row.revision<>p_expected THEN RAISE EXCEPTION 'Studio row revision conflict' USING ERRCODE='40001'; END IF;
  proposed:=CASE WHEN p_action='DELETE' THEN old_row.payload ELSE p_payload END;
 END IF;
 IF jsonb_typeof(proposed) IS DISTINCT FROM 'object' OR proposed->>'id' IS DISTINCT FROM p_id
  OR proposed->>'studio_root_id' IS DISTINCT FROM p_root OR proposed->>'studio_version_no' IS DISTINCT FROM p_version::text
  OR proposed->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(proposed->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Invalid Studio row intent' USING ERRCODE='42501';
 END IF;
 IF p_action='INSERT' AND p_id=p_root THEN
  IF p_version<>1 OR proposed->>'parent_agenda_id' IS NOT NULL OR EXISTS(SELECT 1 FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root) THEN
   RAISE EXCEPTION 'Invalid new Studio root' USING ERRCODE='42501'; END IF;
 ELSE
  -- Existing version and root must remain locked/authorized on every write.
  PERFORM convay_private.studio_lock_draft(p_tenant,p_root,p_version,NULL);
 END IF;
 INSERT INTO convay_private.studio_registry_write_authority(transaction_id,backend_pid,actor_id,tenant_id,root_id,version_no,record_id,action,payload_sha256)
 VALUES(txid_current(),pg_backend_pid(),actor,p_tenant,p_root,p_version,p_id,p_action,encode(sha256(convert_to(proposed::text,'UTF8')),'hex'));
 IF p_action='INSERT' THEN
  INSERT INTO public.convay_entity_records(entity_key,record_id,payload,tenant_id,created_by) VALUES('bms.agenda',p_id,proposed,p_tenant,actor) RETURNING revision INTO rev;
 ELSIF p_action='UPDATE' THEN
  UPDATE public.convay_entity_records SET payload=proposed WHERE entity_key='bms.agenda' AND record_id=p_id AND tenant_id=p_tenant AND revision=p_expected RETURNING revision INTO rev;
 ELSE
  DELETE FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_id AND tenant_id=p_tenant AND revision=p_expected RETURNING revision INTO rev;
 END IF;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid()) THEN
  RAISE EXCEPTION 'Studio write did not consume exact row authority' USING ERRCODE='40001';
 END IF;
 RETURN rev;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_write_agenda_row(uuid,text,int,text,text,jsonb,bigint) FROM PUBLIC,anon,authenticated,service_role;

-- C01/C02/C03 private candidate. Public registry is the only mutable draft store.
-- Do not install in production without activated tenant ownership, generic-bypass
-- protection, real-schema replay, independent recovery and owner-reviewed API mapping.
CREATE OR REPLACE FUNCTION convay_private.studio_clear_template(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT p||jsonb_build_object('template_confirmed',false,'template_confirmed_sha256',NULL,'template_confirmed_revision',NULL)
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_lock_tree(p_tenant uuid,p_root text,p_version int,p_expected jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; o jsonb; actor uuid;
BEGIN
 v:=convay_private.studio_lock_draft(p_tenant,p_root,p_version,p_expected);
 actor:=convay_private.studio_require_maker(p_tenant);
 -- Scope markers are server-assigned on Studio-created rows; legacy rows are never imported implicitly.
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root ORDER BY e.record_id COLLATE "C" FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root AND (e.created_by IS DISTINCT FROM actor OR e.payload->>'id' IS DISTINCT FROM e.record_id
 OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR e.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(e.payload->>'archived_at','') IS NOT NULL)) THEN RAISE EXCEPTION 'Invalid Studio row identity' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.record_id,'parent',NULLIF(e.payload->>'parent_agenda_id',''),'level',e.payload->'agenda_level','order',e.payload->'display_order','title',e.payload->>'agenda_title','revision',e.revision::text) ORDER BY e.record_id COLLATE "C"),'[]') INTO o
 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant AND e.payload->>'studio_root_id'=p_root;
 IF NOT convay_private.studio_tree_valid(p_root,o) THEN RAISE EXCEPTION 'Incomplete or invalid Studio tree' USING ERRCODE='23514'; END IF;
 -- Never hide an attached row that lacks the expected marker/version or belongs to a foreign tenant.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.payload->>'parent_agenda_id' IN (SELECT x->>'id' FROM jsonb_array_elements(o) x)
 AND (e.tenant_id IS DISTINCT FROM p_tenant OR e.payload->>'studio_root_id' IS DISTINCT FROM p_root OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text)) THEN RAISE EXCEPTION 'Unscoped descendant detected' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version ORDER BY l.link_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(o) x WHERE x->>'id'=l.item_id)) THEN RAISE EXCEPTION 'Orphan attachment pin' USING ERRCODE='23514'; END IF;
 -- Existing generic link rows cannot silently disappear in the new projection.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agendaDocumentLinks' AND e.payload->>'agenda_id' IN(SELECT x->>'id' FROM jsonb_array_elements(o) x)) THEN RAISE EXCEPTION 'Legacy attachment reconciliation required' USING ERRCODE='23503'; END IF;
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_read_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 root:=jsonb_set(root,'{agenda_studio,staged_attachments}',staged,true);
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_next_root_id() RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE prefix text:='AGD-'||to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY')||'-'; n bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-agenda-reference:'||prefix,0));
 SELECT COALESCE(max(substring(record_id from length(prefix)+1)::bigint),0)+1 INTO n
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id LIKE prefix||'%' AND substring(record_id from length(prefix)+1) ~ '^[0-9]{1,15}$';
 RETURN prefix||lpad(n::text,greatest(length(n::text),4),'0');
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_create_draft(p_tenant uuid,p_title text,p_to jsonb,p_cc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); id text; root jsonb; meta jsonb; recipients jsonb; name text; rev bigint; title text;
BEGIN
 title:=convay_private.studio_validate_field_patch(jsonb_build_object('agenda_title',p_title),1,'Internal')->>'agenda_title';
 recipients:=convay_private.studio_validate_recipient_ids(p_tenant,NULL,'Internal',p_to,p_cc);
 SELECT display_name INTO name FROM public.user_profiles WHERE user_id=actor AND account_status='active';
 IF name IS NULL THEN RAISE EXCEPTION 'Current actor profile required' USING ERRCODE='42501'; END IF;
 id:=convay_private.studio_next_root_id();
 meta:=convay_private.studio_clear_template(jsonb_build_object('business_version',1,'approved_version',NULL,'template_key','classic_board','template_revision',1,'recipients_to',recipients->'recipients_to','recipients_cc',recipients->'recipients_cc','subject','','message','','round_version',1,'round_decisions','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'snapshots','[]'::jsonb,'staged_attachments','[]'::jsonb));
 root:=jsonb_build_object('id',id,'agenda_id',id,'agenda_title',title,'agenda_reference',id,'parent_agenda_id',NULL,'agenda_level',1,'display_order',1,'approval_status','Draft','meeting_id','','meeting_title','','committee','','governance_body_id','','meeting_type','','agenda_category','Governance','submitted_by',name,'submitting_division','','owner_user_id',actor::text,'presenter_user_id','','purpose','For Discussion','proposed_decision','','priority','Normal','confidentiality','Internal','estimated_duration','','voting_required','No','financial_impact','','description','','background_summary','','preferred_meeting_date','','submission_date','','created_at',statement_timestamp(),'studio_root_id',id,'studio_version_no',1,'agenda_studio',meta);
 -- Existing tenant-activation guard remains in force. No bypass or unscoped fallback.
 rev:=convay_private.studio_write_agenda_row(p_tenant,id,1,id,'INSERT',root,NULL);
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,state,created_by,revision) VALUES(p_tenant,id,1,'Draft',actor,rev);
 RETURN convay_private.studio_read_draft(p_tenant,id,1);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_update_root_revision(p_tenant uuid,p_root text,p_version int,p_root_payload jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE rev bigint; oldrev bigint;
BEGIN
 SELECT revision INTO oldrev FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND state='Draft' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft not editable' USING ERRCODE='23514'; END IF;
 rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,p_root,'UPDATE',p_root_payload,oldrev);
 IF rev IS DISTINCT FROM oldrev+1 THEN RAISE EXCEPTION 'Registry revision did not advance exactly once' USING ERRCODE='40001'; END IF;
 UPDATE convay_private.studio_versions SET revision=rev WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 RETURN rev;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_setup_update(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_title text,p_to jsonb,p_cc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE root jsonb; meta jsonb; recipients jsonb; title text;
BEGIN
 PERFORM convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 SELECT payload INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 title:=convay_private.studio_validate_field_patch(jsonb_build_object('agenda_title',p_title),1,root->>'confidentiality')->>'agenda_title';
 recipients:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),root->>'confidentiality',p_to,p_cc);
 meta:=convay_private.studio_clear_template(root->'agenda_studio'||jsonb_build_object('recipients_to',recipients->'recipients_to','recipients_cc',recipients->'recipients_cc'));
 root:=root||jsonb_build_object('agenda_title',title,'agenda_studio',meta);
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_clear_template(jsonb),convay_private.studio_lock_tree(uuid,text,int,jsonb),convay_private.studio_read_draft(uuid,text,int),convay_private.studio_next_root_id(),convay_private.studio_create_draft(uuid,text,jsonb,jsonb),convay_private.studio_update_root_revision(uuid,text,int,jsonb),convay_private.studio_setup_update(uuid,text,int,jsonb,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;


CREATE OR REPLACE FUNCTION convay_private.studio_save_batch(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_items jsonb,p_cover jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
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
 IF NULLIF(root->>'owner_user_id','') IS NOT NULL AND root->>'owner_user_id'=root->>'presenter_user_id' THEN RAISE EXCEPTION 'Owner and presenter must be distinct' USING ERRCODE='22023'; END IF;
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
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_apply_hierarchy(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; plan jsonb; root jsonb; q jsonb; row_data jsonb; id text; source text; rev bigint; oldrev bigint; actor uuid:=convay_private.studio_require_maker(p_tenant); v_name text; created jsonb; deleted jsonb; pin record;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 plan:=convay_private.studio_plan_hierarchy(p_root,tree,p_args);
 SELECT payload INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 SELECT display_name INTO v_name FROM public.user_profiles WHERE user_id=actor;
 created:=plan->'created_ids';deleted:=plan->'deleted_ids';
 -- Revalidate every copied pin against the currently authorized exact provider object.
 IF p_args->>'action'='duplicate' THEN
  FOR pin IN SELECT l.item_id,l.link_id FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version AND (plan->'copy_map') ? l.item_id ORDER BY l.link_id LOOP
   PERFORM convay_private.studio_attachment_object(p_tenant,p_root,p_version,pin.item_id,pin.link_id);
  END LOOP;
 END IF;
 FOR q IN SELECT value FROM jsonb_array_elements(plan->'tree') WHERE created ? (value->>'id') ORDER BY (value->>'level')::int,value->>'id' LOOP
  id:=q->>'id';
  SELECT key INTO source FROM jsonb_each_text(plan->'copy_map') WHERE value=id;
  IF FOUND THEN
   SELECT payload INTO row_data FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=source;
   SELECT COALESCE(jsonb_object_agg(key,value),'{}') INTO row_data FROM jsonb_each(row_data) WHERE key IN ('agenda_category','priority','confidentiality','purpose','proposed_decision','financial_impact','estimated_duration','voting_required','description','background_summary','preferred_meeting_date','presenter_user_id');
  ELSE
   row_data:=jsonb_build_object('agenda_category',root->>'agenda_category','priority','Normal','confidentiality',root->>'confidentiality','purpose','For Discussion','proposed_decision','','financial_impact','','estimated_duration','','voting_required','No','description','','background_summary','','preferred_meeting_date','','presenter_user_id','');
  END IF;
  row_data:=row_data||jsonb_build_object('id',id,'agenda_id',id,'agenda_reference',root->>'agenda_reference','agenda_title',q->>'title','parent_agenda_id',q->>'parent','agenda_level',q->'level','display_order',q->'order','approval_status','Draft','meeting_id','','meeting_title','','committee','','meeting_type','','submitted_by',v_name,'submitting_division','','submission_date','','created_at',statement_timestamp(),'studio_root_id',p_root,'studio_version_no',p_version);
  PERFORM convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'INSERT',row_data,NULL);
  IF source IS NOT NULL THEN
   INSERT INTO convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes)
   SELECT p_tenant,p_root,p_version,id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes FROM convay_private.studio_attachment_link
   WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=source;
  END IF;
 END LOOP;
 FOR q IN SELECT value FROM jsonb_array_elements(plan->'tree') WHERE (plan->'changed_ids') ? (value->>'id') AND value->>'id'<>p_root ORDER BY (value->>'level')::int,value->>'id' LOOP
  id:=q->>'id'; oldrev:=(q->>'revision')::bigint;
  SELECT payload||jsonb_build_object('agenda_title',q->>'title','parent_agenda_id',q->>'parent','agenda_level',q->'level','display_order',q->'order') INTO row_data
  FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=id;
  rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'UPDATE',row_data,oldrev);
  IF rev IS DISTINCT FROM oldrev+1 THEN RAISE EXCEPTION 'Hierarchy revision conflict' USING ERRCODE='40001'; END IF;
 END LOOP;
 FOR q IN SELECT value FROM jsonb_array_elements(tree) WHERE deleted ? (value->>'id') ORDER BY (value->>'level')::int DESC,value->>'id' LOOP
  id:=q->>'id';
  DELETE FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=id;
  rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'DELETE',NULL,(q->>'revision')::bigint);
  IF rev IS DISTINCT FROM (q->>'revision')::bigint THEN RAISE EXCEPTION 'Hierarchy deletion conflict' USING ERRCODE='40001'; END IF;
 END LOOP;
 SELECT value INTO q FROM jsonb_array_elements(plan->'tree') WHERE value->>'id'=p_root;
 root:=root||jsonb_build_object('agenda_title',q->>'title','agenda_studio',convay_private.studio_clear_template(root->'agenda_studio'));
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version)||jsonb_build_object('created_ids',created,'deleted_ids',deleted,'changed_ids',plan->'changed_ids','copy_map',plan->'copy_map');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_save_batch(uuid,text,int,jsonb,jsonb,jsonb),convay_private.studio_apply_hierarchy(uuid,text,int,jsonb,jsonb) FROM PUBLIC,anon,authenticated;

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
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND upload_id=p_upload AND creator_id=actor AND state='verified' FOR SHARE;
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
   -- Recheck exact current document ACL for the persisted ticket actor, not
   -- merely their generic doc_view permission. No legacy or foreign grant.
   IF t.bucket<>'convay-documents' OR (l.library_storage_path,l.library_storage_version) IS DISTINCT FROM (t.storage_path,t.storage_version)
    OR NOT convay_private.studio_library_actor_allowed(t.tenant_id,t.actor_id,l.document_id)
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

-- C06 server-owned confirmation. No client-supplied root, item or pin payload.
CREATE OR REPLACE FUNCTION convay_private.studio_validate_progression(p_tenant uuid,p_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE root jsonb:=p_data->'root'; meta jsonb:=root->'agenda_studio'; actor uuid:=convay_private.studio_require_maker(p_tenant); body_id text; conf text; row_data jsonb; k text; user_id text; html text; visible text;
BEGIN
 body_id:=NULLIF(root->>'governance_body_id','');conf:=root->>'confidentiality';
 FOREACH k IN ARRAY ARRAY['agenda_title','governance_body_id','committee','meeting_type','agenda_category','submitting_division','owner_user_id','presenter_user_id','purpose','priority','confidentiality'] LOOP
  IF NULLIF(convay_private.studio_js_trim(root->>k),'') IS NULL THEN RAISE EXCEPTION 'Required root field missing: %',k USING ERRCODE='22023'; END IF;
 END LOOP;
 IF root->>'owner_user_id'=root->>'presenter_user_id' THEN RAISE EXCEPTION 'Owner and presenter must be distinct' USING ERRCODE='22023'; END IF;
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
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_confirm_template(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_key text,p_template_revision int,p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; d jsonb; root jsonb; meta jsonb; actual text; rev bigint; l record; raw_root jsonb;
BEGIN
 v:=convay_private.studio_lock_draft(p_tenant,p_root,p_version,p_expected);
 IF p_key IS NULL OR p_key NOT IN ('classic_board','modern_corporate','formal_governance','compact_agenda') OR p_template_revision IS DISTINCT FROM 1 OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid template identity or SHA-256' USING ERRCODE='22023'; END IF;
 d:=convay_private.studio_read_draft(p_tenant,p_root,p_version);
 PERFORM convay_private.studio_validate_progression(p_tenant,d);
 FOR l IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,p_root,p_version,l.item_id,l.link_id);
 END LOOP;
 root:=d->'root';meta:=root->'agenda_studio'||jsonb_build_object('template_key',p_key,'template_revision',p_template_revision);
 IF meta->'business_version' IS DISTINCT FROM to_jsonb(p_version) THEN RAISE EXCEPTION 'Template business version mismatch' USING ERRCODE='23514'; END IF;
 actual:=convay_private.studio_content_hash(root,d->'items',meta,d->'links',d->'staged_attachments');
 IF actual<>p_hash THEN RAISE EXCEPTION 'Authoritative content SHA-256 does not match preview' USING ERRCODE='40001'; END IF;
 SELECT payload INTO raw_root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 meta:=raw_root->'agenda_studio'||jsonb_build_object('template_key',p_key,'template_revision',p_template_revision,'template_confirmed',true,'template_confirmed_sha256',actual,'template_confirmed_revision',(v.revision+1)::text);
 rev:=convay_private.studio_update_root_revision(p_tenant,p_root,p_version,raw_root||jsonb_build_object('agenda_studio',meta));
 IF rev<>v.revision+1 THEN RAISE EXCEPTION 'Confirmation revision mismatch' USING ERRCODE='40001'; END IF;
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version)||jsonb_build_object('content_sha256',actual,'template_confirmed_sha256',actual,'template_confirmed_revision',rev::text,'template_key',p_key,'template_revision',p_template_revision);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_validate_progression(uuid,jsonb),convay_private.studio_confirm_template(uuid,text,int,jsonb,text,int,text) FROM PUBLIC,anon,authenticated;

-- Phase 1 register for the authenticated maker's own active Studio drafts.
-- The response is a list projection; draft_read still authorizes the full tree.
CREATE FUNCTION convay_private.studio_list_active_drafts(p_tenant uuid,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 actor uuid:=convay_private.studio_require_maker(p_tenant);
 query text; page_size int; page_offset int; result jsonb;
BEGIN
 IF (p_args->>'query' IS NOT NULL AND jsonb_typeof(p_args->'query') IS DISTINCT FROM 'string')
 OR (p_args->>'limit' IS NOT NULL AND (jsonb_typeof(p_args->'limit') IS DISTINCT FROM 'number' OR p_args->>'limit' !~ '^[1-9][0-9]{0,2}$'))
 OR (p_args->>'offset' IS NOT NULL AND (jsonb_typeof(p_args->'offset') IS DISTINCT FROM 'number' OR p_args->>'offset' !~ '^(0|[1-9][0-9]{0,8})$'))
 THEN RAISE EXCEPTION 'Invalid draft register query' USING ERRCODE='22023'; END IF;
 query:=lower(convay_private.studio_js_trim(p_args->>'query'));
 page_size:=COALESCE((p_args->>'limit')::int,20);
 page_offset:=COALESCE((p_args->>'offset')::int,0);
 IF length(query)>180 OR page_size>100
 THEN RAISE EXCEPTION 'Invalid draft register page' USING ERRCODE='22023'; END IF;
 WITH scoped AS (
  SELECT v.root_id,v.version_no,v.revision::text AS revision,e.payload->>'agenda_title' AS title,
   e.payload->>'agenda_reference' AS reference,COALESCE(last_event.occurred_at,v.created_at) AS updated_at
  FROM convay_private.studio_versions v
  JOIN public.convay_entity_records e ON e.entity_key='bms.agenda' AND e.record_id=v.root_id AND e.tenant_id=v.tenant_id
  LEFT JOIN LATERAL (
   SELECT ev.occurred_at FROM convay_private.studio_events ev
   WHERE ev.tenant_id=v.tenant_id AND ev.root_id=v.root_id AND ev.version_no=v.version_no
   ORDER BY ev.occurred_at DESC LIMIT 1
  ) last_event ON true
  WHERE v.tenant_id=p_tenant AND v.created_by=actor AND v.state='Draft' AND v.archived_at IS NULL
   AND e.created_by=actor AND e.payload->>'studio_root_id'=v.root_id AND e.payload->>'id'=v.root_id
   AND e.payload->>'studio_version_no'=v.version_no::text AND e.payload->>'approval_status'='Draft'
   AND NULLIF(e.payload->>'parent_agenda_id','') IS NULL AND NULLIF(e.payload->>'archived_at','') IS NULL
   AND (query='' OR strpos(lower(e.payload->>'agenda_title'),query)>0 OR strpos(lower(e.payload->>'agenda_reference'),query)>0)
 ), page AS (
  SELECT * FROM scoped ORDER BY updated_at DESC,root_id COLLATE "C" LIMIT page_size OFFSET page_offset
 )
 SELECT jsonb_build_object(
  'total',(SELECT count(*) FROM scoped),'limit',page_size,'offset',page_offset,
  'rows',COALESCE((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('status','Draft') ORDER BY updated_at DESC,root_id COLLATE "C") FROM page p),'[]'::jsonb))
 INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_list_active_drafts(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Private candidate dispatcher. The trusted caller must resolve an active tenant from
-- authenticated server context; no public RPC, capability or transfer URL is enabled.
CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1_internal(p_tenant uuid,p_operation text,p_request jsonb,p_trusted_transfer boolean,p_storage_version text,p_stored_bytes bytea,p_office_proof jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid; req uuid; root text; ver int; exp jsonb; a jsonb; d jsonb; prior jsonb; v convay_private.studio_versions; op text:=p_operation; keys text[]; err text; code text; msg text; mutation boolean; original_op text;
BEGIN
 actor:=convay_private.studio_require_maker(p_tenant);
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','args','tenant_id'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 -- A tenant hint never grants authority; match only the already validated server scope.
 IF p_request ? 'tenant_id' AND p_request->'tenant_id' <> 'null'::jsonb
 AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Tenant context mismatch' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;a:=p_request->'args';root:=p_request->>'root_id';exp:=NULLIF(p_request->'expected_revision','null'::jsonb);
 IF root IS NOT NULL AND (jsonb_typeof(p_request->'root_id')<>'string' OR length(root) NOT BETWEEN 1 AND 180 OR root<>btrim(root)) THEN RAISE EXCEPTION 'Invalid root identity' USING ERRCODE='22023'; END IF;
 IF p_request->>'version_no' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'version_no')<>'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'Invalid version identity' USING ERRCODE='22023'; END IF;
  ver:=(p_request->>'version_no')::int;
 END IF;
 IF op IS NULL THEN RAISE EXCEPTION 'Operation required' USING ERRCODE='22023'; END IF;
 mutation:=op IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm');
 keys:=CASE op
 WHEN 'capabilities' THEN ARRAY[]::text[]
 WHEN 'result' THEN ARRAY['lookup_request_id','expected_operation','expected_version_no']
 WHEN 'setup_create' THEN ARRAY['title','to_user_ids','cc_user_ids']
 WHEN 'setup_update' THEN ARRAY['title','to_user_ids','cc_user_ids']
 WHEN 'draft_read' THEN ARRAY[]::text[]
 WHEN 'draft_list' THEN ARRAY['query','limit','offset']
 WHEN 'draft_save_batch' THEN ARRAY['items','cover']
 WHEN 'item_mutate' THEN ARRAY['action','source_id','target_parent_id','target_order','title','revisions']
 WHEN 'recipients_search' THEN ARRAY['query','body_id','confidentiality','kind','cursor']
 WHEN 'attachment_list_library' THEN ARRAY['query','cursor']
 WHEN 'attachment_reserve' THEN ARRAY['item_id','file_name','mime_type','bytes','sha256']
 WHEN 'attachment_complete' THEN ARRAY['item_id','upload_id','file_name','mime_type','bytes','sha256','storage_path']
 WHEN 'attachment_link' THEN ARRAY['item_id','origin','upload_id','document_id','document_version_id']
 WHEN 'attachment_unlink' THEN ARRAY['item_id','link_id']
 WHEN 'attachment_read' THEN ARRAY['item_id','link_id']
 WHEN 'template_confirm' THEN ARRAY['template_key','template_revision','content_sha256']
 ELSE NULL END;
 IF keys IS NULL THEN RAISE EXCEPTION 'Operation outside Phase 1' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(a) k WHERE NOT(k=ANY(keys))) THEN RAISE EXCEPTION 'Unknown operation argument' USING ERRCODE='22023'; END IF;
 -- Evidence is an internal argument, never accepted inside the wire envelope.
 IF p_trusted_transfer IS NOT TRUE AND (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='42501';
 END IF;
 IF (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) AND NOT (op='attachment_complete' OR (op='attachment_link' AND a->>'origin'='library')) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='22023';
 END IF;
 IF op='result' THEN
  original_op:=a->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')
  OR a->>'lookup_request_id' IS DISTINCT FROM req::text OR exp IS NOT NULL
  OR ((root IS NULL OR ver IS NULL) AND NOT(original_op='setup_create' AND root IS NULL AND ver IS NULL)) THEN RAISE EXCEPTION 'Exact original request scope required' USING ERRCODE='22023'; END IF;
  IF a ? 'expected_version_no' AND (jsonb_typeof(a->'expected_version_no') IS DISTINCT FROM 'number' OR a->>'expected_version_no' IS DISTINCT FROM ver::text) THEN RAISE EXCEPTION 'Lookup version mismatch' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_lookup_receipt(p_tenant,original_op,req,root,ver);
  IF d->>'code'='UNKNOWN_COMMIT' THEN RETURN d||jsonb_build_object('operation',original_op,'root_id',root,'version_no',ver,'tenant_id',p_tenant,'actor_id',actor,'outcome','unknown','status','unknown'); END IF;
  -- Preserve stored receipt and business state; expose explicit terminal lookup status only on the read adapter.
  IF d->'ok'='true'::jsonb AND d->'committed'='true'::jsonb AND d->>'outcome'='committed' AND d->>'status'='Draft' THEN
   RETURN d||jsonb_build_object('status','committed','draft_status',d->'status');
  END IF;
  -- A definitive rejection must be identical to the original stored failure.
  -- Never turn malformed or unresolved evidence into a terminal outcome.
  RETURN d;
 END IF;
 IF op IN ('capabilities','setup_create') THEN
  IF root IS NOT NULL OR ver IS NOT NULL OR exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected create or capability scope' USING ERRCODE='22023'; END IF;
 ELSIF op IN ('recipients_search','attachment_list_library','draft_list') AND root IS NULL AND ver IS NULL THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
 ELSE
  -- The current React client uses a null version for a fresh working-draft read.
  -- Resolve only the unique active draft owned by this authorized actor. No
  -- historical/latest fallback and no relaxation of mutation/receipt scope.
  IF op='draft_read' AND root IS NOT NULL AND ver IS NULL THEN
   SELECT min(version_no) INTO ver FROM convay_private.studio_versions
    WHERE tenant_id=p_tenant AND root_id=root AND created_by=actor AND state='Draft' AND archived_at IS NULL
    HAVING count(*)=1;
   IF ver IS NULL THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
  END IF;
  IF root IS NULL OR ver IS NULL THEN RAISE EXCEPTION 'Exact draft scope required' USING ERRCODE='22023'; END IF;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
 END IF;
 IF NOT mutation THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
  CASE op
   WHEN 'capabilities' THEN d:=jsonb_build_object('enabled',false,'operations','[]'::jsonb,'reason','Candidate not activated');
   WHEN 'draft_read' THEN d:=convay_private.studio_read_draft(p_tenant,root,ver);
   WHEN 'draft_list' THEN d:=convay_private.studio_list_active_drafts(p_tenant,a);
   WHEN 'recipients_search' THEN d:=convay_private.studio_search_recipients(p_tenant,a->>'body_id',a->>'confidentiality',a->>'kind',a->>'query',NULLIF(a->>'cursor','')::uuid);
   WHEN 'attachment_list_library' THEN d:=convay_private.studio_list_library(p_tenant,a->>'query',a->>'cursor');
   WHEN 'attachment_read' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    d:=convay_private.studio_attachment_object(p_tenant,root,ver,a->>'item_id',(a->>'link_id')::uuid);
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  RETURN jsonb_build_object('ok',true,'tenant_id',p_tenant,'actor_id',actor,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'status',v.state,'server_time',statement_timestamp(),'data',d);
 END IF;
 IF op<>'setup_create' THEN PERFORM convay_private.studio_parse_revision(exp); END IF;
 prior:=convay_private.studio_request_replay(p_tenant,op,req,p_request,root,ver);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 BEGIN
  IF op<>'setup_create' THEN v:=convay_private.studio_lock_draft(p_tenant,root,ver,exp); END IF;
  CASE op
   WHEN 'setup_create' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_create_draft(p_tenant,a->>'title',a->'to_user_ids',a->'cc_user_ids');root:=d->'root'->>'id';ver:=1;
   WHEN 'setup_update' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_setup_update(p_tenant,root,ver,exp,a->>'title',a->'to_user_ids',a->'cc_user_ids');
   WHEN 'draft_save_batch' THEN d:=convay_private.studio_save_batch(p_tenant,root,ver,exp,a->'items',a->'cover');
   WHEN 'item_mutate' THEN d:=convay_private.studio_apply_hierarchy(p_tenant,root,ver,exp,a);
   WHEN 'attachment_unlink' THEN d:=convay_private.studio_unlink_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'link_id')::uuid);
   WHEN 'attachment_reserve' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    IF jsonb_typeof(a->'bytes') IS DISTINCT FROM 'number' OR a->>'bytes' !~ '^[1-9][0-9]{0,7}$' THEN RAISE EXCEPTION 'Invalid attachment size' USING ERRCODE='22023'; END IF;
    -- Store only the reservation identity, not the provider path or bearer token.
    d:=convay_private.studio_reserve_attachment(p_tenant,root,ver,exp,a->>'item_id',a->>'file_name',a->>'mime_type',(a->>'bytes')::bigint,a->>'sha256')-'storage_path';
   WHEN 'attachment_complete' THEN
    IF p_trusted_transfer IS NOT TRUE OR p_storage_version IS NULL OR p_stored_bytes IS NULL THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    -- Optional wire metadata is a correlation check, never evidence of provider content.
    IF (a ? 'file_name' OR a ? 'mime_type' OR a ? 'bytes' OR a ? 'sha256' OR a ? 'storage_path') AND NOT EXISTS(
     SELECT 1 FROM convay_private.studio_uploads u WHERE u.tenant_id=p_tenant AND u.root_id=root AND u.version_no=ver AND u.upload_id=(a->>'upload_id')::uuid AND u.reserved_item_id=a->>'item_id' AND u.creator_id=actor
     AND (NOT a ? 'file_name' OR a->>'file_name'=u.file_name)
     AND (NOT a ? 'mime_type' OR a->>'mime_type'=u.mime_type)
     AND (NOT a ? 'bytes' OR (jsonb_typeof(a->'bytes')='number' AND a->>'bytes'=u.bytes::text))
     AND (NOT a ? 'sha256' OR a->>'sha256'=u.sha256)
     AND (NOT a ? 'storage_path' OR a->>'storage_path' IN ('',u.storage_path))
     ) THEN RAISE EXCEPTION 'Reservation metadata mismatch' USING ERRCODE='23514'; END IF;
    d:=convay_private.studio_complete_stored_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid,p_storage_version,p_stored_bytes,p_office_proof);
   WHEN 'attachment_link' THEN
    IF a->>'origin'='staged' AND NOT (a ? 'document_id' OR a ? 'document_version_id') THEN
     d:=convay_private.studio_link_staged_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid);
    ELSIF a->>'origin'='library' AND NOT a ? 'upload_id' AND p_trusted_transfer IS TRUE AND p_storage_version IS NOT NULL AND p_stored_bytes IS NOT NULL THEN
     d:=convay_private.studio_link_library_stored(p_tenant,root,ver,exp,a->>'item_id',a->>'document_id',a->>'document_version_id',p_storage_version,p_stored_bytes,p_office_proof);
    ELSE RAISE EXCEPTION 'Certified Library byte transport required' USING ERRCODE='23503'; END IF;
   WHEN 'template_confirm' THEN
    IF jsonb_typeof(a->'template_revision') IS DISTINCT FROM 'number' OR a->>'template_revision' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'Invalid template revision' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_confirm_template(p_tenant,root,ver,exp,a->>'template_key',1,a->>'content_sha256');
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
  RETURN convay_private.studio_store_receipt(p_tenant,op,req,p_request,root,ver,v.revision,d);
 EXCEPTION WHEN SQLSTATE '22023' OR SQLSTATE '22P02' OR SQLSTATE '40001' OR SQLSTATE '23503' OR SQLSTATE '23514' OR SQLSTATE '23505' OR SQLSTATE '42501' THEN
  GET STACKED DIAGNOSTICS err=RETURNED_SQLSTATE;
  IF op='setup_create' THEN root:=NULL;ver:=NULL;v:=NULL; END IF;
  code:=CASE err WHEN '40001' THEN 'CONFLICT' WHEN '23503' THEN 'DEPENDENCY_UNAVAILABLE' WHEN '42501' THEN 'FORBIDDEN' WHEN '23514' THEN 'INVALID_STATE' WHEN '23505' THEN 'CONFLICT' ELSE 'VALIDATION' END;
  msg:=CASE code WHEN 'CONFLICT' THEN 'Draft revision conflict' WHEN 'DEPENDENCY_UNAVAILABLE' THEN 'Required dependency unavailable' WHEN 'FORBIDDEN' THEN 'Operation not permitted' WHEN 'INVALID_STATE' THEN 'Operation is not valid for the current draft state' ELSE 'Invalid operation input' END;
  d:=jsonb_build_object('ok',false,'committed',false,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'tenant_id',p_tenant,'actor_id',actor,'code',code,'message',msg,'status','rejected','retryable',code IN ('CONFLICT','DEPENDENCY_UNAVAILABLE'),'outcome','definitive_noncommit','server_time',statement_timestamp());
  INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result)
  VALUES(p_tenant,actor,op,req,root,ver,encode(sha256(convert_to(p_request::text,'UTF8')),'hex'),d);
  RETURN d;
 END;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_phase1_internal(uuid,text,jsonb,boolean,text,bytea,jsonb) FROM PUBLIC,anon,authenticated;
-- Preserve the existing private dispatcher, without transfer authority.
CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.studio_dispatch_phase1_internal(p_tenant,p_operation,p_request,false,NULL,NULL,NULL)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_phase1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
-- Trusted server integration boundary only; no grants, public RPC or activation.
-- A future approved gateway must authenticate the real actor, resolve tenant scope,
-- obtain stored bytes and provider version independently, and separately issue tickets.
-- OOXML is rejected unless exact trusted private verifier evidence accompanies the bytes.
CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1_transfer(p_tenant uuid,p_operation text,p_request jsonb,p_storage_version text,p_stored_bytes bytea,p_office_proof jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.studio_dispatch_phase1_internal(p_tenant,p_operation,p_request,true,p_storage_version,p_stored_bytes,p_office_proof)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_phase1_transfer(uuid,text,jsonb,text,bytea,jsonb) FROM PUBLIC,anon,authenticated;

-- A09 narrow authenticated candidate boundary. Installation is deliberately
-- disabled, until the existing company activation, generic bypass protection,
-- exact gateway and full integrated release gates are certified.
-- No tenant/provider activation or existing schema/RLS/trigger replacement.
CREATE TABLE convay_private.studio_runtime_contract (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 phase1_enabled boolean NOT NULL DEFAULT false,
 CHECK(singleton)
);
INSERT INTO convay_private.studio_runtime_contract(singleton) VALUES(true);
ALTER TABLE convay_private.studio_runtime_contract ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_runtime_contract FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_resolve_tenant_context(p_operation text,p_request jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); hint uuid; result uuid; candidates uuid[];
DECLARE requested_root text; ver int; req uuid; orig_op text;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.user_id=actor AND p.account_status='active') THEN
  RAISE EXCEPTION 'Active authenticated account required' USING ERRCODE='42501';
 END IF;
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR p_operation IS NULL THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 IF p_request ? 'tenant_id' AND p_request->'tenant_id'<>'null'::jsonb THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
   RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023';
  END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 IF p_request->>'root_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
   OR (p_request->>'version_no' IS NULL AND p_operation IS DISTINCT FROM 'draft_read')
   OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$')) THEN
   RAISE EXCEPTION 'Exact root and version required' USING ERRCODE='22023';
  END IF;
  requested_root:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
  SELECT array_agg(v.tenant_id) INTO candidates FROM convay_private.studio_versions v
   WHERE v.root_id=requested_root AND v.created_by=actor AND (hint IS NULL OR v.tenant_id=hint)
   AND (v.version_no=ver OR (ver IS NULL AND p_operation='draft_read' AND v.state='Draft' AND v.archived_at IS NULL))
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_submit');
 ELSE
  SELECT array_agg(m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
   WHERE m.user_id=actor AND (hint IS NULL OR m.tenant_id=hint)
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_submit');
  -- Before root assignment, an exact result lookup can resolve an unambiguous
  -- original receipt for the current actor. It never selects another user's scope.
  IF cardinality(candidates)>1 AND p_operation='result'
   AND p_request->>'request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   AND p_request->'args'->>'expected_operation'='setup_create'
   AND p_request->'args'->>'lookup_request_id'=p_request->>'request_id' THEN
   req:=(p_request->>'request_id')::uuid;orig_op:='setup_create';
   SELECT array_agg(r.tenant_id) INTO candidates FROM convay_private.studio_requests r
    WHERE r.tenant_id=ANY(candidates) AND r.actor_id=actor AND r.operation=orig_op AND r.request_id=req;
  END IF;
 END IF;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company context required' USING ERRCODE='42501'; END IF;
 result:=candidates[1];
 PERFORM convay_private.studio_require_maker(result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_tenant_context(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Capability declaration is an executable registry, not proof of production activation.
-- Do not advertise the C05 set until the gateway is fully wired, reviewed and certified.
CREATE FUNCTION convay_private.studio_capability_registry() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object('contract_revision','v2.0','enabled',c.phase1_enabled,
  'operations',CASE WHEN c.phase1_enabled THEN '["capabilities","result","setup_create","setup_update","draft_read","draft_list","draft_save_batch","item_mutate","recipients_search","template_confirm"]'::jsonb ELSE '[]'::jsonb END,
  'private_upload_staging',false,'template_hash_confirmation',c.phase1_enabled,
  'trusted_storage_origins','[]'::jsonb,'signed_url_requires_expiry',true,
  'reason',CASE WHEN c.phase1_enabled THEN 'Private attachment transfer not activated' ELSE 'Phase 1 candidate not activated' END)
 FROM convay_private.studio_runtime_contract c WHERE c.singleton
$$;
REVOKE ALL ON FUNCTION convay_private.studio_capability_registry() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb;
BEGIN
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();
 IF cap IS NULL THEN RAISE EXCEPTION 'Studio contract unavailable' USING ERRCODE='23503'; END IF;
 IF p_operation='capabilities' THEN
  out:=convay_private.studio_dispatch_phase1(t,p_operation,p_request);
  RETURN out||jsonb_build_object('data',cap);
 END IF;
 -- Receipt lookup stays authorized during pause; never hide a committed outcome.
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request); END IF;
 IF cap->>'enabled'<>'true' OR NOT (cap->'operations' ? p_operation) THEN
  RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';
 END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Exact frozen A09 RPC signature. Private definer checks the real session and
-- current active membership; the exposed wrapper has no direct table privilege.
CREATE FUNCTION public.convay_agenda_studio(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 -- The immutable internal receipt retains business state (Draft etc.).
 -- The transport status must describe the commit, not business state:
 -- the current React transport correctly treats a non-commit status as
 -- an ambiguous outcome. Never normalize a rejected/unknown result.
 WITH response AS MATERIALIZED (
  SELECT convay_private.studio_authenticated_entry(p_operation,p_request) AS body
 )
 SELECT CASE WHEN body->'ok'='true'::jsonb AND body->'committed'='true'::jsonb
  AND body->>'outcome'='committed' AND body->>'status'='Draft'
  AND body->>'operation' IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')
  AND (p_operation=body->>'operation' OR (p_operation='result'
   AND p_request->'args'->>'expected_operation'=body->>'operation'
   AND p_request->'args'->>'lookup_request_id'=body->>'request_id'
   AND p_request->>'request_id'=body->>'request_id'))
 THEN body||jsonb_build_object('status','committed','draft_status',body->'status')
 ELSE body END FROM response
$$;
REVOKE ALL ON FUNCTION public.convay_agenda_studio(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Schema USAGE is already part of the current guarded public wrapper pattern.
-- Never grant it on an exposed schema or add default private grants.
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.convay_agenda_studio(text,jsonb) TO authenticated;

-- Proposed Agenda-specific activation integration. No production activation
-- or global tenant ownership activation. Install only in disposable full-source
-- replay until existing company owner, security/recovery and release gates pass.
CREATE TABLE convay_private.studio_tenant_activation (
 tenant_id uuid PRIMARY KEY REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 enabled boolean NOT NULL DEFAULT false
);
ALTER TABLE convay_private.studio_tenant_activation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_tenant_activation FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_tenant_enabled(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract c
 JOIN convay_private.studio_tenant_activation a ON a.tenant_id=p_tenant AND a.enabled
 JOIN convay_private.tenants t ON t.id=a.tenant_id AND t.lifecycle_state='active'
 WHERE c.singleton AND c.phase1_enabled)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_tenant_enabled(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- This is the existing ownership guard's scoped activation branch, NOT a
-- disabled trigger, role bypass or permission granted to ordinary registry writes.
-- The original rejection remains for every other tenant-owned INSERT and for
-- all tenant reassignment. The later Studio registry trigger still consumes
-- the exact private write authority; both guards must pass.
CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;

-- Studio reads must go through the exact actor/tenant/version RPC, not through
-- the legacy broad registry SELECT. Other registry rows remain unchanged.
CREATE POLICY convay_studio_private_registry_read ON public.convay_entity_records
 AS RESTRICTIVE FOR SELECT TO authenticated
 USING (NOT (entity_key='bms.agenda' AND (payload ? 'studio_root_id' OR payload ? 'studio_version_no')));

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean;
BEGIN
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();
 IF cap IS NULL THEN RAISE EXCEPTION 'Studio contract unavailable' USING ERRCODE='23503'; END IF;
 enabled:=convay_private.studio_tenant_enabled(t);
 IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
 IF p_operation='capabilities' THEN
  out:=convay_private.studio_dispatch_phase1(t,p_operation,p_request);
  RETURN out||jsonb_build_object('data',cap);
 END IF;
 -- Original committed receipts remain recoverable under current authorization.
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request); END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503'; END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';

DO $post$ BEGIN IF NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND NOT phase1_enabled) OR EXISTS(SELECT 1 FROM convay_private.studio_tenant_activation) OR has_function_privilege('anon','public.convay_agenda_studio(text,jsonb)','EXECUTE') OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='convay_private' AND c.relkind='r' AND c.relname LIKE 'studio_%' AND (NOT c.relrowsecurity OR has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'))) THEN RAISE EXCEPTION 'Disabled install validation failed'; END IF; END $post$;