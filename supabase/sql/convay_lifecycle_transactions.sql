-- SQL09 lifecycle candidate. Manual installation after premeeting and minutes review.
-- No tenant activation, provider dispatch, attendance-gate bypass or generic RPC replacement.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS convay_private.lifecycle_commands (
 actor_id uuid NOT NULL, request_id uuid NOT NULL, tenant_id uuid,
 intent jsonb NOT NULL, intent_hash text NOT NULL, receipt jsonb NOT NULL,
 PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE convay_private.lifecycle_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.lifecycle_commands FROM PUBLIC,anon,authenticated,service_role;
-- Private recipient jobs preserve the tenant registry activation guard.
CREATE TABLE IF NOT EXISTS convay_private.minutes_distribution_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delivery_id text NOT NULL, tenant_id uuid,
 meeting_record_id text NOT NULL, minutes_record_id text NOT NULL, minutes_revision bigint NOT NULL,
 user_id uuid NOT NULL, link_id text NOT NULL, link_revision bigint NOT NULL,
 queued_by uuid NOT NULL, queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','dispatching','sent','delivered','failed','unknown','cancelled')),
 revision bigint NOT NULL DEFAULT 1, provider_key text, lease_id uuid, lease_until timestamptz,
 provider_message_id text, provider_event_id text, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(delivery_id,user_id)
);
CREATE TABLE IF NOT EXISTS convay_private.minutes_distribution_adapters (
 provider_key text PRIMARY KEY CHECK(provider_key ~ '^[a-z0-9_-]{1,64}$'), enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS convay_private.minutes_distribution_events (
 event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 job_id uuid NOT NULL REFERENCES convay_private.minutes_distribution_jobs(id),
 previous_state text, state text NOT NULL, actor_id uuid, provider_event_id text,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS minutes_distribution_event_unique ON convay_private.minutes_distribution_events(job_id,provider_event_id) WHERE provider_event_id IS NOT NULL;
ALTER TABLE convay_private.minutes_distribution_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.minutes_distribution_adapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.minutes_distribution_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.minutes_distribution_jobs,convay_private.minutes_distribution_adapters,convay_private.minutes_distribution_events FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION convay_private.audit_minutes_distribution()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $audit$
BEGIN
 IF TG_OP='INSERT' THEN
  INSERT INTO convay_private.minutes_distribution_events(job_id,state,actor_id) VALUES(NEW.id,NEW.state,auth.uid());
 ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
  INSERT INTO convay_private.minutes_distribution_events(job_id,previous_state,state,actor_id,provider_event_id)
  VALUES(NEW.id,OLD.state,NEW.state,auth.uid(),NEW.provider_event_id);
 END IF;
 RETURN NEW;
END $audit$;
REVOKE ALL ON FUNCTION convay_private.audit_minutes_distribution() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS convay_minutes_distribution_audit ON convay_private.minutes_distribution_jobs;
CREATE TRIGGER convay_minutes_distribution_audit AFTER INSERT OR UPDATE ON convay_private.minutes_distribution_jobs
 FOR EACH ROW EXECUTE FUNCTION convay_private.audit_minutes_distribution();
-- Reuse the exact authoritative recipient resolution at publication and claim.
CREATE OR REPLACE FUNCTION convay_private.minutes_distribution_recipients(
 m public.convay_entity_records, roster jsonb, p_audience text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $audience$
DECLARE recipients jsonb; leadership text[]; body_id text; day text; matched_count integer; recipient jsonb;
BEGIN
 IF p_audience IS NULL OR p_audience NOT IN ('All Meeting Participants','Board & Committee Members Only','Governance Leadership Only')
 THEN RAISE EXCEPTION 'Invalid minutes distribution audience' USING ERRCODE='22023'; END IF;
  IF p_audience='All Meeting Participants' THEN
  SELECT jsonb_agg(v->>'user_id' ORDER BY v->>'user_id') INTO recipients FROM jsonb_array_elements(roster) v;
  ELSIF p_audience='Governance Leadership Only' THEN
   leadership:=ARRAY[m.payload->>'chairperson_user_id',m.payload->>'secretary_user_id',m.payload->>'organizer_user_id'];
   IF EXISTS(SELECT 1 FROM unnest(leadership) u WHERE u IS NULL OR NOT EXISTS(
       SELECT 1 FROM jsonb_array_elements(roster) v WHERE v->>'user_id'=u))
   THEN RAISE EXCEPTION 'Canonical leadership recipients incomplete' USING ERRCODE='23514'; END IF;
   SELECT jsonb_agg(v->>'user_id' ORDER BY v->>'user_id') INTO recipients FROM jsonb_array_elements(roster) v WHERE v->>'user_id'=ANY(leadership);
  ELSE
   day:=m.payload->>'meeting_date';
   IF coalesce(day,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'Meeting date required for membership audience' USING ERRCODE='23514'; END IF;
   PERFORM day::date;
   SELECT count(*) INTO matched_count FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies'
     AND b.tenant_id IS NOT DISTINCT FROM m.tenant_id AND (b.record_id=m.payload->>'committee' OR b.payload->>'body_id'=m.payload->>'committee');
   IF matched_count<>1 THEN RAISE EXCEPTION 'Canonical governance body required' USING ERRCODE='23514'; END IF;
   SELECT coalesce(b.payload->>'body_id',b.record_id) INTO body_id FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies'
     AND b.tenant_id IS NOT DISTINCT FROM m.tenant_id AND (b.record_id=m.payload->>'committee' OR b.payload->>'body_id'=m.payload->>'committee') FOR SHARE NOWAIT;
   recipients:='[]'::jsonb;
   FOR recipient IN SELECT value FROM jsonb_array_elements(roster) ORDER BY value->>'user_id' LOOP
    PERFORM 1 FROM public.convay_entity_records gm WHERE gm.entity_key='bms.governance_memberships'
     AND gm.tenant_id IS NOT DISTINCT FROM m.tenant_id AND gm.payload->>'gov_body_id'=body_id AND gm.payload->>'user_id'=recipient->>'user_id'
     ORDER BY gm.record_id FOR SHARE NOWAIT;
    SELECT count(*) INTO matched_count FROM public.convay_entity_records gm WHERE gm.entity_key='bms.governance_memberships'
     AND gm.tenant_id IS NOT DISTINCT FROM m.tenant_id AND gm.payload->>'gov_body_id'=body_id AND gm.payload->>'user_id'=recipient->>'user_id'
     AND gm.payload->>'status'='active' AND gm.payload->>'start_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND gm.payload->>'start_date'<=day
     AND (coalesce(gm.payload->>'end_date','')='' OR (gm.payload->>'end_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND gm.payload->>'end_date'>=day))
     AND gm.payload->>'membership_role' IN ('member','chair','secretary','vice_chair');
    IF matched_count>1 THEN RAISE EXCEPTION 'Ambiguous effective governance membership' USING ERRCODE='23514'; END IF;
    IF matched_count=1 THEN recipients:=recipients||jsonb_build_array(recipient->>'user_id'); END IF;
   END LOOP;
  END IF;
  IF coalesce(jsonb_array_length(recipients),0)=0 THEN RAISE EXCEPTION 'Verified recipients required' USING ERRCODE='23514'; END IF;
 RETURN recipients;
END $audience$;
REVOKE ALL ON FUNCTION convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION convay_private.commit_lifecycle_action(
 p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_expected_revision bigint,p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a uuid; m public.convay_entity_records%ROWTYPE; child public.convay_entity_records%ROWTYPE;
 prior convay_private.lifecycle_commands%ROWTYPE; intent jsonb; h text; result jsonb;
 mid text; actor_name text; at_time timestamptz; note text; target text; child_id text; event_id text;
 pct numeric; child_rev bigint; affected integer:=0; session_count integer:=0; retention integer;
 roster jsonb; recipients jsonb; signed_revisions jsonb; child_receipts jsonb:='[]'::jsonb;
 permission_code text; required_entity text; action_status text; mode_value text; prior_attendance_flag text; scoped_session_id text; body_id text; day text; matched_count integer; recipient jsonb; leadership text[];
BEGIN
 IF coalesce(p_action,'') NOT IN ('progress','adjourn','publish_minutes','archive')
 OR p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<1
 OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>65536
 THEN RAISE EXCEPTION 'Invalid lifecycle command' USING ERRCODE='22023'; END IF;
 permission_code:=CASE p_action WHEN 'progress' THEN 'act_update' WHEN 'adjourn' THEN 'mtg_start'
 ELSE 'mtg_update' END;
 a:=convay_private.premeeting_actor(p_tenant_id,permission_code);
 IF NOT convay_private.registry_authorized('bms.meetings','read') THEN
  RAISE EXCEPTION 'Meeting read permission required' USING ERRCODE='42501'; END IF;
 -- The only privileged operations are narrowly scoped below; existing business
 -- triggers still execute. Never grant a general-purpose privileged batch.
 IF p_action='progress' THEN
  IF NOT (convay_private.registry_authorized('bms.actionitems','read') AND
    convay_private.registry_authorized('bms.actionitems','update') AND
    convay_private.registry_authorized('bms.progressupdates','create') AND
    convay_private.registry_authorized('bms.progressupdates','read'))
  THEN RAISE EXCEPTION 'Action progress permission required' USING ERRCODE='42501'; END IF;
 ELSIF NOT convay_private.registry_authorized('bms.meetings','update') THEN
  RAISE EXCEPTION 'Meeting update permission required' USING ERRCODE='42501';
 END IF;
 IF p_action='adjourn' AND NOT convay_private.registry_authorized('bms.liveSessions','update') THEN
  RAISE EXCEPTION 'Session update permission required' USING ERRCODE='42501'; END IF;
 IF p_action IN ('publish_minutes','archive') AND NOT (
  convay_private.registry_authorized('bms.minutes','read') AND
  convay_private.registry_authorized('bms.minutes','update') AND
  convay_private.has_permission('min_approve'))
 THEN RAISE EXCEPTION 'Minutes approval permission required' USING ERRCODE='42501'; END IF;
 IF p_action='publish_minutes' AND NOT (
  convay_private.registry_authorized('bms.deliveries','create') AND convay_private.registry_authorized('bms.deliveries','read'))
 THEN RAISE EXCEPTION 'Distribution permission required' USING ERRCODE='42501'; END IF;
 intent:=jsonb_build_object('action',p_action,'tenant_id',p_tenant_id,'record_id',p_record_id,
  'expected_revision',p_expected_revision,'payload',p_payload);
 h:=encode(sha256(convert_to(intent::text,'UTF8')),'hex');
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(a::text||':lifecycle:'||p_request_id::text,0));
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 mid:=m.payload->>'meeting_id';
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Active actor required' USING ERRCODE='42501'; END IF;
 IF p_action IN ('adjourn','publish_minutes','archive') AND NOT (
   convay_private.is_meeting_leader(a,m.payload,m.created_by)
   OR (p_action<>'adjourn' AND m.payload->>'secretary_user_id'=a::text))
 THEN RAISE EXCEPTION 'Assigned meeting leadership required' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM convay_private.lifecycle_commands WHERE actor_id=a AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.intent IS DISTINCT FROM intent OR prior.intent_hash IS DISTINCT FROM h THEN
   RAISE EXCEPTION 'Lifecycle request intent differs' USING ERRCODE='22023'; END IF;
  RETURN prior.receipt||'{"replayed":true}'::jsonb;
 END IF;
 IF m.revision<>p_expected_revision THEN RAISE EXCEPTION 'Stale meeting revision' USING ERRCODE='40001'; END IF;
 note:=btrim(coalesce(p_payload->>'note',''));
 IF length(note)>4000 THEN RAISE EXCEPTION 'Note exceeds limit' USING ERRCODE='22023'; END IF;
 at_time:=clock_timestamp();
 IF p_action='progress' THEN
  IF p_payload - ARRAY['action_record_id','action_revision','status','progress_pct','note'] <> '{}'::jsonb
   OR coalesce(p_payload->>'action_revision','') !~ '^[1-9][0-9]{0,17}$'
   OR jsonb_typeof(p_payload->'progress_pct') IS DISTINCT FROM 'number'
   OR coalesce(p_payload->>'status','') NOT IN ('Open','In Progress','Overdue','Completed','Deferred')
   OR note='' THEN RAISE EXCEPTION 'Invalid action progress payload' USING ERRCODE='22023'; END IF;
  child_id:=p_payload->>'action_record_id'; child_rev:=(p_payload->>'action_revision')::bigint;
  pct:=(p_payload->>'progress_pct')::numeric; target:=p_payload->>'status';
  IF pct NOT BETWEEN 0 AND 100 THEN RAISE EXCEPTION 'Progress outside permitted range' USING ERRCODE='22023'; END IF;
  SELECT * INTO child FROM public.convay_entity_records WHERE entity_key='bms.actionitems'
   AND record_id=child_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND payload->>'meeting_id'=mid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Action unavailable' USING ERRCODE='42501'; END IF;
  IF child.revision<>child_rev THEN RAISE EXCEPTION 'Stale action revision' USING ERRCODE='40001'; END IF;
  IF (target='Completed' OR lower(coalesce(child.payload->>'action_status','')) IN ('completed','closed','done')
      OR lower(coalesce(child.payload->>'implementation_status','')) IN ('completed','closed','done')
      OR lower(coalesce(child.payload->>'completion_status','')) IN ('completed','closed','done'))
   AND NOT convay_private.has_permission('act_close') THEN RAISE EXCEPTION 'Action closure permission required' USING ERRCODE='42501'; END IF;
  event_id:='PRG-'||a::text||'-'||p_request_id::text;
  UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('progress',pct::text||'%',
    'implementation_status',target,'action_status',target,'completion_status',target,'updated_at',at_time)
    ||CASE WHEN target='Completed' THEN jsonb_build_object('completion_date',at_time::date) ELSE '{}'::jsonb END
   WHERE entity_key='bms.actionitems' AND record_id=child_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=child_rev RETURNING * INTO child;
  IF NOT FOUND OR child.revision<>child_rev+1 THEN RAISE EXCEPTION 'Action update incomplete' USING ERRCODE='55000'; END IF;
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
   VALUES('bms.progressupdates',event_id,p_tenant_id,jsonb_build_object('id',event_id,'update_id',event_id,
    'meeting_id',mid,'action_id',coalesce(child.payload->>'action_id',child.record_id),
    'updated_by',actor_name,'updated_by_user_id',a,'progress',pct::text||'%','status',target,
    'notes',note,'request_id',p_request_id,'created_at',at_time));
  result:=jsonb_build_object('progress_id',event_id,'action_record_id',child_id,'action_revision',child.revision,'action_status',target,'progress_pct',pct);
 ELSIF p_action='adjourn' THEN
  IF p_payload - ARRAY['note','seal_attendance'] <> '{}'::jsonb OR jsonb_typeof(p_payload->'seal_attendance') IS DISTINCT FROM 'boolean'
  THEN RAISE EXCEPTION 'Invalid adjournment payload' USING ERRCODE='22023'; END IF;
  IF coalesce(m.payload->>'approval_status','') NOT IN ('In Progress','Live','Ongoing') THEN
   RAISE EXCEPTION 'Meeting is not in progress' USING ERRCODE='23514'; END IF;
  -- The existing live worker is keyed by legacy unscoped meeting_id.
  mode_value:=coalesce(nullif(m.payload->>'mode',''),m.payload->>'meeting_mode','');
  IF mode_value NOT IN ('Physical','Virtual','Hybrid')
   OR (coalesce(m.payload->>'mode','')<>'' AND coalesce(m.payload->>'meeting_mode','')<>'' AND m.payload->>'mode'<>m.payload->>'meeting_mode')
  THEN RAISE EXCEPTION 'Meeting mode invalid or ambiguous' USING ERRCODE='23514'; END IF;
  IF mode_value IN ('Virtual','Hybrid') THEN
   IF p_tenant_id IS NOT NULL THEN
    -- Depend on the existing coordinated PR311 scoped attendance contract.
    -- Do not install its schema or enable either gate here.
    IF to_regclass('convay_private.live_attendance_company_gate') IS NULL
      OR to_regprocedure('convay_private.resolve_live_attendance_scope(uuid,text,text)') IS NULL
      OR to_regprocedure('public.convay_commit_live_attendance_scoped(uuid,text,text,text,bigint,text,boolean,text,uuid,text)') IS NULL
    THEN RAISE EXCEPTION 'Tenant online closure requires approved scoped live worker' USING ERRCODE='55000'; END IF;
    PERFORM 1 FROM convay_private.live_attendance_release_gate WHERE singleton=true AND enabled FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Authoritative attendance not enabled' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM convay_private.live_attendance_company_gate WHERE singleton=true AND enabled FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Company attendance not enabled' USING ERRCODE='42501'; END IF;
    SELECT active_session_id INTO STRICT scoped_session_id FROM convay_private.resolve_live_attendance_scope(p_tenant_id,p_record_id,NULL);
    IF scoped_session_id IS NULL THEN RAISE EXCEPTION 'Scoped live session required' USING ERRCODE='23514'; END IF;
    roster:=convay_private.premeeting_roster(m);
    PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.attendance' AND tenant_id=p_tenant_id
     AND payload->>'meeting_id'=mid AND payload->>'live_session_id'=scoped_session_id
     ORDER BY record_id FOR UPDATE;
    -- Earlier session attendance is historical. Never inherit or rewrite it.
    IF EXISTS(SELECT 1 FROM public.convay_entity_records ar WHERE ar.entity_key='bms.attendance' AND ar.tenant_id=p_tenant_id
     AND ar.payload->>'meeting_id'=mid AND ar.payload->>'live_session_id'=scoped_session_id AND
       (NOT EXISTS(SELECT 1 FROM jsonb_array_elements(roster) rr WHERE rr->>'user_id'=ar.payload->>'participant_id')
        OR NOT EXISTS(SELECT 1 FROM convay_private.live_attendance_commands c
          WHERE c.tenant_id=p_tenant_id AND c.session_id=scoped_session_id AND c.meeting_id=mid
           AND c.participant_id=ar.payload->>'participant_id' AND c.receipt->>'attendanceId'=ar.record_id
           AND c.receipt->>'attendanceRevision'=ar.revision::text AND c.next_status=ar.payload->>'attendance_status'
           AND c.receipt->>'attendanceMode'=ar.payload->>'attendance_mode')
        OR coalesce(ar.payload->>'attendance_mode','') NOT IN ('Online','In-Person')
        OR (mode_value='Virtual' AND ar.payload->>'attendance_mode'<>'Online')))
    THEN RAISE EXCEPTION 'Unverified scoped live attendance evidence' USING ERRCODE='23514'; END IF;
    IF EXISTS(SELECT 1 FROM public.convay_entity_records ar WHERE ar.entity_key='bms.attendance' AND ar.tenant_id=p_tenant_id
     AND ar.payload->>'meeting_id'=mid AND ar.payload->>'live_session_id'=scoped_session_id
     GROUP BY ar.payload->>'participant_id' HAVING count(*)>1)
    THEN RAISE EXCEPTION 'Duplicate scoped attendance identity' USING ERRCODE='23514'; END IF;
    IF EXISTS(SELECT 1 FROM public.convay_entity_records q WHERE q.entity_key IN ('bms.polls','bms.motions') AND q.tenant_id=p_tenant_id
       AND q.payload->>'meeting_id'=mid
       AND lower(coalesce(q.payload->>'poll_status',q.payload->>'motion_status',q.payload->>'status',q.payload->>'approval_status','')) IN ('open','active','voting','in progress'))
    THEN RAISE EXCEPTION 'Close active ballot before adjournment' USING ERRCODE='23514'; END IF;
    IF NOT (p_payload->>'seal_attendance')::boolean THEN RAISE EXCEPTION 'Online attendance must be sealed' USING ERRCODE='23514'; END IF;
   ELSE
    -- Existing accepted legacy-only closure; unchanged.

   PERFORM 1 FROM convay_private.live_attendance_release_gate WHERE singleton=true AND enabled FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Authoritative attendance not enabled' USING ERRCODE='42501'; END IF;
   IF (SELECT count(*) FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND (record_id=mid OR payload->>'meeting_id'=mid))<>1
    OR EXISTS(SELECT 1 FROM public.convay_entity_records WHERE entity_key IN ('bms.attendance','bms.liveSessions','bms.meetingParticipantLinks') AND payload->>'meeting_id'=mid AND tenant_id IS NOT NULL)
   THEN RAISE EXCEPTION 'Ambiguous live meeting scope' USING ERRCODE='23514'; END IF;
   roster:=convay_private.premeeting_roster(m);
   PERFORM 1 FROM public.convay_entity_records WHERE entity_key IN ('bms.attendance','bms.liveSessions')
    AND tenant_id IS NULL AND payload->>'meeting_id'=mid ORDER BY entity_key,record_id FOR UPDATE;
   IF (SELECT count(*) FROM public.convay_entity_records WHERE entity_key='bms.liveSessions' AND tenant_id IS NULL AND payload->>'meeting_id'=mid AND payload->>'session_status' IN ('active','paused'))<>1
   THEN RAISE EXCEPTION 'Exactly one live session required' USING ERRCODE='23514'; END IF;
   IF EXISTS(SELECT 1 FROM public.convay_entity_records ar WHERE ar.entity_key='bms.attendance' AND ar.tenant_id IS NULL AND ar.payload->>'meeting_id'=mid AND
      (NOT EXISTS(SELECT 1 FROM jsonb_array_elements(roster) rr WHERE rr->>'user_id'=ar.payload->>'participant_id')
       OR NOT EXISTS(SELECT 1 FROM convay_private.live_attendance_commands c WHERE c.meeting_id=mid AND c.participant_id=ar.payload->>'participant_id'
          AND c.receipt->>'attendanceId'=ar.record_id AND c.receipt->>'attendanceRevision'=ar.revision::text AND c.next_status=ar.payload->>'attendance_status')
       OR coalesce(ar.payload->>'attendance_mode','') NOT IN ('Online','In-Person')
       OR (mode_value='Virtual' AND ar.payload->>'attendance_mode'<>'Online')))
   THEN RAISE EXCEPTION 'Unverified live attendance evidence' USING ERRCODE='23514'; END IF;
   IF EXISTS(SELECT 1 FROM public.convay_entity_records ar WHERE ar.entity_key='bms.attendance' AND ar.tenant_id IS NULL
      AND ar.payload->>'meeting_id'=mid GROUP BY ar.payload->>'participant_id' HAVING count(*)>1)
   THEN RAISE EXCEPTION 'Duplicate attendance identity' USING ERRCODE='23514'; END IF;
   IF EXISTS(SELECT 1 FROM public.convay_entity_records q WHERE q.entity_key IN ('bms.polls','bms.motions') AND q.tenant_id IS NULL AND q.payload->>'meeting_id'=mid
      AND lower(coalesce(q.payload->>'poll_status',q.payload->>'motion_status',q.payload->>'status',q.payload->>'approval_status','')) IN ('open','active','voting','in progress'))
   THEN RAISE EXCEPTION 'Close active ballot before adjournment' USING ERRCODE='23514'; END IF;
   IF NOT (p_payload->>'seal_attendance')::boolean THEN RAISE EXCEPTION 'Online attendance must be sealed' USING ERRCODE='23514'; END IF;
   END IF;
  END IF;
  IF (p_payload->>'seal_attendance')::boolean THEN
   IF NOT convay_private.registry_authorized('bms.attendance','update') THEN RAISE EXCEPTION 'Attendance permission required' USING ERRCODE='42501'; END IF;
   IF mode_value IN ('Virtual','Hybrid') THEN
    -- Existing trusted worker guard, only inside the authorized narrow operation.
    prior_attendance_flag:=current_setting('convay.authorized_live_attendance_write',true);
    PERFORM set_config('convay.authorized_live_attendance_write','true',true);
    UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('signed','Yes')
      ||CASE WHEN payload->>'attendance_status' IN ('Present','Temporarily Away') THEN
       jsonb_build_object('attendance_status','Left','check_out_time',at_time,'recorded_by_user_id',a)
       ELSE '{}'::jsonb END
     WHERE entity_key='bms.attendance' AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND payload->>'meeting_id'=mid
       AND (p_tenant_id IS NULL OR payload->>'live_session_id'=scoped_session_id);
    GET DIAGNOSTICS affected=ROW_COUNT;
    PERFORM set_config('convay.authorized_live_attendance_write',coalesce(prior_attendance_flag,''),true);
   ELSE
   UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('check_out_time',at_time,'signed','Yes')
    WHERE entity_key='bms.attendance' AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND payload->>'meeting_id'=mid
    AND coalesce(payload->>'check_out_time','')='';
   GET DIAGNOSTICS affected=ROW_COUNT;
   END IF;
  END IF;
  UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('session_status','ended','ended_at',at_time,'ended_by',a)
   WHERE entity_key='bms.liveSessions' AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND payload->>'meeting_id'=mid
   AND payload->>'session_status' IN ('active','paused')
   AND (scoped_session_id IS NULL OR record_id=scoped_session_id);
  GET DIAGNOSTICS session_count=ROW_COUNT;
  IF scoped_session_id IS NOT NULL THEN
   IF session_count<>1 THEN RAISE EXCEPTION 'Scoped session changed during adjournment' USING ERRCODE='40001'; END IF;
   -- Invalidate only this session's quorum, retaining historical counts.
   UPDATE convay_private.live_quorum_snapshots SET met=false,revision=revision+1,updated_at=clock_timestamp()
    WHERE tenant_id=p_tenant_id AND meeting_id=mid AND session_id=scoped_session_id AND met=true;
  END IF;
  UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('approval_status','Awaiting Minutes',
   'ended_at',at_time,'adjournment_closing_note',note,'updated_at',at_time)
   WHERE entity_key='bms.meetings' AND record_id=p_record_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=p_expected_revision RETURNING * INTO m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Adjournment incomplete' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('attendance_sealed',affected,'sessions_ended',session_count,'approval_status','Awaiting Minutes');
  IF scoped_session_id IS NOT NULL THEN result:=result||jsonb_build_object('session_id',scoped_session_id); END IF;
 ELSIF p_action='publish_minutes' THEN
  IF p_payload - ARRAY['minutes_record_id','minutes_revision','audience','note'] <> '{}'::jsonb
   OR coalesce(p_payload->>'minutes_revision','') !~ '^[1-9][0-9]{0,17}$'
   OR coalesce(p_payload->>'audience','') NOT IN ('All Meeting Participants','Board & Committee Members Only','Governance Leadership Only')
  THEN RAISE EXCEPTION 'Invalid minutes distribution audience' USING ERRCODE='22023'; END IF;
  IF coalesce(m.payload->>'approval_status','') NOT IN ('Awaiting Minutes','Completed','Minutes Approved')
  THEN RAISE EXCEPTION 'Meeting not eligible for minutes publication' USING ERRCODE='23514'; END IF;
  child_id:=p_payload->>'minutes_record_id'; child_rev:=(p_payload->>'minutes_revision')::bigint;
  SELECT * INTO child FROM public.convay_entity_records WHERE entity_key='bms.minutes' AND record_id=child_id
   AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND payload->>'meeting_id'=mid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Minutes unavailable' USING ERRCODE='42501'; END IF;
  IF child.revision<>child_rev THEN RAISE EXCEPTION 'Stale minutes revision' USING ERRCODE='40001'; END IF;
  IF coalesce(child.payload->>'approval_status','') NOT IN ('Approved','Signed','Archived') THEN
   RAISE EXCEPTION 'Approved or signed minutes required' USING ERRCODE='23514'; END IF;
  roster:=convay_private.premeeting_roster(m);
  recipients:=convay_private.minutes_distribution_recipients(m,roster,p_payload->>'audience');
  IF child.payload->>'approval_status'='Approved' THEN
   UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Signed"}'::jsonb
    WHERE entity_key='bms.minutes' AND record_id=child_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=child_rev RETURNING * INTO child;
   IF NOT FOUND OR child.payload->>'approval_status'<>'Signed' THEN RAISE EXCEPTION 'Signing incomplete' USING ERRCODE='55000'; END IF;
  END IF;
  event_id:='DLV-MIN-'||a::text||'-'||p_request_id::text;
  INSERT INTO convay_private.minutes_distribution_jobs(delivery_id,tenant_id,meeting_record_id,minutes_record_id,minutes_revision,user_id,link_id,link_revision,queued_by)
  SELECT event_id,p_tenant_id,p_record_id,child_id,child.revision,(v->>'user_id')::uuid,v->>'link_id',(v->>'link_revision')::bigint,a
  FROM jsonb_array_elements(roster) v WHERE recipients ? (v->>'user_id');
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>jsonb_array_length(recipients) THEN RAISE EXCEPTION 'Distribution roster changed' USING ERRCODE='55000'; END IF;
  -- Preserve legacy registry log; existing company tenant insert guard stays.
  IF p_tenant_id IS NULL THEN
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
   VALUES('bms.deliveries',event_id,p_tenant_id,jsonb_build_object('id',event_id,'delivery_id',event_id,'meeting_id',mid,
   'meeting_title',m.payload->>'meeting_title','minutes_id',child_id,'minutes_revision',child.revision,
   'delivery_type','minutes_publication','delivery_status','Queued','audience',p_payload->>'audience',
   'recipient_user_ids',recipients,'recipient_count',jsonb_array_length(recipients),'sent_by',actor_name,
   'queued_by_user_id',a,'notes',note,'request_id',p_request_id,'created_at',at_time));
  END IF;
  IF m.payload->>'approval_status'='Awaiting Minutes' THEN
   UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('approval_status','Minutes Approved','updated_at',at_time)
    WHERE entity_key='bms.meetings' AND record_id=p_record_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=p_expected_revision RETURNING * INTO m;
   IF NOT FOUND THEN RAISE EXCEPTION 'Meeting publication transition incomplete' USING ERRCODE='55000'; END IF;
  END IF;
  result:=jsonb_build_object('delivery_id',event_id,'delivery_status','Queued','minutes_id',child_id,
   'minutes_revision',child.revision,'minutes_status',child.payload->>'approval_status','recipient_count',jsonb_array_length(recipients));
 ELSE
  IF p_payload - ARRAY['minutes_revisions','note'] <> '{}'::jsonb OR jsonb_typeof(p_payload->'minutes_revisions') IS DISTINCT FROM 'object'
  THEN RAISE EXCEPTION 'Exact archive minutes revisions required' USING ERRCODE='22023'; END IF;
  IF coalesce(m.payload->>'approval_status','') NOT IN ('Completed','Minutes Approved','Cancelled')
  THEN RAISE EXCEPTION 'Meeting not eligible for archive' USING ERRCODE='23514'; END IF;
  IF coalesce(m.payload->>'archive_retention_years','7') !~ '^[1-9][0-9]{0,2}$' THEN
   RAISE EXCEPTION 'Stored retention policy invalid' USING ERRCODE='23514'; END IF;
  retention:=coalesce((m.payload->>'archive_retention_years')::integer,7);
  PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.minutes' AND tenant_id IS NOT DISTINCT FROM p_tenant_id
   AND payload->>'meeting_id'=mid ORDER BY record_id FOR UPDATE;
  SELECT coalesce(jsonb_object_agg(record_id,revision),'{}'::jsonb) INTO signed_revisions
   FROM public.convay_entity_records WHERE entity_key='bms.minutes' AND tenant_id IS NOT DISTINCT FROM p_tenant_id
   AND payload->>'meeting_id'=mid AND payload->>'approval_status'='Signed';
  IF signed_revisions IS DISTINCT FROM p_payload->'minutes_revisions' THEN
   RAISE EXCEPTION 'Archive minutes revisions changed' USING ERRCODE='40001'; END IF;
  IF coalesce(m.payload->'archive_require_approved_minutes','true'::jsonb)<>'false'::jsonb
   AND m.payload->>'approval_status'<>'Cancelled' AND NOT EXISTS(SELECT 1 FROM public.convay_entity_records
    WHERE entity_key='bms.minutes' AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND payload->>'meeting_id'=mid
    AND payload->>'approval_status' IN ('Signed','Archived'))
  THEN RAISE EXCEPTION 'Final minutes required' USING ERRCODE='23514'; END IF;
  FOR child IN SELECT * FROM public.convay_entity_records WHERE entity_key='bms.minutes'
   AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND payload->>'meeting_id'=mid AND payload->>'approval_status'='Signed'
   ORDER BY record_id LOOP
   UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Archived"}'::jsonb
    WHERE entity_key='bms.minutes' AND record_id=child.record_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=child.revision RETURNING * INTO child;
   IF NOT FOUND OR child.payload->>'approval_status'<>'Archived' THEN RAISE EXCEPTION 'Minutes archive incomplete' USING ERRCODE='55000'; END IF;
   child_receipts:=child_receipts||jsonb_build_array(jsonb_build_object('minutes_id',child.record_id,'revision',child.revision));
  END LOOP;
  UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('approval_status','Archived','archived_at',at_time,
   'archive_retention_years',retention,'archive_legal_hold_note',note,'updated_at',at_time)
   WHERE entity_key='bms.meetings' AND record_id=p_record_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=p_expected_revision RETURNING * INTO m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Archive incomplete' USING ERRCODE='55000'; END IF;
  -- Existing entity_changes trigger records canonical actor/time and before/after.
  -- Do not fabricate a writable bms.audit row (registry explicitly denies it).
  result:=jsonb_build_object('approval_status','Archived','retention_years',retention,'archived_minutes',child_receipts);
 END IF;
 result:=result||jsonb_build_object('state','committed','action',p_action,'request_id',p_request_id,
  'tenant_id',p_tenant_id,'record_id',p_record_id,'meeting_revision',m.revision,'actor_id',a,'recorded_at',at_time);
 INSERT INTO convay_private.lifecycle_commands(actor_id,request_id,tenant_id,intent,intent_hash,receipt)
 VALUES(a,p_request_id,p_tenant_id,intent,h,result);
 RETURN result||'{"replayed":false}'::jsonb;
END $fn$;
CREATE OR REPLACE FUNCTION public.convay_commit_lifecycle_action(p_action text,p_tenant_id uuid,p_record_id text,
 p_request_id uuid,p_expected_revision bigint,p_payload jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.commit_lifecycle_action(p_action,p_tenant_id,p_record_id,p_request_id,p_expected_revision,p_payload)
$api$;
REVOKE ALL ON FUNCTION convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb),
 public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb),
 public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb) TO authenticated;

-- Authorized readback without direct private-table grants.
CREATE OR REPLACE FUNCTION convay_private.read_minutes_distribution(p_tenant_id uuid,p_record_id text,p_delivery_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $read$
DECLARE m public.convay_entity_records%ROWTYPE;
BEGIN
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 IF NOT convay_private.registry_authorized('bms.deliveries','read') OR NOT (
  convay_private.is_meeting_leader(auth.uid(),m.payload,m.created_by) OR m.payload->>'secretary_user_id'=auth.uid()::text)
 THEN RAISE EXCEPTION 'Distribution read denied' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('delivery_id',p_delivery_id,'record_id',p_record_id,'items',coalesce(
  (SELECT jsonb_agg(jsonb_build_object('id',j.id,'user_id',j.user_id,'state',j.state,'revision',j.revision,'minutes_revision',j.minutes_revision) ORDER BY j.user_id)
   FROM convay_private.minutes_distribution_jobs j WHERE j.delivery_id=p_delivery_id AND j.meeting_record_id=p_record_id AND j.tenant_id IS NOT DISTINCT FROM p_tenant_id),'[]'::jsonb));
END $read$;
CREATE OR REPLACE FUNCTION public.convay_read_minutes_distribution(p_tenant_id uuid,p_record_id text,p_delivery_id text)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $readapi$
 SELECT convay_private.read_minutes_distribution(p_tenant_id,p_record_id,p_delivery_id)
$readapi$;
REVOKE ALL ON FUNCTION convay_private.read_minutes_distribution(uuid,text,text),public.convay_read_minutes_distribution(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.read_minutes_distribution(uuid,text,text),public.convay_read_minutes_distribution(uuid,text,text) TO authenticated;

-- Service-only provider-neutral boundary. No approved adapter is installed.
-- Dispatch carries immutable notice identity, not confidential minutes bytes.
CREATE OR REPLACE FUNCTION public.convay_minutes_delivery_worker(p_action text,p_provider text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $worker$
DECLARE j convay_private.minutes_distribution_jobs%ROWTYPE; m public.convay_entity_records%ROWTYPE; n public.convay_entity_records%ROWTYPE;
 email text; lease uuid; ns text; msg text; evt text; audience text; roster jsonb; recipients jsonb; allowed boolean:=true;
BEGIN
 IF current_setting('request.jwt.claim.role',true) IS DISTINCT FROM 'service_role' AND coalesce(auth.jwt()->>'role','')<>'service_role'
 THEN RAISE EXCEPTION 'Trusted delivery service required' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM convay_private.minutes_distribution_adapters WHERE provider_key=p_provider AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approved minutes provider unavailable' USING ERRCODE='42501'; END IF;
 IF coalesce(p_action,'') NOT IN ('claim','settle','callback') OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid worker operation' USING ERRCODE='22023'; END IF;
 IF p_action='claim' THEN
  IF p_payload<>'{}'::jsonb THEN RAISE EXCEPTION 'Invalid claim payload' USING ERRCODE='22023'; END IF;
  UPDATE convay_private.minutes_distribution_jobs SET state='unknown',revision=revision+1,updated_at=clock_timestamp()
   WHERE state='dispatching' AND provider_key=p_provider AND lease_until<clock_timestamp();
  SELECT * INTO j FROM convay_private.minutes_distribution_jobs WHERE state='queued' ORDER BY queued_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN '{"state":"empty"}'::jsonb; END IF;
  SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=j.meeting_record_id AND tenant_id IS NOT DISTINCT FROM j.tenant_id FOR SHARE NOWAIT;
  SELECT * INTO n FROM public.convay_entity_records WHERE entity_key='bms.minutes' AND record_id=j.minutes_record_id AND tenant_id IS NOT DISTINCT FROM j.tenant_id AND revision=j.minutes_revision FOR SHARE NOWAIT;
  IF m.record_id IS NULL OR n.record_id IS NULL OR n.payload->>'meeting_id' IS DISTINCT FROM m.payload->>'meeting_id'
    OR coalesce(n.payload->>'approval_status','') NOT IN ('Signed','Archived')
    OR coalesce(m.payload->>'approval_status','') NOT IN ('Completed','Minutes Approved','Archived')
    OR (j.tenant_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM convay_private.tenants WHERE id=j.tenant_id AND lifecycle_state='active'))
  THEN allowed:=false; END IF;
  IF allowed THEN
   PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.meetingParticipantLinks' AND record_id=j.link_id
    AND revision=j.link_revision AND tenant_id IS NOT DISTINCT FROM j.tenant_id AND payload->>'user_id'=j.user_id::text
    AND payload->>'meeting_id'=m.payload->>'meeting_id' FOR SHARE NOWAIT;
   IF NOT FOUND THEN allowed:=false; END IF;
  END IF;
  IF allowed THEN
   BEGIN PERFORM convay_private.premeeting_member(j.tenant_id,j.user_id);
   EXCEPTION WHEN insufficient_privilege THEN allowed:=false; END;
  END IF;
  IF allowed THEN
   -- Persisted command intent is the authority; do not trust a provider's audience.
   SELECT c.intent->'payload'->>'audience' INTO audience
   FROM convay_private.lifecycle_commands c
   WHERE c.actor_id=j.queued_by AND c.tenant_id IS NOT DISTINCT FROM j.tenant_id
     AND c.intent->>'action'='publish_minutes' AND c.intent->>'record_id'=j.meeting_record_id
     AND c.receipt->>'delivery_id'=j.delivery_id AND c.receipt->>'minutes_id'=j.minutes_record_id;
   BEGIN
    roster:=convay_private.premeeting_roster(m);
    recipients:=convay_private.minutes_distribution_recipients(m,roster,audience);
    allowed:=coalesce(recipients ? j.user_id::text,false);
   EXCEPTION WHEN insufficient_privilege OR check_violation OR invalid_parameter_value THEN allowed:=false;
   END;
  END IF;
  SELECT u.email INTO email FROM auth.users u JOIN public.user_profiles p ON p.user_id=u.id
   WHERE u.id=j.user_id AND u.email_confirmed_at IS NOT NULL AND p.account_status='active';
  IF NOT allowed OR nullif(email,'') IS NULL THEN
   UPDATE convay_private.minutes_distribution_jobs SET state='cancelled',revision=revision+1,updated_at=clock_timestamp() WHERE id=j.id;
   RETURN jsonb_build_object('id',j.id,'state','cancelled');
  END IF;
  lease:=gen_random_uuid();
  UPDATE convay_private.minutes_distribution_jobs SET state='dispatching',provider_key=p_provider,lease_id=lease,
    lease_until=clock_timestamp()+interval '5 minutes',revision=revision+1,updated_at=clock_timestamp() WHERE id=j.id;
  RETURN jsonb_build_object('id',j.id,'state','dispatching','lease_id',lease,'recipient_email',email,'delivery_id',j.delivery_id,
    'tenant_id',j.tenant_id,'meeting_record_id',j.meeting_record_id,'minutes_record_id',j.minutes_record_id,'minutes_revision',j.minutes_revision,
    'provider_idempotency_key',j.id::text);
 END IF;
 IF coalesce(p_payload->>'id','') !~ '^[0-9a-f-]{36}$' THEN RAISE EXCEPTION 'Invalid job identity' USING ERRCODE='22023'; END IF;
 SELECT * INTO j FROM convay_private.minutes_distribution_jobs WHERE id=(p_payload->>'id')::uuid AND provider_key=p_provider FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Distribution job unavailable' USING ERRCODE='42501'; END IF;
 ns:=p_payload->>'state';msg:=nullif(p_payload->>'provider_message_id','');evt:=nullif(p_payload->>'provider_event_id','');
 IF p_action='settle' THEN
  IF j.lease_id IS NULL OR j.lease_id::text IS DISTINCT FROM p_payload->>'lease_id' THEN RAISE EXCEPTION 'Distribution lease mismatch' USING ERRCODE='42501'; END IF;
  IF j.state=ns AND j.provider_message_id IS NOT DISTINCT FROM msg AND ns IN ('sent','failed','unknown') THEN
   RETURN jsonb_build_object('id',j.id,'state',j.state,'revision',j.revision,'replayed',true); END IF;
  IF j.state NOT IN ('dispatching','unknown') OR coalesce(ns,'') NOT IN ('sent','failed','unknown')
    OR (ns='sent' AND (msg IS NULL OR length(msg)>240)) OR (ns<>'sent' AND msg IS NOT NULL)
  THEN RAISE EXCEPTION 'Invalid dispatch evidence' USING ERRCODE='23514'; END IF;
  UPDATE convay_private.minutes_distribution_jobs SET state=ns,provider_message_id=msg,revision=revision+1,updated_at=clock_timestamp() WHERE id=j.id RETURNING * INTO j;
 ELSE
  IF coalesce(ns,'') NOT IN ('delivered','failed') OR evt IS NULL OR length(evt)>240 OR msg IS NULL OR msg IS DISTINCT FROM j.provider_message_id
  THEN RAISE EXCEPTION 'Invalid callback evidence' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM convay_private.minutes_distribution_events e WHERE e.job_id=j.id AND e.provider_event_id=evt AND e.state=ns)
   THEN RETURN jsonb_build_object('id',j.id,'state',j.state,'revision',j.revision,'replayed',true); END IF;
  IF j.state<>'sent' THEN RAISE EXCEPTION 'Callback state mismatch' USING ERRCODE='23514'; END IF;
  UPDATE convay_private.minutes_distribution_jobs SET state=ns,provider_event_id=evt,revision=revision+1,updated_at=clock_timestamp() WHERE id=j.id RETURNING * INTO j;
 END IF;
 RETURN jsonb_build_object('id',j.id,'state',j.state,'revision',j.revision,'replayed',false);
END $worker$;
REVOKE ALL ON FUNCTION public.convay_minutes_delivery_worker(text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_minutes_delivery_worker(text,text,jsonb) TO service_role;


-- Scope existing privileged online workers; preserve signatures, grants and release gate.
-- Legacy attendance RPC boundary: company-owned persistence remains unactivated.
-- A trusted service key is not a tenant authorization or a choice of meeting.
-- Lock and verify the legacy root, then scope every worker query to NULL tenant.
CREATE OR REPLACE FUNCTION convay_private.require_legacy_live_scope(p_meeting_id text)
RETURNS public.convay_entity_records LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $legacy_scope$
DECLARE m public.convay_entity_records%ROWTYPE; mid text;
BEGIN
 IF NOT coalesce(convay_private.legacy_unscoped_authorized(),false) THEN
  RAISE EXCEPTION 'Legacy attendance scope denied' USING ERRCODE='42501'; END IF;
 IF p_meeting_id IS NULL OR p_meeting_id !~ '^[A-Za-z0-9_-]{1,180}$' THEN
  RAISE EXCEPTION 'Invalid meeting identity' USING ERRCODE='22023'; END IF;
 SELECT * INTO m FROM public.convay_entity_records x
 WHERE x.entity_key='bms.meetings' AND x.tenant_id IS NULL
   AND (x.record_id=p_meeting_id OR x.payload->>'meeting_id'=p_meeting_id)
 ORDER BY x.record_id LIMIT 1 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Legacy meeting unavailable' USING ERRCODE='42501'; END IF;
 mid:=coalesce(nullif(m.payload->>'meeting_id',''),m.record_id);
 IF (SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
   AND (x.record_id IN (p_meeting_id,mid) OR x.payload->>'meeting_id' IN (p_meeting_id,mid) OR x.payload->>'id' IN (p_meeting_id,mid)))<>1
  OR EXISTS(SELECT 1 FROM public.convay_entity_records x
   WHERE x.tenant_id IS NOT NULL AND x.entity_key IN ('bms.meetingParticipantLinks','bms.liveSessions','bms.attendance','bms.quorum','bms.votes')
     AND x.payload->>'meeting_id'=mid)
 THEN RAISE EXCEPTION 'Ambiguous live meeting scope' USING ERRCODE='42501'; END IF;
 RETURN m;
END $legacy_scope$;
REVOKE ALL ON FUNCTION convay_private.require_legacy_live_scope(text) FROM PUBLIC,anon,authenticated,service_role;

create or replace function public.convay_commit_live_attendance(
  p_actor_id uuid, p_meeting_id text, p_participant_id text,
  p_next_status text, p_expected_revision bigint, p_request_id text,
  p_provider_confirmed boolean, p_attendance_mode text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_meeting record;
  v_previous record;
  v_existing record;
  v_session_count integer;
  v_link_count integer;
  v_link jsonb;
  v_rule jsonb;
  v_state record;
  v_actor_name text;
  v_account_role text;
  v_participant_name text;
  v_actual_mid text;
  v_mode text;
  v_actor_can_join boolean;
  v_actor_can_attend boolean;
  v_actor_is_leader boolean;
  v_role text;
  v_required_roles text[] := array[]::text[];
  v_required_roles_met boolean := true;
  v_key text;
  v_att_id text;
  v_att_revision bigint;
  v_payload jsonb;
  v_quorum_revision bigint;
  v_total integer;
  v_present integer;
  v_min integer;
  v_percent numeric;
  v_required integer;
  v_met boolean;
  v_record_at timestamptz := clock_timestamp();
  v_receipt jsonb;
begin
  -- CALLER TRUST: this RPC has EXECUTE only for service_role. Edge verifies the
  -- Supabase Auth JWT, project account state and actual LiveKit participant.
  -- Never grant this RPC to authenticated/anon.
  if (select enabled from convay_private.live_attendance_release_gate
      where singleton=true) is distinct from true then
    raise exception 'Authoritative live attendance has not been activated'
      using errcode='42501';
  end if;
  if p_actor_id is null or p_meeting_id !~ '^[A-Za-z0-9_-]{1,180}$'
    or p_participant_id !~ '^[A-Za-z0-9_-]{1,180}$'
    or p_request_id !~ '^[A-Za-z0-9_-]{16,120}$'
    or p_expected_revision is null or p_expected_revision < 0
    or p_next_status not in ('Not Joined','Present','Temporarily Away','Left','Excused','Recused')
    or p_attendance_mode not in ('Online','In-Person') then
    raise exception 'Invalid attendance command' using errcode='22023';
  end if;

  select p.display_name, p.account_role into v_actor_name, v_account_role
    from public.user_profiles p
    where p.user_id=p_actor_id and p.account_status='active';
  if v_actor_name is null then
    raise exception 'Active verified Convay account required' using errcode='42501';
  end if;
  -- Bind the service-side verified actor to audit and existing RLS helpers.
  perform pg_catalog.set_config('request.jwt.claim.sub',p_actor_id::text,true);
  v_actor_can_join := convay_private.has_permission('mtg_join');
  v_actor_can_attend := convay_private.has_permission('mtg_attendance');
  if not convay_private.has_permission('mtg_view') then
    raise exception 'Meeting read permission required' using errcode='42501';
  end if;

  select * into v_meeting from convay_private.require_legacy_live_scope(p_meeting_id);
  v_actual_mid:=coalesce(nullif(v_meeting.payload->>'meeting_id',''),v_meeting.record_id);
  -- Session state establishes live activity; approval may still be
  -- "Approved". Any contradictory forbidden lifecycle alias fails closed.
  if lower(coalesce(v_meeting.payload->>'approval_status','')) in
      ('draft','cancelled','canceled','rejected','completed','ended','archived')
     or lower(coalesce(v_meeting.payload->>'status','')) in
      ('draft','cancelled','canceled','rejected','completed','ended','archived')
     or lower(coalesce(v_meeting.payload->>'workflow_status','')) in
      ('draft','cancelled','canceled','rejected','completed','ended','archived') then
    raise exception 'Meeting is not in an active state' using errcode='23514';
  end if;
  select count(*) into v_session_count from public.convay_entity_records s
    where s.tenant_id IS NULL and s.entity_key='bms.liveSessions' and s.payload->>'meeting_id'=v_actual_mid
      and lower(s.payload->>'session_status') in ('active','paused');
  if v_session_count <> 1 then
    raise exception 'Exactly one active or paused session required' using errcode='23514';
  end if;

  -- Contradictory persisted mode aliases must not elevate admission.
  if nullif(v_meeting.payload->>'mode','') is not null
     and nullif(v_meeting.payload->>'meeting_mode','') is not null
     and v_meeting.payload->>'mode' <> v_meeting.payload->>'meeting_mode' then
    raise exception 'Conflicting saved meeting mode aliases' using errcode='23514';
  end if;
  v_mode:=coalesce(nullif(v_meeting.payload->>'mode',''),v_meeting.payload->>'meeting_mode');
  if v_mode not in ('Virtual','Hybrid','Physical') then
    raise exception 'A supported meeting mode is required' using errcode='23514';
  end if;
  if (v_mode='Physical' and p_attendance_mode='Online')
    or (v_mode='Virtual' and p_attendance_mode='In-Person') then
    raise exception 'Attendance mode conflicts with meeting mode' using errcode='23514';
  end if;

  select count(*) into v_link_count from public.convay_entity_records l
    where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
      and l.payload->>'meeting_id'=v_actual_mid
      and l.payload->>'user_id'=p_participant_id;
  if v_link_count <> 1 then
    raise exception 'Exactly one saved participant relationship required' using errcode='23503';
  end if;
  select l.payload into v_link from public.convay_entity_records l
    where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
      and l.payload->>'meeting_id'=v_actual_mid
      and l.payload->>'user_id'=p_participant_id limit 1;
  v_actor_is_leader:=convay_private.is_meeting_leader(p_actor_id,v_meeting.payload,v_meeting.created_by);
  if p_actor_id::text=p_participant_id then
    if p_attendance_mode='Online' and not v_actor_can_join then
      raise exception 'Meeting join permission required' using errcode='42501';
    end if;
    if p_attendance_mode='In-Person' and not (v_actor_can_attend and (v_actor_is_leader or v_account_role='super_admin')) then
      raise exception 'Manual attendance requires authorized meeting leadership' using errcode='42501';
    end if;
    if p_next_status in ('Not Joined','Recused','Excused') and not (v_actor_can_attend and (v_actor_is_leader or v_account_role='super_admin')) then
      raise exception 'Only meeting leadership may set formal absence or recusal' using errcode='42501';
    end if;
  elsif not (v_actor_can_attend and (v_actor_is_leader or v_account_role='super_admin')) then
    raise exception 'Only authorized meeting leadership may edit another participant' using errcode='42501';
  end if;
  if p_attendance_mode='Online' and p_next_status='Present'
    and p_provider_confirmed is distinct from true then
    raise exception 'LiveKit presence confirmation required' using errcode='42501';
  end if;

  -- This per-meeting row lock serializes attendance and quorum updates.
  select * into v_previous from convay_private.live_attendance_commands
    where request_id=p_request_id;
  if found then
    if v_previous.actor_id<>p_actor_id or v_previous.meeting_id<>v_actual_mid
       or v_previous.participant_id<>p_participant_id
       or v_previous.next_status<>p_next_status
       or v_previous.expected_revision<>p_expected_revision then
      raise exception 'An idempotency key was reused for another command' using errcode='23505';
    end if;
    return v_previous.receipt;
  end if;

  select count(*) into v_link_count from public.convay_entity_records a
    where a.tenant_id IS NULL and a.entity_key='bms.attendance' and a.payload->>'meeting_id'=v_actual_mid
      and a.payload->>'participant_id'=p_participant_id;
  if v_link_count>1 then
    raise exception 'Duplicate attendance records require reconciliation' using errcode='23505';
  end if;
  select a.* into v_existing from public.convay_entity_records a
    where a.tenant_id IS NULL and a.entity_key='bms.attendance' and a.payload->>'meeting_id'=v_actual_mid
      and a.payload->>'participant_id'=p_participant_id limit 1 for update;
  if not found and p_next_status<>'Present' then
    raise exception 'Join must be confirmed before leaving or changing status' using errcode='23514';
  end if;
  if coalesce(v_existing.revision,0)<>p_expected_revision then
    raise exception 'Attendance revision changed; refresh before retrying' using errcode='40001';
  end if;

  select display_name into v_participant_name from public.user_profiles
    where user_id::text=p_participant_id and account_status='active';
  v_participant_name:=coalesce(v_participant_name,p_participant_id);
  v_role:=coalesce(nullif(v_link->>'participant_type',''),'Member');
  perform pg_catalog.set_config('convay.authorized_live_attendance_write','true',true);

  if v_existing.record_id is null then
    v_att_id:='ATT-'||pg_catalog.gen_random_uuid()::text;
    v_payload:=pg_catalog.jsonb_build_object(
      'id',v_att_id,'attendance_id',v_att_id,'meeting_id',v_actual_mid,
      'meeting_title',coalesce(v_meeting.payload->>'meeting_title',''),
      'participant_id',p_participant_id,'participant_name',v_participant_name,
      'designation','','role',v_role,'check_in_time',v_record_at,
      'check_out_time','','attendance_mode',p_attendance_mode,
      'attendance_status',p_next_status,'quorum_eligible',
        case when coalesce(v_link->>'quorum_eligible','false')='true' then 'Yes' else 'No' end,
      'signed','No','notes','','created_at',v_record_at,
      'recorded_by_user_id',p_actor_id::text
    );
    insert into public.convay_entity_records(entity_key,record_id,payload)
       values ('bms.attendance',v_att_id,v_payload)
       returning revision into v_att_revision;
  else
    v_att_id:=v_existing.record_id;
    v_payload:=v_existing.payload || pg_catalog.jsonb_build_object(
      'attendance_status',p_next_status,
      'check_in_time',case when p_next_status in ('Present','Temporarily Away') then v_record_at::text
        else coalesce(v_existing.payload->>'check_in_time','') end,
      'check_out_time',case when p_next_status='Left' then v_record_at::text
        else coalesce(v_existing.payload->>'check_out_time','') end,
      'recorded_by_user_id',p_actor_id::text,
      'quorum_eligible',case when coalesce(v_link->>'quorum_eligible','false')='true'
        and p_next_status<>'Recused' then 'Yes' else 'No' end
    );
    update public.convay_entity_records set payload=v_payload
      where tenant_id IS NULL and entity_key='bms.attendance' and record_id=v_att_id
      returning revision into v_att_revision;
  end if;

  select count(distinct l.payload->>'user_id') into v_total
  from public.convay_entity_records l
  where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
    and l.payload->>'meeting_id'=v_actual_mid
    and l.payload->>'quorum_eligible'='true';
  select count(distinct l.payload->>'user_id') into v_present
  from public.convay_entity_records l
  join public.convay_entity_records a
    on a.tenant_id IS NULL and a.entity_key='bms.attendance'
    and a.payload->>'meeting_id'=v_actual_mid
    and a.payload->>'participant_id'=l.payload->>'user_id'
  where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
    and l.payload->>'meeting_id'=v_actual_mid
    and l.payload->>'quorum_eligible'='true'
    and coalesce(a.payload->>'attendance_status',
      case when coalesce(a.payload->>'check_out_time','')<>'' then 'Left'
        when coalesce(a.payload->>'check_in_time','')<>'' then 'Present'
        else 'Not Joined' end) in ('Present','Temporarily Away');

  -- Resolve the same active rule model as the approved governance registry:
  -- meeting-specific > governance body > legacy display-name matching.
  select q.payload into v_rule from public.convay_entity_records q
  where q.tenant_id IS NULL and q.entity_key='bms.quorumrules'
    and q.payload->>'status'='Active'
    and (
      q.payload->>'meeting_id'=v_actual_mid
      or (
        nullif(q.payload->>'meeting_id','') is null
        and (
          q.payload->>'governance_body_id'=v_meeting.payload->>'committee'
          or q.payload->>'body_name'=v_meeting.payload->>'committee'
          or exists (
            select 1 from public.convay_entity_records g
            where g.tenant_id IS NULL and g.entity_key='bms.governanceBodies'
              and q.payload->>'governance_body_id' in (g.record_id,g.payload->>'body_id')
              and v_meeting.payload->>'committee' in
                (g.record_id,g.payload->>'body_id',g.payload->>'body_name')
          )
        )
      )
    )
  order by (q.payload->>'meeting_id'=v_actual_mid) desc, q.record_id
  limit 1;
  v_min:=coalesce(
    nullif(v_rule->>'minimum_members_count','')::integer,
    nullif(pg_catalog.regexp_replace(coalesce(v_rule->>'minimum_members',''),'[^0-9]','','g'),'')::integer,0);
  v_percent:=coalesce(
    nullif(v_rule->>'minimum_percentage','')::numeric,
    nullif(pg_catalog.regexp_replace(coalesce(v_rule->>'quorum_percent',''),'[^0-9.]','','g'),'')::numeric,0);
  if v_min<0 or v_min>100000 or v_percent<0 or v_percent>100 then
    raise exception 'Invalid configured quorum limits' using errcode='23514';
  end if;
  -- A newer role-based rule must never silently fall back to a weaker legacy
  -- threshold if required role IDs cannot be resolved to persisted link roles.
  if v_rule->>'rule_type'='role_based' then
    -- A normalized role-based rule requires actual role-ID mappings not
    -- supplied by the legacy participant link. Do not infer eligibility.
    v_required_roles_met:=false;
  end if;
  -- Explicit remote-attendance exclusion is enforced from the persisted
  -- attendance mode. Hybrid online participants cannot inflate physical quorum.
  if v_rule->>'count_virtual_attendance'='false' then
    select count(distinct l.payload->>'user_id') into v_present
    from public.convay_entity_records l
    join public.convay_entity_records a
      on a.tenant_id IS NULL and a.entity_key='bms.attendance'
      and a.payload->>'meeting_id'=v_actual_mid
      and a.payload->>'participant_id'=l.payload->>'user_id'
    where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
      and l.payload->>'meeting_id'=v_actual_mid
      and l.payload->>'quorum_eligible'='true'
      and a.payload->>'attendance_mode'='In-Person'
      and coalesce(a.payload->>'attendance_status',
        case when coalesce(a.payload->>'check_out_time','')<>'' then 'Left'
          when coalesce(a.payload->>'check_in_time','')<>'' then 'Present'
          else 'Not Joined' end) in ('Present','Temporarily Away');
  end if;
  if v_percent<0 or v_percent>100 then
    raise exception 'Invalid configured quorum percentage' using errcode='23514';
  end if;
  v_required:=greatest(v_min,pg_catalog.ceil(v_total*v_percent/100)::integer);
  -- A configured quorum may require a particular role to be physically or
  -- virtually present. It is not sufficient that the role was invited.
  if pg_catalog.jsonb_typeof(v_rule->'required_roles')='array' then
    select coalesce(pg_catalog.array_agg(value),array[]::text[])
      into v_required_roles
      from pg_catalog.jsonb_array_elements_text(v_rule->'required_roles') as role(value);
  elsif pg_catalog.jsonb_typeof(v_rule->'required_roles')='string' then
    v_required_roles:=pg_catalog.string_to_array(v_rule->>'required_roles',',');
  end if;
  foreach v_role in array v_required_roles loop
    v_role:=pg_catalog.btrim(v_role);
    if v_role<>'' and not exists (
      select 1 from public.convay_entity_records l
      join public.convay_entity_records a
        on a.tenant_id IS NULL and a.entity_key='bms.attendance'
        and a.payload->>'meeting_id'=v_actual_mid
        and a.payload->>'participant_id'=l.payload->>'user_id'
      where l.tenant_id IS NULL and l.entity_key='bms.meetingParticipantLinks'
        and l.payload->>'meeting_id'=v_actual_mid
        and l.payload->>'participant_type'=v_role
        and coalesce(a.payload->>'attendance_status',
          case when coalesce(a.payload->>'check_out_time','')<>'' then 'Left'
            when coalesce(a.payload->>'check_in_time','')<>'' then 'Present'
            else 'Not Joined' end) in ('Present','Temporarily Away')
    ) then
      v_required_roles_met:=false;
    end if;
  end loop;
  v_met:=v_rule is not null and v_total>0 and v_required>0
    and v_present>=v_required and v_required_roles_met;

  select * into v_state from convay_private.live_quorum_snapshots
    where meeting_id=v_actual_mid for update;
  if v_state.meeting_id is null then
    insert into convay_private.live_quorum_snapshots(meeting_id,revision,required,present,met)
      values(v_actual_mid,1,v_required,v_present,v_met)
      returning revision into v_quorum_revision;
  else
    update convay_private.live_quorum_snapshots
      set revision=revision+1,required=v_required,present=v_present,met=v_met,updated_at=now()
      where meeting_id=v_actual_mid returning revision into v_quorum_revision;
  end if;

  if (v_state.meeting_id is not null and v_state.met is distinct from v_met)
     or (v_state.meeting_id is null and v_met) then
    v_key:='QRM-'||pg_catalog.gen_random_uuid()::text;
    insert into public.convay_entity_records(entity_key,record_id,payload) values (
      'bms.quorum',v_key,pg_catalog.jsonb_build_object(
        'id',v_key,'event_id',v_key,'meeting_id',v_actual_mid,
        'meeting_title',coalesce(v_meeting.payload->>'meeting_title',''),
        'event_type',case when v_met then 'Quorum Restored' else 'Quorum Lost' end,
        'quorum_required',v_required::text,'quorum_present',v_present::text,
        'quorum_met',case when v_met then 'Yes' else 'No' end,
        'recorded_at',v_record_at,'recorded_by','System',
        'recorded_by_user_id',p_actor_id::text,
        'notes',case when v_met then 'Quorum met' else 'Quorum lost' end,
        'created_at',v_record_at
      )
    );
  end if;
  v_receipt:=pg_catalog.jsonb_build_object(
    'requestId',p_request_id,'meetingId',v_actual_mid,'participantId',p_participant_id,
    'status',p_next_status,'attendanceId',v_att_id,'attendanceRevision',v_att_revision,
    'quorum',pg_catalog.jsonb_build_object('revision',v_quorum_revision,
      'required',v_required,'present',v_present,'met',v_met)
  );
  insert into convay_private.live_attendance_commands(
    request_id,actor_id,meeting_id,participant_id,next_status,expected_revision,receipt
  ) values(p_request_id,p_actor_id,v_actual_mid,p_participant_id,p_next_status,p_expected_revision,v_receipt);
  return v_receipt;
end;
$$;
revoke all on function public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)
  from public,anon,authenticated;
grant execute on function public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)
  to service_role;


-- Readback is service-role-only and always rechecks the verified actor and
-- selected meeting. No authenticated browser is granted private SQL access.
create or replace function public.convay_read_live_attendance(
  p_actor_id uuid, p_meeting_id text, p_participant_id text
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  v_mid text;
  v_meeting record;
  v_profile record;
  v_row record;
  v_snapshot record;
  v_latest record;
  v_attendees jsonb;
  v_status text;
  v_quorum jsonb;
  v_authorized boolean;
begin
  if p_actor_id is null or p_meeting_id is null or p_participant_id is null
    or p_meeting_id !~ '^[A-Za-z0-9_-]{1,180}$'
    or p_participant_id !~ '^[A-Za-z0-9_-]{1,180}$' then
    raise exception 'Invalid attendance readback' using errcode='22023';
  end if;
  select p.display_name,p.account_role into v_profile from public.user_profiles p
    where p.user_id=p_actor_id and p.account_status='active';
  if not found then
    raise exception 'Active account required' using errcode='42501';
  end if;
  perform pg_catalog.set_config('request.jwt.claim.sub',p_actor_id::text,true);
  if not convay_private.has_permission('mtg_view') then
    raise exception 'Meeting read permission required' using errcode='42501';
  end if;
  select * into v_meeting from convay_private.require_legacy_live_scope(p_meeting_id);
  v_mid:=coalesce(nullif(v_meeting.payload->>'meeting_id',''),v_meeting.record_id);
  if not exists (
    select 1 from public.convay_entity_records link
      where link.tenant_id IS NULL and link.entity_key='bms.meetingParticipantLinks'
      and link.payload->>'meeting_id'=v_mid
      and link.payload->>'user_id'=p_participant_id
  ) then
    raise exception 'Participant not registered in this meeting' using errcode='42501';
  end if;
  v_authorized:=p_actor_id::text=p_participant_id
    and convay_private.has_permission('mtg_join');
  if not v_authorized then
    v_authorized:=convay_private.has_permission('mtg_attendance')
      and (v_profile.account_role='super_admin'
        or convay_private.is_meeting_leader(p_actor_id,v_meeting.payload,v_meeting.created_by));
  end if;
  if not v_authorized then
    raise exception 'Attendance readback denied' using errcode='42501';
  end if;

  select a.* into v_row from public.convay_entity_records a
    where a.tenant_id IS NULL and a.entity_key='bms.attendance'
      and a.payload->>'meeting_id'=v_mid
      and a.payload->>'participant_id'=p_participant_id
    limit 1;
  select s.* into v_snapshot from convay_private.live_quorum_snapshots s
    where s.meeting_id=v_mid;
  select c.* into v_latest from convay_private.live_attendance_commands c
    where c.meeting_id=v_mid and c.participant_id=p_participant_id
    order by c.recorded_at desc, c.request_id desc limit 1;
  select coalesce(pg_catalog.jsonb_object_agg(a.payload->>'participant_id',
      coalesce(a.payload->>'attendance_status',
        case when coalesce(a.payload->>'check_out_time','')<>'' then 'Left'
          when coalesce(a.payload->>'check_in_time','')<>'' then 'Present'
          else 'Not Joined' end)), '{}'::jsonb)
    into v_attendees
    from public.convay_entity_records a
    where a.tenant_id IS NULL and a.entity_key='bms.attendance'
      and a.payload->>'meeting_id'=v_mid
      and nullif(a.payload->>'participant_id','') is not null;
  v_status:=coalesce(v_row.payload->>'attendance_status',
    case when coalesce(v_row.payload->>'check_out_time','')<>'' then 'Left'
      when coalesce(v_row.payload->>'check_in_time','')<>'' then 'Present'
      else 'Not Joined' end);
  v_quorum:=pg_catalog.jsonb_build_object(
    'revision',coalesce(v_snapshot.revision,0),
    'required',coalesce(v_snapshot.required,0),
    'present',coalesce(v_snapshot.present,0),
    'met',coalesce(v_snapshot.met,false)
  );
  return pg_catalog.jsonb_build_object(
    'requestId',coalesce(v_latest.request_id,'initial_1234567890123456'),
    'meetingId',v_mid,'participantId',p_participant_id,
    'status',v_status,'attendanceId',coalesce(v_row.record_id,''),
    'attendanceRevision',coalesce(v_row.revision,0),
    'quorum',v_quorum,'attendanceMap',v_attendees
  );
end;
$$;
revoke all on function public.convay_read_live_attendance(uuid,text,text)
  from public,anon,authenticated;
grant execute on function public.convay_read_live_attendance(uuid,text,text)
  to service_role;

create or replace function convay_private.enforce_authoritative_live_meeting_writes()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 v_entity text := case when tg_op='DELETE' then old.entity_key else new.entity_key end;
 v_tenant uuid := case when tg_op='DELETE' then old.tenant_id else new.tenant_id end;
 v_payload jsonb := case when tg_op='DELETE' then old.payload else new.payload end;
 v_mid text := v_payload->>'meeting_id';
 v_meeting jsonb;
 v_mode text;
 v_active boolean;
 v_enabled boolean;
 v_met boolean;
begin
 if v_entity not in ('bms.attendance','bms.quorum','bms.votes') then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 select enabled into v_enabled
   from convay_private.live_attendance_release_gate where singleton=true;
 if v_enabled is not true then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 if v_mid is null then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 select payload into v_meeting from public.convay_entity_records
   where entity_key='bms.meetings' and tenant_id IS NOT DISTINCT FROM v_tenant and (record_id=v_mid or payload->>'meeting_id'=v_mid)
   limit 1;
 if v_meeting is null then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 v_mode:=coalesce(nullif(v_meeting->>'mode',''),v_meeting->>'meeting_mode');
 if v_mode not in ('Virtual','Hybrid') then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 select exists(
   select 1 from public.convay_entity_records s
    where s.entity_key='bms.liveSessions' AND s.tenant_id IS NOT DISTINCT FROM v_tenant
     and s.payload->>'meeting_id'=v_mid
     and lower(s.payload->>'session_status') in ('active','paused')
 ) into v_active;
 if not v_active then
   if tg_op='DELETE' then return old; end if;
   return new;
 end if;
 if v_tenant IS NOT NULL then
   raise exception 'Company live attendance persistence is not activated' using errcode='42501';
 end if;
 if v_entity in ('bms.attendance','bms.quorum') then
   if current_setting('convay.authorized_live_attendance_write',true) is distinct from 'true' then
     raise exception 'Online attendance and quorum must use the trusted transaction'
       using errcode='42501';
   end if;
 else
   select coalesce(q.met,false) into v_met
     from convay_private.live_quorum_snapshots q where q.meeting_id=v_mid;
   if v_met is distinct from true then
     raise exception 'Cannot write online votes without SQL-confirmed quorum'
       using errcode='42501';
   end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$$;
revoke all on function convay_private.enforce_authoritative_live_meeting_writes()
  from public,anon,authenticated,service_role;
drop trigger if exists convay_a0_authoritative_live_guard on public.convay_entity_records;
create trigger convay_a0_authoritative_live_guard
before insert or update or delete on public.convay_entity_records
for each row execute function convay_private.enforce_authoritative_live_meeting_writes();



-- AD-06 / MT-04 production repair: the quorum-policy INSERT trigger previously
-- attempted an unrestricted UPDATE of live quorum snapshots. Production's SQL
-- safety guard rejects UPDATE without WHERE (SQLSTATE 21000), rolling back
-- otherwise-authorized quorum rule creation (HTTP 400).
--
-- Keep all prior security/role gates, revision invalidation and fail-closed
-- semantics unchanged. meeting_id is a NOT NULL primary key on this table,
-- so this qualifying predicate covers *every* persisted snapshot, including
-- unverified/false ones; it does not silently skip a meeting.
create or replace function convay_private.invalidate_live_quorum_on_scope_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_entity text := case when tg_op='DELETE' then old.entity_key else new.entity_key end;
  v_mid_old text := case when tg_op in ('UPDATE','DELETE') then old.payload->>'meeting_id' end;
  v_mid_new text := case when tg_op in ('INSERT','UPDATE') then new.payload->>'meeting_id' end;
  v_enabled boolean;
  v_tenant uuid := case when tg_op='DELETE' then old.tenant_id else new.tenant_id end;
begin
  -- Legacy snapshots cannot be invalidated by a company-owned row.
  if v_tenant IS NOT NULL then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  if v_entity not in ('bms.meetingParticipantLinks','bms.liveSessions',
      'bms.meetings','bms.quorumrules') then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;

  select enabled into v_enabled from convay_private.live_attendance_release_gate
    where singleton=true;
  if v_enabled is not true then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;

  -- A governance-policy version may affect *every* live meeting. Invalidate
  -- all snapshots and increment every revision, but always use a real WHERE
  -- predicate so production's safe-update protection does not abort the
  -- outer authorized quorum-rule INSERT/UPDATE.
  if v_entity='bms.quorumrules' then
    update convay_private.live_quorum_snapshots
      set met=false,revision=revision+1,updated_at=now()
      where meeting_id is not null;
  else
    if v_entity='bms.meetings' then
      v_mid_old:=coalesce(nullif(v_mid_old,''),case when tg_op in ('UPDATE','DELETE') then old.record_id end);
      v_mid_new:=coalesce(nullif(v_mid_new,''),case when tg_op in ('INSERT','UPDATE') then new.record_id end);
    end if;
    update convay_private.live_quorum_snapshots
      set met=false,revision=revision+1,updated_at=now()
      where meeting_id in (v_mid_old,v_mid_new);
  end if;

  if tg_op='DELETE' then return old; end if;
  return new;
end;
$body$;

COMMIT;
