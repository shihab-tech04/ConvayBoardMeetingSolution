-- Exact hosted migration 20261209125205; source replay transaction wrapper only.
-- Additive lifecycle recovery PASS: 48305345337; existing live functions unchanged.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
LOCK TABLE convay_private.tenants IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.convay_entity_records,convay_private.live_attendance_commands,convay_private.live_quorum_snapshots,convay_private.live_attendance_release_gate,convay_private.meeting_submission_receipts,convay_private.meeting_phase_answers,convay_private.meeting_phase_answer_receipts IN SHARE ROW EXCLUSIVE MODE;
DO $preflight$
BEGIN
 IF EXISTS(SELECT 1 FROM convay_private.tenants) OR EXISTS(SELECT 1 FROM public.convay_entity_records WHERE tenant_id IS NOT NULL) THEN RAISE EXCEPTION 'Existing company scope requires separate recovery reconciliation' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(string_agg(tgname||':'||pg_get_triggerdef(oid)||':'||tgenabled::text,E'\n' ORDER BY tgname)) FROM pg_trigger WHERE tgrelid='public.convay_entity_records'::regclass AND NOT tgisinternal) IS DISTINCT FROM 'a58bb5899cad705395fbd213177c831e' OR (SELECT md5(string_agg(policyname||':'||permissive||':'||roles::text||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,''),E'\n' ORDER BY policyname)) FROM pg_policies WHERE schemaname='public' AND tablename='convay_entity_records') IS DISTINCT FROM 'ba05d35db5e0a24c248f7eb22759c720' THEN RAISE EXCEPTION 'Existing trigger or RLS baseline changed' USING ERRCODE='55000'; END IF;
 IF to_regclass('convay_private.lifecycle_commands') IS NOT NULL
 OR to_regclass('convay_private.minutes_distribution_jobs') IS NOT NULL
 OR to_regclass('convay_private.minutes_distribution_adapters') IS NOT NULL
 OR to_regclass('convay_private.minutes_distribution_events') IS NOT NULL
 OR to_regprocedure('convay_private.audit_minutes_distribution()') IS NOT NULL
 OR to_regprocedure('convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)') IS NOT NULL
 OR to_regprocedure('convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)') IS NOT NULL
 OR to_regprocedure('public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)') IS NOT NULL
 OR to_regprocedure('convay_private.read_minutes_distribution(uuid,text,text)') IS NOT NULL
 OR to_regprocedure('public.convay_read_minutes_distribution(uuid,text,text)') IS NOT NULL
 OR to_regprocedure('public.convay_minutes_delivery_worker(text,text,jsonb)') IS NOT NULL
 OR to_regprocedure('convay_private.require_legacy_live_scope(text)') IS NOT NULL THEN RAISE EXCEPTION 'Partial lifecycle installation; refuse overwrite' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure)) IS DISTINCT FROM 'd4203f17bf20ac10775acce6fe5a5e0e' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_live_attendance(uuid,text,text)'::regprocedure)) IS DISTINCT FROM 'db3dc24f2617257e35cbe4656bde8227' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_live_attendance(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_live_attendance(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: public.convay_read_live_attendance(uuid,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure)) IS DISTINCT FROM '3e2d3e6ac07657759d31ac0599142271' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: convay_private.enforce_authoritative_live_meeting_writes()' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure)) IS DISTINCT FROM 'c911ad4d5c633d67b324c50ca5e006fe' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: convay_private.invalidate_live_quorum_on_scope_change()' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.meeting_phase_field_visible(jsonb,jsonb)'::regprocedure)) IS DISTINCT FROM '190673ae36c8f4c8d3a4f7f211aa5d87' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.meeting_phase_field_visible(jsonb,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.meeting_phase_field_visible(jsonb,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: convay_private.meeting_phase_field_visible(jsonb,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure)) IS DISTINCT FROM '0e1abaef51f2f38d5ac1116a817841b6' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure)) IS DISTINCT FROM 'cf951690f10d8ada7807810bc298ab0e' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)' USING ERRCODE='55000'; END IF;
 PERFORM set_config('convay.final_scope_digest_0',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM public.convay_entity_records row_data),true);
 PERFORM set_config('convay.final_scope_digest_1',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_attendance_commands row_data),true);
 PERFORM set_config('convay.final_scope_digest_2',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_quorum_snapshots row_data),true);
 PERFORM set_config('convay.final_scope_digest_3',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_attendance_release_gate row_data),true);
 PERFORM set_config('convay.final_scope_digest_4',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_submission_receipts row_data),true);
 PERFORM set_config('convay.final_scope_digest_5',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_phase_answers row_data),true);
 PERFORM set_config('convay.final_scope_digest_6',(SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_phase_answer_receipts row_data),true);
