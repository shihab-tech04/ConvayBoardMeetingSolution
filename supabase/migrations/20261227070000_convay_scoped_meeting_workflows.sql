-- AD-01–03. Explicitly activated, versioned meeting approval rules.
-- Existing and unconfigured requests keep their current behavior.
CREATE TABLE convay_private.meeting_workflow_definitions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id),
 current_version integer NOT NULL CHECK(current_version>0),revision integer NOT NULL DEFAULT 1 CHECK(revision>0),active_version integer,
 archived boolean NOT NULL DEFAULT false,created_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(active_version IS NULL OR active_version BETWEEN 1 AND current_version),
 CHECK(NOT archived OR active_version IS NULL)
);
CREATE UNIQUE INDEX meeting_workflow_one_active ON convay_private.meeting_workflow_definitions(tenant_id)
 WHERE active_version IS NOT NULL;
CREATE TABLE convay_private.meeting_workflow_versions (
 definition_id uuid NOT NULL REFERENCES convay_private.meeting_workflow_definitions(id),
 version integer NOT NULL CHECK(version>0),config jsonb NOT NULL,created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(definition_id,version)
);
CREATE TABLE convay_private.meeting_workflow_requests (
 tenant_id uuid NOT NULL,meeting_record_id text NOT NULL,
 definition_id uuid NOT NULL,definition_version integer NOT NULL,attempt integer NOT NULL CHECK(attempt>0),
 submitted_by uuid NOT NULL,next_step integer NOT NULL CHECK(next_step>0),
 state text NOT NULL CHECK(state IN ('Pending Approval','Revision Requested','Rejected','Approved')),
 PRIMARY KEY(tenant_id,meeting_record_id),
 FOREIGN KEY(definition_id,definition_version) REFERENCES convay_private.meeting_workflow_versions(definition_id,version)
);
CREATE TABLE convay_private.meeting_workflow_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tenant_id uuid NOT NULL,meeting_record_id text NOT NULL,
 definition_id uuid NOT NULL,definition_version integer NOT NULL,attempt integer NOT NULL,
 step integer NOT NULL,action text NOT NULL,actor_id uuid NOT NULL,reason text,
 snapshot jsonb,occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(definition_id,definition_version) REFERENCES convay_private.meeting_workflow_versions(definition_id,version)
);
CREATE TABLE convay_private.meeting_workflow_admin_requests (
 tenant_id uuid NOT NULL,actor_id uuid NOT NULL,request_id uuid NOT NULL,intent jsonb NOT NULL,result jsonb NOT NULL,
 PRIMARY KEY(tenant_id,actor_id,request_id)
);
CREATE TABLE convay_private.meeting_workflow_admin_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tenant_id uuid NOT NULL,definition_id uuid NOT NULL,
 action text NOT NULL,version integer NOT NULL,actor_id uuid NOT NULL,occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE convay_private.meeting_workflow_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_workflow_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_workflow_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_workflow_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_workflow_admin_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_workflow_admin_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_workflow_definitions,convay_private.meeting_workflow_versions,
 convay_private.meeting_workflow_requests,convay_private.meeting_workflow_events,
 convay_private.meeting_workflow_admin_requests,convay_private.meeting_workflow_admin_events
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.meeting_workflow_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Workflow history is immutable' USING errcode='23514'; END $$;
REVOKE ALL ON FUNCTION convay_private.meeting_workflow_immutable() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER workflow_version_immutable BEFORE UPDATE OR DELETE ON convay_private.meeting_workflow_versions
 FOR EACH ROW EXECUTE FUNCTION convay_private.meeting_workflow_immutable();
CREATE TRIGGER workflow_event_immutable BEFORE UPDATE OR DELETE ON convay_private.meeting_workflow_events
 FOR EACH ROW EXECUTE FUNCTION convay_private.meeting_workflow_immutable();
