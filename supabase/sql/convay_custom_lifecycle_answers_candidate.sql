-- Additive phase-answer candidate for owner review, AFTER SQL01–09.
-- No automatic migration, tenant activation, provider dispatch, or changes
-- to canonical meeting payloads, lifecycle actions or existing grants.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-custom-lifecycle-answers-candidate'));

CREATE TABLE convay_private.meeting_phase_answers (
 tenant_id uuid NOT NULL,
 meeting_record_id text NOT NULL,
 meeting_created_at timestamptz NOT NULL,
 template_id uuid NOT NULL,
 template_revision integer NOT NULL CHECK(template_revision>0),
 step_id text NOT NULL,
 revision bigint NOT NULL CHECK(revision>0),
 answers jsonb NOT NULL CHECK(jsonb_typeof(answers)='object'),
 updated_by uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,meeting_record_id,meeting_created_at,step_id),
 FOREIGN KEY(template_id,template_revision) REFERENCES convay_private.meeting_template_versions(template_id,revision)
);
CREATE TABLE convay_private.meeting_phase_answer_receipts (
 actor_id uuid NOT NULL,
 request_id uuid NOT NULL,
 tenant_id uuid NOT NULL,
 meeting_record_id text NOT NULL,
 meeting_created_at timestamptz NOT NULL,
 intent jsonb NOT NULL,
 receipt jsonb NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE convay_private.meeting_phase_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_phase_answer_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_phase_answers,convay_private.meeting_phase_answer_receipts FROM PUBLIC,anon,authenticated,service_role;

-- Match the existing authoritative SQL runtime condition semantics.
CREATE FUNCTION convay_private.meeting_phase_field_visible(p_condition jsonb,p_values jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $visible$
DECLARE other jsonb;
BEGIN
 IF p_condition IS NULL OR p_condition='null'::jsonb THEN RETURN true; END IF;
 other:=p_values->(p_condition->>'fieldKey');
 CASE p_condition->>'operator'
 WHEN 'equals' THEN RETURN coalesce(other=p_condition->'value',false);
 WHEN 'in' THEN
   IF jsonb_typeof(other)='array' THEN
     RETURN EXISTS(SELECT 1 FROM jsonb_array_elements(other) a WHERE (p_condition->'value') ? (a.value#>>'{}'));
   END IF;
   RETURN coalesce((p_condition->'value') ? coalesce(other#>>'{}',''),false);
 WHEN 'truthy' THEN
   RETURN CASE jsonb_typeof(other)
    WHEN 'array' THEN jsonb_array_length(other)>0
    WHEN 'boolean' THEN other='true'::jsonb
    WHEN 'number' THEN other<>'0'::jsonb
    WHEN 'string' THEN btrim(other#>>'{}')<>'' AND other#>>'{}'<>'false'
    ELSE false END;
 ELSE RAISE EXCEPTION 'Invalid saved field condition' USING ERRCODE='22023';
 END CASE;
END $visible$;
REVOKE ALL ON FUNCTION convay_private.meeting_phase_field_visible(jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Initial restricted slice: MT-41 custom during/post steps with static,
-- certified typed fields. Native operational actions and linked fields must
-- continue using their dedicated authorized contracts.
CREATE FUNCTION convay_private.meeting_phase_answer_command(
 p_action text,p_tenant_id uuid,p_record_id text,p_template_id uuid,p_template_revision integer,
 p_step_id text,p_request_id uuid,p_expected_meeting_revision bigint,p_expected_phase_revision bigint,p_answers jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $phase$
DECLARE a uuid; m public.convay_entity_records%ROWTYPE;
 definition jsonb; steps jsonb; saved_step jsonb; target jsonb; fields jsonb; f jsonb; dependency jsonb;
 s jsonb; v_key text; v_value jsonb; base_answers jsonb; all_answers jsonb; projected jsonb:='{}';
 validation_values jsonb:='{}'; role_ok boolean; writable boolean; missing boolean; phase text;
 phase_rev bigint; step_rev bigint:=0; expected_intent jsonb; result jsonb;
 old_answer convay_private.meeting_phase_answers%ROWTYPE; receipt_row convay_private.meeting_phase_answer_receipts%ROWTYPE;
BEGIN
 IF coalesce(p_action,'') NOT IN ('read','commit') OR p_tenant_id IS NULL OR p_template_id IS NULL
  OR coalesce(p_template_revision,0)<1 OR coalesce(p_step_id,'') !~ '^[a-z][a-z0-9_-]{1,63}$'
 THEN RAISE EXCEPTION 'Invalid phase answer scope' USING ERRCODE='22023'; END IF;
 a:=convay_private.premeeting_actor(p_tenant_id,'mtg_view');
 IF NOT convay_private.registry_authorized('bms.meetings','read') THEN
  RAISE EXCEPTION 'Meeting read permission required' USING ERRCODE='42501'; END IF;
 IF p_action='commit' THEN
  IF p_request_id IS NULL OR coalesce(p_expected_meeting_revision,0)<1 OR coalesce(p_expected_phase_revision,-1)<0
   OR jsonb_typeof(p_answers) IS DISTINCT FROM 'object' OR octet_length(p_answers::text)>65536
  THEN RAISE EXCEPTION 'Invalid phase answer command' USING ERRCODE='22023'; END IF;
  PERFORM convay_private.premeeting_actor(p_tenant_id,'mtg_update');
  IF NOT convay_private.registry_authorized('bms.meetings','update') THEN
   RAISE EXCEPTION 'Meeting update permission required' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(a::text||':phase-answers:'||p_request_id::text,0));
 ELSIF p_request_id IS NOT NULL OR p_expected_meeting_revision IS NOT NULL OR p_expected_phase_revision IS NOT NULL OR p_answers IS NOT NULL THEN
  RAISE EXCEPTION 'Read must not contain mutation parameters' USING ERRCODE='22023';
 END IF;
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 IF NOT coalesce(convay_private.is_meeting_leader(a,m.payload,m.created_by),false) THEN
  RAISE EXCEPTION 'Assigned meeting leadership required' USING ERRCODE='42501'; END IF;
 IF m.payload->>'template_id' IS DISTINCT FROM p_template_id::text
  OR m.payload->>'template_revision' IS DISTINCT FROM p_template_revision::text
 THEN RAISE EXCEPTION 'Pinned template identity changed' USING ERRCODE='40001'; END IF;
 SELECT v.definition INTO definition
 FROM convay_private.meeting_template_versions v JOIN convay_private.meeting_template_catalog c ON c.id=v.template_id
 WHERE v.template_id=p_template_id AND v.revision=p_template_revision AND v.state='published'
  AND (c.tenant_id=p_tenant_id OR c.tenant_id IS NULL)
  AND c.template_key=m.payload->>'template_key' AND v.version_title=m.payload->>'template_title';
 IF NOT FOUND THEN RAISE EXCEPTION 'Published template version unavailable' USING ERRCODE='42501'; END IF;
 PERFORM convay_private.validate_meeting_template_definition(definition);
 steps:=definition->'approvals'->'v3_layout'->'steps';
 IF jsonb_typeof(steps) IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'V3 saved template required' USING ERRCODE='23514'; END IF;
 SELECT value INTO target FROM jsonb_array_elements(steps) WHERE value->>'id'=p_step_id;
 phase:=target->>'phase';
 IF target IS NULL OR target->>'catalogId' IS DISTINCT FROM 'MT-41'
  OR target->>'handler' IS DISTINCT FROM 'custom_sections_step'
  OR target->>'componentId' IS DISTINCT FROM 'standard_sections'
  OR target->>'capabilityStatus' IS DISTINCT FROM 'supported'
  OR coalesce(phase,'') NOT IN ('during_meeting','post_meeting')
 THEN RAISE EXCEPTION 'Unsupported custom lifecycle step' USING ERRCODE='23514'; END IF;
 -- Bind write/read scope to actual saved meeting identities and immutable
 -- definition, not a user-supplied title, phase or field definition.
 SELECT value INTO saved_step FROM jsonb_array_elements((m.payload->>'template_snapshot_json')::jsonb->'steps')
  WHERE value->>'id'=p_step_id;
 IF saved_step IS NULL OR saved_step->>'phase' IS DISTINCT FROM phase
  OR saved_step->>'catalogId' IS DISTINCT FROM target->>'catalogId'
  OR saved_step->>'handler' IS DISTINCT FROM target->>'handler'
 THEN RAISE EXCEPTION 'Saved template step differs' USING ERRCODE='23514'; END IF;
 SELECT coalesce(jsonb_agg(j.value ORDER BY i.n,j.n),'[]'::jsonb) INTO fields
 FROM jsonb_array_elements(target->'sections') WITH ORDINALITY i(value,n)
 CROSS JOIN LATERAL jsonb_array_elements(i.value->'fields') WITH ORDINALITY j(value,n);
 IF jsonb_array_length(fields)=0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(fields) x
  WHERE coalesce(x.value->>'optionsSource','static')<>'static'
    OR coalesce(x.value->>'uiType','') NOT IN ('text','textarea','number','date','datetime','time','email','phone','select','searchable-select','radio','multiselect','checkbox','toggle')
    OR coalesce(x.value->'validation'->>'pattern','')<>'')
 THEN RAISE EXCEPTION 'Custom step requires additional field certification' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(fields) x
   WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(saved_step->'sections') z
    CROSS JOIN LATERAL jsonb_array_elements(z.value->'fields') y
    WHERE y.value->>'key'=x.value->>'key' AND y.value->>'id'=x.value->>'id'
      AND y.value->>'uiType'=x.value->>'uiType'
      AND y.value->'required' IS NOT DISTINCT FROM x.value->'required'
      AND y.value->'condition' IS NOT DISTINCT FROM x.value->'condition'
      AND y.value->'validation' IS NOT DISTINCT FROM x.value->'validation'
      AND y.value->'options' IS NOT DISTINCT FROM x.value->'options'
      AND coalesce(y.value->>'optionsSource','static')=coalesce(x.value->>'optionsSource','static')))
 OR (SELECT count(*) FROM jsonb_array_elements(saved_step->'sections') z CROSS JOIN LATERAL jsonb_array_elements(z.value->'fields') y)<>jsonb_array_length(fields)
 THEN RAISE EXCEPTION 'Saved template fields differ' USING ERRCODE='23514'; END IF;
 role_ok:=jsonb_typeof(target->'allowedRoles')='array' AND (
  (target->'allowedRoles' ? 'Chairperson' AND m.payload->>'chairperson_user_id'=a::text)
  OR (target->'allowedRoles' ? 'Company Secretary' AND m.payload->>'secretary_user_id'=a::text)
  OR (target->'allowedRoles' ? 'Organizer' AND m.payload->>'organizer_user_id'=a::text)
  OR (target->'allowedRoles' ? 'Administrator' AND m.created_by=a));
 IF NOT coalesce(role_ok,false) THEN RAISE EXCEPTION 'Configured step role denied' USING ERRCODE='42501'; END IF;
 writable:=coalesce(convay_private.has_permission('mtg_update'),false)
   AND convay_private.registry_authorized('bms.meetings','update')
   AND CASE phase WHEN 'during_meeting' THEN m.payload->>'approval_status'='In Progress'
        ELSE m.payload->>'approval_status' IN ('Awaiting Minutes','Completed','Minutes Approved') END;
 base_answers:=(m.payload->>'custom_fields_json')::jsonb;
 IF jsonb_typeof(base_answers) IS DISTINCT FROM 'object' OR octet_length(base_answers::text)>65536
 THEN RAISE EXCEPTION 'Saved meeting values unavailable' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.meeting_phase_answers x WHERE x.tenant_id=p_tenant_id
   AND x.meeting_record_id=p_record_id AND x.meeting_created_at=m.created_at
   AND (x.template_id<>p_template_id OR x.template_revision<>p_template_revision))
 THEN RAISE EXCEPTION 'Stored phase template version differs' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum(x.revision),0)::bigint INTO phase_rev FROM convay_private.meeting_phase_answers x
 WHERE x.tenant_id=p_tenant_id AND x.meeting_record_id=p_record_id AND x.meeting_created_at=m.created_at;
 all_answers:=base_answers;
 FOR old_answer IN SELECT * FROM convay_private.meeting_phase_answers x WHERE x.tenant_id=p_tenant_id
    AND x.meeting_record_id=p_record_id AND x.meeting_created_at=m.created_at ORDER BY x.step_id LOOP
   SELECT value INTO s FROM jsonb_array_elements(steps) WHERE value->>'id'=old_answer.step_id;
   IF s IS NULL THEN RAISE EXCEPTION 'Stored step no longer matches pinned version' USING ERRCODE='23514'; END IF;
   FOR f IN SELECT y.value FROM jsonb_array_elements(s->'sections') z CROSS JOIN LATERAL jsonb_array_elements(z.value->'fields') y LOOP
     all_answers:=all_answers-(f->>'key');
   END LOOP;
   all_answers:=all_answers||old_answer.answers;
   IF old_answer.step_id=p_step_id THEN step_rev:=old_answer.revision; END IF;
 END LOOP;
 IF p_action='commit' THEN
   expected_intent:=jsonb_build_object('tenant_id',p_tenant_id,'record_id',p_record_id,'created_at',m.created_at,
      'template_id',p_template_id,'template_revision',p_template_revision,'step_id',p_step_id,
      'meeting_revision',p_expected_meeting_revision,'phase_revision',p_expected_phase_revision,'answers',p_answers);
   SELECT * INTO receipt_row FROM convay_private.meeting_phase_answer_receipts r WHERE r.actor_id=a AND r.request_id=p_request_id;
   IF FOUND THEN
     IF receipt_row.intent IS DISTINCT FROM expected_intent THEN
       RAISE EXCEPTION 'Phase request intent differs' USING ERRCODE='22023'; END IF;
     RETURN receipt_row.receipt||'{"replayed":true}'::jsonb;
   END IF;
   IF NOT coalesce(writable,false) THEN RAISE EXCEPTION 'Meeting phase is not writable' USING ERRCODE='42501'; END IF;
   IF m.revision<>p_expected_meeting_revision OR phase_rev<>p_expected_phase_revision THEN
     RAISE EXCEPTION 'Stale meeting or phase revision' USING ERRCODE='40001'; END IF;
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_answers) k(key) WHERE NOT EXISTS(
     SELECT 1 FROM jsonb_array_elements(fields) x WHERE x.value->>'key'=k.key))
   THEN RAISE EXCEPTION 'Unknown or foreign step field' USING ERRCODE='22023'; END IF;
   FOR f IN SELECT value FROM jsonb_array_elements(fields) LOOP
     all_answers:=all_answers-(f->>'key');
   END LOOP;
   all_answers:=all_answers||p_answers;
 END IF;
 FOR f IN SELECT value FROM jsonb_array_elements(fields) LOOP
   v_key:=f->>'key'; v_value:=all_answers->v_key;
   IF NOT convay_private.meeting_phase_field_visible(f->'condition',all_answers) THEN
     IF p_action='commit' AND p_answers ? v_key THEN
       RAISE EXCEPTION 'Hidden field cannot be written' USING ERRCODE='23514'; END IF;
     CONTINUE;
   END IF;
   IF p_action='commit' THEN
     missing:=v_value IS NULL OR v_value='null'::jsonb OR v_value='[]'::jsonb
        OR (jsonb_typeof(v_value)='string' AND btrim(v_value#>>'{}')='');
     IF coalesce((f->>'required')::boolean,false) AND missing THEN
       RAISE EXCEPTION 'Required phase field missing: %',v_key USING ERRCODE='23514'; END IF;
     IF v_value IS NOT NULL THEN validation_values:=validation_values||jsonb_build_object(f->>'id',v_value); END IF;
     IF f ? 'condition' AND f->'condition'<>'null'::jsonb THEN
       SELECT y.value INTO dependency FROM jsonb_array_elements(steps) x
        CROSS JOIN LATERAL jsonb_array_elements(x.value->'sections') z
        CROSS JOIN LATERAL jsonb_array_elements(z.value->'fields') y
        WHERE y.value->>'key'=f->'condition'->>'fieldKey';
       IF dependency IS NULL THEN RAISE EXCEPTION 'Unknown field dependency' USING ERRCODE='23514'; END IF;
       IF all_answers ? (dependency->>'key') THEN
         validation_values:=validation_values||jsonb_build_object(dependency->>'id',all_answers->(dependency->>'key'));
       END IF;
     END IF;
   END IF;
   IF v_value IS NOT NULL THEN projected:=projected||jsonb_build_object(v_key,v_value); END IF;
 END LOOP;
 IF p_action='commit' THEN
   -- Validate with the existing certified SQL type/choice/condition validator.
   -- Requiredness is phase-scoped above: future phases are not completed here.
   PERFORM convay_private.validate_meeting_template_values(definition,validation_values,true,p_tenant_id);
   step_rev:=step_rev+1; phase_rev:=phase_rev+1;
   INSERT INTO convay_private.meeting_phase_answers(tenant_id,meeting_record_id,meeting_created_at,template_id,template_revision,step_id,revision,answers,updated_by)
   VALUES(p_tenant_id,p_record_id,m.created_at,p_template_id,p_template_revision,p_step_id,step_rev,projected,a)
   ON CONFLICT(tenant_id,meeting_record_id,meeting_created_at,step_id) DO UPDATE
      SET revision=excluded.revision,answers=excluded.answers,updated_by=excluded.updated_by,updated_at=clock_timestamp();
 END IF;
 result:=jsonb_build_object('state',CASE p_action WHEN 'commit' THEN 'committed' ELSE 'read' END,
    'tenant_id',p_tenant_id,'record_id',p_record_id,'meeting_id',m.payload->>'meeting_id',
    'template_id',p_template_id,'template_revision',p_template_revision,'step_id',p_step_id,'phase',phase,
    'meeting_revision',m.revision,'phase_revision',phase_rev,'step_revision',step_rev,
    'answers',projected,'can_write',coalesce(writable,false),'actor_id',a);
 IF p_action='commit' THEN
   result:=result||jsonb_build_object('request_id',p_request_id);
   INSERT INTO convay_private.meeting_phase_answer_receipts(actor_id,request_id,tenant_id,meeting_record_id,meeting_created_at,intent,receipt)
   VALUES(a,p_request_id,p_tenant_id,p_record_id,m.created_at,expected_intent,result);
   RETURN result||'{"replayed":false}'::jsonb;
 END IF;
 RETURN result;
END $phase$;
CREATE FUNCTION public.convay_meeting_phase_answers(
 p_action text,p_tenant_id uuid,p_record_id text,p_template_id uuid,p_template_revision integer,
 p_step_id text,p_request_id uuid,p_expected_meeting_revision bigint,p_expected_phase_revision bigint,p_answers jsonb
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.meeting_phase_answer_command(p_action,p_tenant_id,p_record_id,p_template_id,p_template_revision,
  p_step_id,p_request_id,p_expected_meeting_revision,p_expected_phase_revision,p_answers)
$api$;
REVOKE ALL ON FUNCTION convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb),
 public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb),
 public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb) TO authenticated;
COMMIT;