END $preflight$;
SET LOCAL lock_timeout='5s';
CREATE TABLE convay_private.lifecycle_commands (
 actor_id uuid NOT NULL, request_id uuid NOT NULL, tenant_id uuid,
 intent jsonb NOT NULL, intent_hash text NOT NULL, receipt jsonb NOT NULL,
 PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE convay_private.lifecycle_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.lifecycle_commands FROM PUBLIC,anon,authenticated,service_role;
-- Private recipient jobs preserve the tenant registry activation guard.
CREATE TABLE convay_private.minutes_distribution_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delivery_id text NOT NULL, tenant_id uuid,
 meeting_record_id text NOT NULL, minutes_record_id text NOT NULL, minutes_revision bigint NOT NULL,
 user_id uuid NOT NULL, link_id text NOT NULL, link_revision bigint NOT NULL,
 queued_by uuid NOT NULL, queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','dispatching','sent','delivered','failed','unknown','cancelled')),
 revision bigint NOT NULL DEFAULT 1, provider_key text, lease_id uuid, lease_until timestamptz,
 provider_message_id text, provider_event_id text, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(delivery_id,user_id)
);
CREATE TABLE convay_private.minutes_distribution_adapters (
 provider_key text PRIMARY KEY CHECK(provider_key ~ '^[a-z0-9_-]{1,64}$'), enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE convay_private.minutes_distribution_events (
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
CREATE FUNCTION convay_private.audit_minutes_distribution()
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
CREATE FUNCTION convay_private.minutes_distribution_recipients(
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
CREATE FUNCTION convay_private.commit_lifecycle_action(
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
CREATE FUNCTION public.convay_commit_lifecycle_action(p_action text,p_tenant_id uuid,p_record_id text,
 p_request_id uuid,p_expected_revision bigint,p_payload jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.commit_lifecycle_action(p_action,p_tenant_id,p_record_id,p_request_id,p_expected_revision,p_payload)
$api$;
REVOKE ALL ON FUNCTION convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb),
 public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb),
 public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb) TO authenticated;

-- Authorized readback without direct private-table grants.
CREATE FUNCTION convay_private.read_minutes_distribution(p_tenant_id uuid,p_record_id text,p_delivery_id text)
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
CREATE FUNCTION public.convay_read_minutes_distribution(p_tenant_id uuid,p_record_id text,p_delivery_id text)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $readapi$
 SELECT convay_private.read_minutes_distribution(p_tenant_id,p_record_id,p_delivery_id)
$readapi$;
REVOKE ALL ON FUNCTION convay_private.read_minutes_distribution(uuid,text,text),public.convay_read_minutes_distribution(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.read_minutes_distribution(uuid,text,text),public.convay_read_minutes_distribution(uuid,text,text) TO authenticated;

-- Service-only provider-neutral boundary. No approved adapter is installed.
-- Dispatch carries immutable notice identity, not confidential minutes bytes.
CREATE FUNCTION public.convay_minutes_delivery_worker(p_action text,p_provider text,p_payload jsonb)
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
CREATE FUNCTION convay_private.require_legacy_live_scope(p_meeting_id text)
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
DO $verify$
DECLARE f regprocedure; t regclass; v_role text;
BEGIN
 IF (SELECT md5(string_agg(tgname||':'||pg_get_triggerdef(oid)||':'||tgenabled::text,E'\n' ORDER BY tgname)) FROM pg_trigger WHERE tgrelid='public.convay_entity_records'::regclass AND NOT tgisinternal) IS DISTINCT FROM 'a58bb5899cad705395fbd213177c831e' OR (SELECT md5(string_agg(policyname||':'||permissive||':'||roles::text||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,''),E'\n' ORDER BY policyname)) FROM pg_policies WHERE schemaname='public' AND tablename='convay_entity_records') IS DISTINCT FROM 'ba05d35db5e0a24c248f7eb22759c720' OR (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM public.convay_entity_records row_data) IS DISTINCT FROM current_setting('convay.final_scope_digest_0',true) OR (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_attendance_commands row_data) IS DISTINCT FROM current_setting('convay.final_scope_digest_1',true) OR (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_quorum_snapshots row_data) IS DISTINCT FROM current_setting('convay.final_scope_digest_2',true) OR (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.live_attendance_release_gate row_data) IS DISTINCT FROM current_setting('convay.final_scope_digest_3',true) OR (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_submission_receipts row_data) IS DISTINCT FROM current_setting('convay.final_scope_digest_4',true) OR (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_phase_answers row_data) IS DISTINCT FROM current_setting('convay.final_scope_digest_5',true) OR (SELECT md5(coalesce(string_agg(to_jsonb(row_data)::text,E'\n' ORDER BY to_jsonb(row_data)::text),'')) FROM convay_private.meeting_phase_answer_receipts row_data) IS DISTINCT FROM current_setting('convay.final_scope_digest_6',true) THEN RAISE EXCEPTION 'Existing data, trigger definitions or RLS policies changed' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.meeting_phase_field_visible(jsonb,jsonb)'::regprocedure)) IS DISTINCT FROM '190673ae36c8f4c8d3a4f7f211aa5d87' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.meeting_phase_field_visible(jsonb,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.meeting_phase_field_visible(jsonb,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: convay_private.meeting_phase_field_visible(jsonb,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure)) IS DISTINCT FROM '0e1abaef51f2f38d5ac1116a817841b6' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: convay_private.meeting_phase_answer_command(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure)) IS DISTINCT FROM 'cf951690f10d8ada7807810bc298ab0e' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Prior live or phase function changed: public.convay_meeting_phase_answers(text,uuid,text,uuid,integer,text,uuid,bigint,bigint,jsonb)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure)) IS DISTINCT FROM 'd4203f17bf20ac10775acce6fe5a5e0e' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_commit_live_attendance(uuid,text,text,text,bigint,text,boolean,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing live function changed during additive installation'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_live_attendance(uuid,text,text)'::regprocedure)) IS DISTINCT FROM 'db3dc24f2617257e35cbe4656bde8227' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_live_attendance(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_live_attendance(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing live function changed during additive installation'; END IF;
 IF md5(pg_get_functiondef('convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure)) IS DISTINCT FROM '3e2d3e6ac07657759d31ac0599142271' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.enforce_authoritative_live_meeting_writes()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing live function changed during additive installation'; END IF;
 IF md5(pg_get_functiondef('convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure)) IS DISTINCT FROM 'c911ad4d5c633d67b324c50ca5e006fe' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.invalidate_live_quorum_on_scope_change()'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing live function changed during additive installation'; END IF;
 FOREACH t IN ARRAY ARRAY['convay_private.lifecycle_commands'::regclass,'convay_private.minutes_distribution_jobs'::regclass,'convay_private.minutes_distribution_adapters'::regclass,'convay_private.minutes_distribution_events'::regclass] LOOP
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=t) THEN RAISE EXCEPTION 'New private table RLS disabled'; END IF;
 FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
 IF has_table_privilege(v_role,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN RAISE EXCEPTION 'Private table grants mismatch'; END IF;
 END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['convay_private.audit_minutes_distribution()'::regprocedure,'convay_private.minutes_distribution_recipients(public.convay_entity_records,jsonb,text)'::regprocedure,'convay_private.require_legacy_live_scope(text)'::regprocedure] LOOP
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'Private helper grant mismatch'; END IF;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['convay_private.commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure,'public.convay_commit_lifecycle_action(text,uuid,text,uuid,bigint,jsonb)'::regprocedure,'convay_private.read_minutes_distribution(uuid,text,text)'::regprocedure,'public.convay_read_minutes_distribution(uuid,text,text)'::regprocedure] LOOP
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('service_role',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE') THEN RAISE EXCEPTION 'Authenticated RPC grant mismatch'; END IF;
 END LOOP;
 f:='public.convay_minutes_delivery_worker(text,text,jsonb)'::regprocedure;
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'Provider worker grant mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.minutes_distribution_adapters) THEN RAISE EXCEPTION 'Provider activation is outside this release'; END IF;
END $verify$;
NOTIFY pgrst,'reload schema';
COMMIT;