CREATE TRIGGER workflow_admin_event_immutable BEFORE UPDATE OR DELETE ON convay_private.meeting_workflow_admin_events
 FOR EACH ROW EXECUTE FUNCTION convay_private.meeting_workflow_immutable();

-- Reviewers must retain both active membership and the existing approval grant.
CREATE FUNCTION convay_private.meeting_workflow_reviewer(t uuid,u uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.user_profiles p
  JOIN convay_private.tenant_memberships m ON m.user_id=p.user_id
  JOIN convay_private.tenants w ON w.id=m.tenant_id
  WHERE p.user_id=u AND p.account_status='active' AND m.tenant_id=t AND m.membership_state='active'
   AND m.revoked_at IS NULL AND m.revision>0 AND w.lifecycle_state='active'
   AND (p.account_role='super_admin' OR EXISTS(
    SELECT 1 FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id
    JOIN public.convay_role_permissions rp ON rp.role_id=r.id
    JOIN public.convay_permissions c ON c.id=rp.permission_id
    WHERE ur.user_id=u AND r.status='Active' AND c.id='mtg_approve' AND c.status='Active')))
$$;
REVOKE ALL ON FUNCTION convay_private.meeting_workflow_reviewer(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.validate_meeting_workflow(t uuid,c jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE s jsonb; u jsonb; uid uuid; seen uuid[]; n integer:=0;
BEGIN
 IF jsonb_typeof(c) IS DISTINCT FROM 'object'
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(c) k WHERE k NOT IN ('name','steps','allow_self_approval','allow_revision','description'))
  OR length(btrim(coalesce(c->>'name',''))) NOT BETWEEN 3 AND 160
  OR jsonb_typeof(c->'allow_self_approval') IS DISTINCT FROM 'boolean'
  OR jsonb_typeof(c->'allow_revision') IS DISTINCT FROM 'boolean'
  OR length(coalesce(c->>'description',''))>2000 OR jsonb_typeof(c->'steps') IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'Invalid meeting workflow definition' USING errcode='22023'; END IF;
 IF jsonb_array_length(c->'steps') NOT BETWEEN 1 AND 20 THEN
  RAISE EXCEPTION 'One to twenty ordered approval steps required' USING errcode='22023'; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(c->'steps') LOOP
  n:=n+1;seen:='{}';
  IF jsonb_typeof(s) IS DISTINCT FROM 'object'
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(s) k WHERE k NOT IN ('name','approver_ids'))
   OR length(btrim(coalesce(s->>'name',''))) NOT BETWEEN 1 AND 120
   OR jsonb_typeof(s->'approver_ids') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'Invalid approval step' USING errcode='22023'; END IF;
  IF jsonb_array_length(s->'approver_ids') NOT BETWEEN 1 AND 100 THEN
   RAISE EXCEPTION 'At least one reviewer per step required' USING errcode='22023'; END IF;
  FOR u IN SELECT value FROM jsonb_array_elements(s->'approver_ids') LOOP
   IF jsonb_typeof(u)<>'string' OR (u#>>'{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   THEN RAISE EXCEPTION 'Canonical reviewer identity required' USING errcode='22023'; END IF;
   uid:=(u#>>'{}')::uuid;
   IF uid=ANY(seen) OR NOT convay_private.meeting_workflow_reviewer(t,uid) THEN
    RAISE EXCEPTION 'Duplicate or ineligible reviewer' USING errcode='23514'; END IF;
   seen:=array_append(seen,uid);
  END LOOP;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION convay_private.validate_meeting_workflow(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_meeting_workflow_admin(
 p_tenant uuid,p_action text,p_definition uuid,p_expected integer,p_request uuid,p_config jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid; d convay_private.meeting_workflow_definitions%ROWTYPE;
 prev convay_private.meeting_workflow_admin_requests%ROWTYPE; intent jsonb; result jsonb; cfg jsonb;
BEGIN
 IF p_tenant IS NULL OR p_action IS NULL OR p_action NOT IN ('list','read','history','save','activate','deactivate','archive')
 THEN RAISE EXCEPTION 'Invalid workflow operation' USING errcode='22023'; END IF;
 a:=convay_private.premeeting_actor(p_tenant,'admin_workflows');
 PERFORM convay_private.premeeting_actor(p_tenant,'admin_approvals');
 IF p_action='list' THEN
  RETURN jsonb_build_object('definitions',coalesce((SELECT jsonb_agg(jsonb_build_object(
   'id',d0.id,'current_version',d0.current_version,'revision',d0.revision,'active_version',d0.active_version,'archived',d0.archived,
   'config',v.config) ORDER BY d0.created_at,d0.id)
   FROM convay_private.meeting_workflow_definitions d0 JOIN convay_private.meeting_workflow_versions v
    ON v.definition_id=d0.id AND v.version=d0.current_version WHERE d0.tenant_id=p_tenant),'[]'::jsonb));
 END IF;
 IF p_action IN ('read','history') THEN
  SELECT * INTO d FROM convay_private.meeting_workflow_definitions WHERE id=p_definition AND tenant_id=p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workflow unavailable' USING errcode='42501'; END IF;
  IF p_action='history' THEN
   RETURN jsonb_build_object('id',d.id,'versions',coalesce((SELECT jsonb_agg(jsonb_build_object(
    'version',v.version,'config',v.config,'created_by',v.created_by,'created_at',v.created_at) ORDER BY v.version)
    FROM convay_private.meeting_workflow_versions v WHERE v.definition_id=d.id),'[]'::jsonb),
    'events',coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM convay_private.meeting_workflow_admin_events e
      WHERE e.tenant_id=p_tenant AND e.definition_id=d.id),'[]'::jsonb));
  END IF;
  SELECT config INTO cfg FROM convay_private.meeting_workflow_versions WHERE definition_id=d.id AND version=d.current_version;
  RETURN jsonb_build_object('id',d.id,'current_version',d.current_version,'revision',d.revision,'active_version',d.active_version,
   'archived',d.archived,'config',cfg);
 END IF;
 IF p_request IS NULL OR p_expected IS NULL OR p_expected<0 OR p_config IS NULL
  OR jsonb_typeof(p_config)<>'object' THEN RAISE EXCEPTION 'Request and revision required' USING errcode='22023'; END IF;
 intent:=jsonb_build_object('action',p_action,'definition',p_definition,'expected',p_expected,'config',p_config);
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-meeting-workflow:'||p_tenant::text,0));
 SELECT * INTO prev FROM convay_private.meeting_workflow_admin_requests
  WHERE tenant_id=p_tenant AND actor_id=a AND request_id=p_request;
 IF FOUND THEN
  IF prev.intent<>intent THEN RAISE EXCEPTION 'Request identity reused' USING errcode='22023'; END IF;
  RETURN prev.result||'{"replayed":true}'::jsonb;
 END IF;
 IF p_definition IS NOT NULL THEN
  SELECT * INTO d FROM convay_private.meeting_workflow_definitions WHERE id=p_definition AND tenant_id=p_tenant FOR UPDATE;
  IF NOT FOUND OR d.archived THEN RAISE EXCEPTION 'Workflow unavailable' USING errcode='42501'; END IF;
 END IF;
 IF coalesce(d.revision,0)<>p_expected THEN RAISE EXCEPTION 'Workflow changed' USING errcode='40001'; END IF;
 IF p_action='save' THEN
  PERFORM convay_private.validate_meeting_workflow(p_tenant,p_config);
  IF p_definition IS NULL THEN
   INSERT INTO convay_private.meeting_workflow_definitions(tenant_id,current_version,created_by)
    VALUES(p_tenant,1,a) RETURNING * INTO d;
  ELSE
   UPDATE convay_private.meeting_workflow_definitions SET current_version=current_version+1,revision=revision+1 WHERE id=d.id RETURNING * INTO d;
  END IF;
  INSERT INTO convay_private.meeting_workflow_versions VALUES(d.id,d.current_version,p_config,a,clock_timestamp());
 ELSIF p_definition IS NULL OR p_config<>'{}'::jsonb THEN
  RAISE EXCEPTION 'Existing workflow and empty configuration required' USING errcode='22023';
 ELSIF p_action='activate' THEN
  SELECT config INTO STRICT cfg FROM convay_private.meeting_workflow_versions
   WHERE definition_id=d.id AND version=d.current_version;
  PERFORM convay_private.validate_meeting_workflow(p_tenant,cfg);
  WITH retired AS (
   UPDATE convay_private.meeting_workflow_definitions SET active_version=NULL,revision=revision+1
    WHERE tenant_id=p_tenant AND active_version IS NOT NULL AND id<>d.id RETURNING id,current_version
  ) INSERT INTO convay_private.meeting_workflow_admin_events(tenant_id,definition_id,action,version,actor_id)
   SELECT p_tenant,id,'deactivate',current_version,a FROM retired;
  UPDATE convay_private.meeting_workflow_definitions SET active_version=current_version,revision=revision+1 WHERE id=d.id RETURNING * INTO d;
 ELSIF p_action='deactivate' THEN
  UPDATE convay_private.meeting_workflow_definitions SET active_version=NULL,revision=revision+1 WHERE id=d.id RETURNING * INTO d;
 ELSE
  IF d.active_version IS NOT NULL THEN RAISE EXCEPTION 'Deactivate workflow before archiving' USING errcode='23514'; END IF;
  UPDATE convay_private.meeting_workflow_definitions SET archived=true,revision=revision+1 WHERE id=d.id RETURNING * INTO d;
 END IF;
 INSERT INTO convay_private.meeting_workflow_admin_events(tenant_id,definition_id,action,version,actor_id)
  VALUES(p_tenant,d.id,p_action,d.current_version,a);
 result:=jsonb_build_object('id',d.id,'current_version',d.current_version,'revision',d.revision,'active_version',d.active_version,
  'archived',d.archived,'replayed',false);
 INSERT INTO convay_private.meeting_workflow_admin_requests VALUES(p_tenant,a,p_request,intent,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_meeting_workflow_admin(uuid,text,uuid,integer,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_meeting_workflow_admin(uuid,text,uuid,integer,uuid,jsonb) TO authenticated;

-- Compare the submitted content independently of the existing lifecycle stamps.
CREATE FUNCTION convay_private.meeting_workflow_content(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT p-ARRAY['approval_status','status','workflow_status','approval_remark','approved_by','approved_at',
  'revision_instructions','revision_requested_by','revision_requested_at','rejection_reason','rejected_by',
  'rejected_at','updated_by','updated_at','request_id']
$$;
REVOKE ALL ON FUNCTION convay_private.meeting_workflow_content(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.guard_meeting_workflow() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $workflow$
DECLARE r convay_private.meeting_workflow_requests%ROWTYPE;
 d convay_private.meeting_workflow_definitions%ROWTYPE; cfg jsonb; step_cfg jsonb;
 a uuid:=auth.uid(); t uuid; rec text; prior text; dest text; reason text; action text; n integer;
BEGIN
 IF TG_OP='DELETE' THEN t:=OLD.tenant_id;rec:=OLD.record_id;
 ELSE t:=NEW.tenant_id;rec:=NEW.record_id; END IF;
 IF t IS NULL OR (TG_OP='DELETE' AND OLD.entity_key<>'bms.meetings')
  OR (TG_OP<>'DELETE' AND NEW.entity_key<>'bms.meetings') THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
 END IF;
 SELECT * INTO r FROM convay_private.meeting_workflow_requests
  WHERE tenant_id=t AND meeting_record_id=rec FOR UPDATE;
 IF TG_OP='DELETE' THEN
  IF FOUND THEN RAISE EXCEPTION 'Governed meeting history cannot be deleted' USING errcode='23514'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' THEN prior:=OLD.payload->>'approval_status'; END IF;
 dest:=NEW.payload->>'approval_status';
 IF r.meeting_record_id IS NULL THEN
  -- Pin only a new submission. A request already pending before activation
  -- retains its original behavior and is never assigned a policy retroactively.
  IF TG_OP='UPDATE' AND prior NOT IN ('Draft','Revision Requested') THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('convay-meeting-workflow:'||t::text,0));
  SELECT * INTO d FROM convay_private.meeting_workflow_definitions
   WHERE tenant_id=t AND active_version IS NOT NULL AND NOT archived;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF dest='Draft' THEN RETURN NEW; END IF;
  IF dest IS DISTINCT FROM 'Pending Approval' THEN
   RAISE EXCEPTION 'An active workflow requires meeting submission for approval' USING errcode='23514'; END IF;
  IF a IS NULL THEN RAISE EXCEPTION 'Authenticated submitter required' USING errcode='42501'; END IF;
  PERFORM convay_private.premeeting_actor(t,CASE WHEN TG_OP='INSERT' THEN 'mtg_create' ELSE 'mtg_update' END);
  INSERT INTO convay_private.meeting_workflow_requests
   VALUES(t,rec,d.id,d.active_version,1,a,1,'Pending Approval');
  INSERT INTO convay_private.meeting_workflow_events
   (tenant_id,meeting_record_id,definition_id,definition_version,attempt,step,action,actor_id,snapshot)
   VALUES(t,rec,d.id,d.active_version,1,0,'submit',a,NEW.payload);
  RETURN NEW;
 END IF;
 SELECT v.config INTO STRICT cfg FROM convay_private.meeting_workflow_versions v
  WHERE v.definition_id=r.definition_id AND v.version=r.definition_version;
 IF prior IN ('Revision Requested','Draft') AND r.state='Revision Requested' THEN
  IF dest IN ('Draft','Revision Requested') THEN
   IF a IS DISTINCT FROM r.submitted_by THEN RAISE EXCEPTION 'Original submitter required to revise' USING errcode='42501'; END IF;
   PERFORM convay_private.premeeting_actor(t,'mtg_update');
   RETURN NEW;
  END IF;
  IF dest IS DISTINCT FROM 'Pending Approval' THEN
   RAISE EXCEPTION 'Revised meeting must be resubmitted' USING errcode='23514'; END IF;
  IF a IS DISTINCT FROM r.submitted_by THEN RAISE EXCEPTION 'Original submitter required to resubmit' USING errcode='42501'; END IF;
  PERFORM convay_private.premeeting_actor(t,'mtg_update');
  UPDATE convay_private.meeting_workflow_requests SET attempt=attempt+1,next_step=1,state='Pending Approval'
   WHERE tenant_id=t AND meeting_record_id=rec RETURNING * INTO r;
  INSERT INTO convay_private.meeting_workflow_events
   (tenant_id,meeting_record_id,definition_id,definition_version,attempt,step,action,actor_id,snapshot)
   VALUES(t,rec,r.definition_id,r.definition_version,r.attempt,0,'resubmit',a,NEW.payload);
  RETURN NEW;
 END IF;
 IF prior='Pending Approval' AND r.state='Pending Approval' THEN
  IF dest='Pending Approval' THEN
   IF NEW.payload IS DISTINCT FROM OLD.payload THEN
    RAISE EXCEPTION 'Pending meeting content cannot be edited' USING errcode='23514'; END IF;
   RETURN NEW;
  END IF;
  IF dest NOT IN ('Approved','Rejected','Revision Requested') OR dest IS NULL THEN
   RAISE EXCEPTION 'Required approval steps cannot be skipped' USING errcode='23514'; END IF;
  IF convay_private.meeting_workflow_content(NEW.payload) IS DISTINCT FROM
     convay_private.meeting_workflow_content(OLD.payload) THEN
   RAISE EXCEPTION 'Decision cannot change submitted content' USING errcode='23514'; END IF;
  IF (NEW.payload->'status' IS DISTINCT FROM OLD.payload->'status' AND NEW.payload->>'status' IS DISTINCT FROM dest)
   OR (NEW.payload->'workflow_status' IS DISTINCT FROM OLD.payload->'workflow_status'
       AND NEW.payload->>'workflow_status' IS DISTINCT FROM dest) THEN
   RAISE EXCEPTION 'Invalid meeting status alias' USING errcode='23514'; END IF;
  PERFORM convay_private.premeeting_actor(t,'mtg_approve');
  step_cfg:=cfg->'steps'->(r.next_step-1);
  IF a IS NULL OR NOT convay_private.meeting_workflow_reviewer(t,a)
   OR NOT (step_cfg->'approver_ids' ? a::text)
   OR (a=r.submitted_by AND NOT (cfg->>'allow_self_approval')::boolean) THEN
   RAISE EXCEPTION 'Current approval step does not permit this reviewer' USING errcode='42501'; END IF;
  IF dest='Revision Requested' AND NOT (cfg->>'allow_revision')::boolean THEN
   RAISE EXCEPTION 'Revision is not enabled for this workflow' USING errcode='23514'; END IF;
  reason:=nullif(btrim(CASE dest WHEN 'Rejected' THEN NEW.payload->>'rejection_reason'
    WHEN 'Revision Requested' THEN NEW.payload->>'revision_instructions' ELSE NEW.payload->>'approval_remark' END),'');
  IF (dest='Rejected' AND coalesce(length(reason),0)<5)
   OR (dest='Revision Requested' AND coalesce(length(reason),0)<10) OR length(coalesce(reason,''))>4000 THEN
   RAISE EXCEPTION 'Review reason required or too long' USING errcode='22023'; END IF;
  action:=CASE dest WHEN 'Approved' THEN 'approve' WHEN 'Rejected' THEN 'reject' ELSE 'request_revision' END;
  INSERT INTO convay_private.meeting_workflow_events
   (tenant_id,meeting_record_id,definition_id,definition_version,attempt,step,action,actor_id,reason)
   VALUES(t,rec,r.definition_id,r.definition_version,r.attempt,r.next_step,action,a,reason);
  n:=jsonb_array_length(cfg->'steps');
  IF dest='Approved' AND r.next_step<n THEN
   UPDATE convay_private.meeting_workflow_requests SET next_step=next_step+1
    WHERE tenant_id=t AND meeting_record_id=rec;
   NEW.payload:=OLD.payload;
  ELSE
   UPDATE convay_private.meeting_workflow_requests SET state=dest
    WHERE tenant_id=t AND meeting_record_id=rec;
  END IF;
  RETURN NEW;
 END IF;
 IF r.state='Approved' AND prior='Approved' THEN
  -- Scheduling and later lifecycle actions may stamp their own metadata.
  -- The approved substantive fields stay pinned to the submitted snapshot.
  IF EXISTS(SELECT 1 FROM unnest(ARRAY['id','meeting_id','meeting_reference','meeting_title','meeting_type',
    'committee','circle','purpose','description','notes','confidentiality','mode','time_zone','venue',
    'virtual_platform','virtual_link','organizer_user_id','secretary_user_id','chairperson_user_id',
    'organizer','secretary','chairperson','allow_proxy_attendance']) k
    WHERE NEW.payload->k IS DISTINCT FROM OLD.payload->k) THEN
   RAISE EXCEPTION 'Approved meeting content cannot be overwritten' USING errcode='23514'; END IF;
  IF dest NOT IN ('Approved','Scheduled','Cancelled','Postponed') THEN
   RAISE EXCEPTION 'Approved meeting cannot return to an unreviewed state' USING errcode='23514'; END IF;
 END IF;
 IF r.state IN ('Rejected','Revision Requested') AND prior IS DISTINCT FROM 'Revision Requested'
  AND prior IS DISTINCT FROM 'Draft' AND dest IS DISTINCT FROM prior THEN
  RAISE EXCEPTION 'Review state changed' USING errcode='23514'; END IF;
 RETURN NEW;
END $workflow$;
REVOKE ALL ON FUNCTION convay_private.guard_meeting_workflow() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_a0e_meeting_workflow BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.guard_meeting_workflow();

-- The existing approval RPC returns the actual stored result when a step is
-- intermediate, rather than claiming that the whole meeting was approved.
CREATE OR REPLACE FUNCTION convay_private.approve_meeting_request(p_record_id text,p_approval_remark text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE; data jsonb;
 clean_remark text:=nullif(btrim(coalesce(p_approval_remark,'')),'');
BEGIN
 IF auth.uid() IS NULL OR convay_private.has_permission('mtg_approve') IS NOT TRUE THEN
  RAISE EXCEPTION 'Meeting approval permission required' USING errcode='42501'; END IF;
 IF nullif(btrim(coalesce(p_record_id,'')),'') IS NULL THEN
  RAISE EXCEPTION 'A meeting ID is required' USING errcode='22023'; END IF;
 SELECT * INTO m FROM public.convay_entity_records
  WHERE entity_key='bms.meetings' AND record_id=btrim(p_record_id) FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'Meeting unavailable' USING errcode='42501'; END IF;
 PERFORM convay_private.premeeting_actor(m.tenant_id,'mtg_approve');
 IF lower(btrim(coalesce(m.payload->>'approval_status',''))) <> 'pending approval' THEN
  RAISE EXCEPTION 'Meeting is no longer pending approval' USING errcode='40001'; END IF;
 data:=jsonb_set(m.payload,'{approval_status}',to_jsonb('Approved'::text),true);
 IF clean_remark IS NOT NULL THEN data:=jsonb_set(data,'{approval_remark}',to_jsonb(clean_remark),true); END IF;
 UPDATE public.convay_entity_records SET payload=data
  WHERE entity_key='bms.meetings' AND record_id=m.record_id AND tenant_id IS NOT DISTINCT FROM m.tenant_id
  RETURNING payload INTO data;
 RETURN data;
END $$;

CREATE FUNCTION public.convay_meeting_workflow_status(p_tenant uuid,p_record text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid; r convay_private.meeting_workflow_requests%ROWTYPE; cfg jsonb; events jsonb;
BEGIN
 IF p_tenant IS NULL OR nullif(btrim(p_record),'') IS NULL THEN
  RAISE EXCEPTION 'Meeting scope required' USING errcode='22023'; END IF;
 a:=convay_private.premeeting_actor(p_tenant,'mtg_view');
 SELECT * INTO r FROM convay_private.meeting_workflow_requests
  WHERE tenant_id=p_tenant AND meeting_record_id=p_record;
 IF NOT FOUND THEN RETURN jsonb_build_object('configured',false); END IF;
 SELECT config INTO STRICT cfg FROM convay_private.meeting_workflow_versions
  WHERE definition_id=r.definition_id AND version=r.definition_version;
 IF a<>r.submitted_by AND convay_private.has_permission('admin_workflows') IS NOT TRUE
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(cfg->'steps') s
    WHERE s->'approver_ids' ? a::text) THEN
  RAISE EXCEPTION 'Workflow history unavailable' USING errcode='42501'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('attempt',e.attempt,'step',e.step,'action',e.action,
  'actor_id',e.actor_id,'reason',e.reason,'occurred_at',e.occurred_at) ORDER BY e.id),'[]'::jsonb)
  INTO events FROM convay_private.meeting_workflow_events e
  WHERE e.tenant_id=p_tenant AND e.meeting_record_id=p_record;
 RETURN jsonb_build_object('configured',true,'definition_id',r.definition_id,'version',r.definition_version,
  'attempt',r.attempt,'state',r.state,'next_step',r.next_step,'steps',cfg->'steps','events',events);
END $$;
REVOKE ALL ON FUNCTION public.convay_meeting_workflow_status(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_meeting_workflow_status(uuid,text) TO authenticated;
