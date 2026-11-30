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
CREATE OR REPLACE FUNCTION convay_private.commit_lifecycle_action(
 p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_expected_revision bigint,p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a uuid; m public.convay_entity_records%ROWTYPE; child public.convay_entity_records%ROWTYPE;
 prior convay_private.lifecycle_commands%ROWTYPE; intent jsonb; h text; result jsonb;
 mid text; actor_name text; at_time timestamptz; note text; target text; child_id text; event_id text;
 pct numeric; child_rev bigint; affected integer:=0; session_count integer:=0; retention integer;
 roster jsonb; recipients jsonb; signed_revisions jsonb; child_receipts jsonb:='[]'::jsonb;
 permission_code text; required_entity text; action_status text; mode_value text; prior_attendance_flag text; body_id text; day text; matched_count integer; recipient jsonb; leadership text[];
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
   IF p_tenant_id IS NOT NULL THEN RAISE EXCEPTION 'Tenant online closure requires tenant-scoped live worker' USING ERRCODE='55000'; END IF;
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
     WHERE entity_key='bms.attendance' AND tenant_id IS NULL AND payload->>'meeting_id'=mid;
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
   AND payload->>'session_status' IN ('active','paused');
  GET DIAGNOSTICS session_count=ROW_COUNT;
  UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('approval_status','Awaiting Minutes',
   'ended_at',at_time,'adjournment_closing_note',note,'updated_at',at_time)
   WHERE entity_key='bms.meetings' AND record_id=p_record_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=p_expected_revision RETURNING * INTO m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Adjournment incomplete' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('attendance_sealed',affected,'sessions_ended',session_count,'approval_status','Awaiting Minutes');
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
  IF p_payload->>'audience'='All Meeting Participants' THEN
  SELECT jsonb_agg(v->>'user_id' ORDER BY v->>'user_id') INTO recipients FROM jsonb_array_elements(roster) v;
  ELSIF p_payload->>'audience'='Governance Leadership Only' THEN
   leadership:=ARRAY[m.payload->>'chairperson_user_id',m.payload->>'secretary_user_id',m.payload->>'organizer_user_id'];
   IF EXISTS(SELECT 1 FROM unnest(leadership) u WHERE u IS NULL OR NOT EXISTS(
       SELECT 1 FROM jsonb_array_elements(roster) v WHERE v->>'user_id'=u))
   THEN RAISE EXCEPTION 'Canonical leadership recipients incomplete' USING ERRCODE='23514'; END IF;
   SELECT jsonb_agg(v->>'user_id' ORDER BY v->>'user_id') INTO recipients FROM jsonb_array_elements(roster) v WHERE v->>'user_id'=ANY(leadership);
  ELSE
   day:=m.payload->>'meeting_date';
   IF coalesce(day,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}
  IF coalesce(jsonb_array_length(recipients),0)=0 THEN RAISE EXCEPTION 'Verified recipients required' USING ERRCODE='23514'; END IF;
  IF child.payload->>'approval_status'='Approved' THEN
   UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Signed"}'::jsonb
    WHERE entity_key='bms.minutes' AND record_id=child_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=child_rev RETURNING * INTO child;
   IF NOT FOUND OR child.payload->>'approval_status'<>'Signed' THEN RAISE EXCEPTION 'Signing incomplete' USING ERRCODE='55000'; END IF;
  END IF;
  event_id:='DLV-MIN-'||a::text||'-'||p_request_id::text;
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
   VALUES('bms.deliveries',event_id,p_tenant_id,jsonb_build_object('id',event_id,'delivery_id',event_id,'meeting_id',mid,
   'meeting_title',m.payload->>'meeting_title','minutes_id',child_id,'minutes_revision',child.revision,
   'delivery_type','minutes_publication','delivery_status','Queued','audience',p_payload->>'audience',
   'recipient_user_ids',recipients,'recipient_count',jsonb_array_length(recipients),'sent_by',actor_name,
   'queued_by_user_id',a,'notes',note,'request_id',p_request_id,'created_at',at_time));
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
COMMIT;
 THEN RAISE EXCEPTION 'Meeting date required for membership audience' USING ERRCODE='23514'; END IF;
   PERFORM day::date;
   SELECT count(*) INTO matched_count FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies'
     AND b.tenant_id IS NOT DISTINCT FROM p_tenant_id AND (b.record_id=m.payload->>'committee' OR b.payload->>'body_id'=m.payload->>'committee');
   IF matched_count<>1 THEN RAISE EXCEPTION 'Canonical governance body required' USING ERRCODE='23514'; END IF;
   SELECT coalesce(b.payload->>'body_id',b.record_id) INTO body_id FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies'
     AND b.tenant_id IS NOT DISTINCT FROM p_tenant_id AND (b.record_id=m.payload->>'committee' OR b.payload->>'body_id'=m.payload->>'committee') FOR SHARE NOWAIT;
   recipients:='[]'::jsonb;
   FOR recipient IN SELECT value FROM jsonb_array_elements(roster) ORDER BY value->>'user_id' LOOP
    PERFORM 1 FROM public.convay_entity_records gm WHERE gm.entity_key='bms.governance_memberships'
     AND gm.tenant_id IS NOT DISTINCT FROM p_tenant_id AND gm.payload->>'gov_body_id'=body_id AND gm.payload->>'user_id'=recipient->>'user_id'
     ORDER BY gm.record_id FOR SHARE NOWAIT;
    SELECT count(*) INTO matched_count FROM public.convay_entity_records gm WHERE gm.entity_key='bms.governance_memberships'
     AND gm.tenant_id IS NOT DISTINCT FROM p_tenant_id AND gm.payload->>'gov_body_id'=body_id AND gm.payload->>'user_id'=recipient->>'user_id'
     AND gm.payload->>'status'='active' AND gm.payload->>'start_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}
  IF coalesce(jsonb_array_length(recipients),0)=0 THEN RAISE EXCEPTION 'Verified recipients required' USING ERRCODE='23514'; END IF;
  IF child.payload->>'approval_status'='Approved' THEN
   UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Signed"}'::jsonb
    WHERE entity_key='bms.minutes' AND record_id=child_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=child_rev RETURNING * INTO child;
   IF NOT FOUND OR child.payload->>'approval_status'<>'Signed' THEN RAISE EXCEPTION 'Signing incomplete' USING ERRCODE='55000'; END IF;
  END IF;
  event_id:='DLV-MIN-'||a::text||'-'||p_request_id::text;
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
   VALUES('bms.deliveries',event_id,p_tenant_id,jsonb_build_object('id',event_id,'delivery_id',event_id,'meeting_id',mid,
   'meeting_title',m.payload->>'meeting_title','minutes_id',child_id,'minutes_revision',child.revision,
   'delivery_type','minutes_publication','delivery_status','Queued','audience',p_payload->>'audience',
   'recipient_user_ids',recipients,'recipient_count',jsonb_array_length(recipients),'sent_by',actor_name,
   'queued_by_user_id',a,'notes',note,'request_id',p_request_id,'created_at',at_time));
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
COMMIT;
 AND gm.payload->>'start_date'<=day
     AND (coalesce(gm.payload->>'end_date','')='' OR (gm.payload->>'end_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}
  IF coalesce(jsonb_array_length(recipients),0)=0 THEN RAISE EXCEPTION 'Verified recipients required' USING ERRCODE='23514'; END IF;
  IF child.payload->>'approval_status'='Approved' THEN
   UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Signed"}'::jsonb
    WHERE entity_key='bms.minutes' AND record_id=child_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=child_rev RETURNING * INTO child;
   IF NOT FOUND OR child.payload->>'approval_status'<>'Signed' THEN RAISE EXCEPTION 'Signing incomplete' USING ERRCODE='55000'; END IF;
  END IF;
  event_id:='DLV-MIN-'||a::text||'-'||p_request_id::text;
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
   VALUES('bms.deliveries',event_id,p_tenant_id,jsonb_build_object('id',event_id,'delivery_id',event_id,'meeting_id',mid,
   'meeting_title',m.payload->>'meeting_title','minutes_id',child_id,'minutes_revision',child.revision,
   'delivery_type','minutes_publication','delivery_status','Queued','audience',p_payload->>'audience',
   'recipient_user_ids',recipients,'recipient_count',jsonb_array_length(recipients),'sent_by',actor_name,
   'queued_by_user_id',a,'notes',note,'request_id',p_request_id,'created_at',at_time));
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
COMMIT;
 AND gm.payload->>'end_date'>=day))
     AND gm.payload->>'membership_role' IN ('member','chair','chairperson','secretary');
    IF matched_count>1 THEN RAISE EXCEPTION 'Ambiguous effective governance membership' USING ERRCODE='23514'; END IF;
    IF matched_count=1 THEN recipients:=recipients||jsonb_build_array(recipient->>'user_id'); END IF;
   END LOOP;
  END IF;
  IF coalesce(jsonb_array_length(recipients),0)=0 THEN RAISE EXCEPTION 'Verified recipients required' USING ERRCODE='23514'; END IF;
  IF child.payload->>'approval_status'='Approved' THEN
   UPDATE public.convay_entity_records SET payload=payload||'{"approval_status":"Signed"}'::jsonb
    WHERE entity_key='bms.minutes' AND record_id=child_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=child_rev RETURNING * INTO child;
   IF NOT FOUND OR child.payload->>'approval_status'<>'Signed' THEN RAISE EXCEPTION 'Signing incomplete' USING ERRCODE='55000'; END IF;
  END IF;
  event_id:='DLV-MIN-'||a::text||'-'||p_request_id::text;
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
   VALUES('bms.deliveries',event_id,p_tenant_id,jsonb_build_object('id',event_id,'delivery_id',event_id,'meeting_id',mid,
   'meeting_title',m.payload->>'meeting_title','minutes_id',child_id,'minutes_revision',child.revision,
   'delivery_type','minutes_publication','delivery_status','Queued','audience',p_payload->>'audience',
   'recipient_user_ids',recipients,'recipient_count',jsonb_array_length(recipients),'sent_by',actor_name,
   'queued_by_user_id',a,'notes',note,'request_id',p_request_id,'created_at',at_time));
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
COMMIT;
