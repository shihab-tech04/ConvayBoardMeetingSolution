-- Exact hosted migration 20261209104509; source replay transaction wrapper only.
-- Scoped recovery PASS: 48283772797 (full composed Auth/REST, Storage, receipt preservation).
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
LOCK TABLE convay_private.tenants IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.convay_entity_records IN SHARE ROW EXCLUSIVE MODE;
DO $preflight$
BEGIN
 IF (SELECT md5(string_agg(tgname||':'||pg_get_triggerdef(oid)||':'||tgenabled::text,E'\n' ORDER BY tgname)) FROM pg_trigger WHERE tgrelid='public.convay_entity_records'::regclass AND NOT tgisinternal) IS DISTINCT FROM '2489f69d6ae91bb48dbf715ed663bedf' OR (SELECT md5(string_agg(policyname||':'||permissive||':'||roles::text||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,''),E'\n' ORDER BY policyname)) FROM pg_policies WHERE schemaname='public' AND tablename='convay_entity_records') IS DISTINCT FROM 'ba05d35db5e0a24c248f7eb22759c720' OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.convay_entity_records'::regclass) THEN RAISE EXCEPTION 'Existing shared registry baseline changed' USING ERRCODE='55000'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.tenants) OR EXISTS(SELECT 1 FROM public.convay_entity_records WHERE tenant_id IS NOT NULL) THEN RAISE EXCEPTION 'Existing tenant records require separate recovery review' USING ERRCODE='55000'; END IF;
 IF to_regclass('convay_private.meeting_invitation_outbox') IS NOT NULL
 OR to_regclass('convay_private.meeting_premeeting_requests') IS NOT NULL
 OR to_regclass('convay_private.meeting_invitation_events') IS NOT NULL
 OR to_regclass('convay_private.meeting_invitation_adapters') IS NOT NULL
 OR to_regclass('convay_private.meeting_roster_confirmations') IS NOT NULL
 OR to_regclass('convay_private.meeting_roster_finalization_events') IS NOT NULL
 OR to_regclass('convay_private.meeting_pack_freezes') IS NOT NULL
 OR to_regclass('convay_private.meeting_pack_grants') IS NOT NULL
 OR to_regclass('convay_private.meeting_pack_receipts') IS NOT NULL
 OR to_regclass('convay_private.meeting_pack_acknowledgements') IS NOT NULL
 OR to_regclass('convay_private.minutes_review_commands') IS NOT NULL
 OR to_regprocedure('convay_private.invitation_audit()') IS NOT NULL
 OR to_regprocedure('convay_private.premeeting_manage(text,uuid,text,uuid,jsonb)') IS NOT NULL
 OR to_regprocedure('public.convay_premeeting_manage(text,uuid,text,uuid,jsonb)') IS NOT NULL
 OR to_regprocedure('public.convay_premeeting_delivery_worker(text,text,jsonb)') IS NOT NULL
 OR to_regprocedure('convay_private.guard_scoped_premeeting_schedule()') IS NOT NULL
 OR to_regprocedure('convay_private.check_scoped_scheduled_roster()') IS NOT NULL
 OR to_regprocedure('convay_private.guard_scoped_rsvp_response()') IS NOT NULL
 OR to_regprocedure('convay_private.premeeting_quorum_forecast(public.convay_entity_records,jsonb)') IS NOT NULL
 OR to_regprocedure('convay_private.confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean)') IS NOT NULL
 OR to_regprocedure('public.convay_confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean)') IS NOT NULL
 OR to_regprocedure('convay_private.active_roster_finalization(public.convay_entity_records)') IS NOT NULL
 OR to_regprocedure('convay_private.finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text)') IS NOT NULL
 OR to_regprocedure('public.convay_finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text)') IS NOT NULL
 OR to_regprocedure('convay_private.guard_finalized_premeeting_roster()') IS NOT NULL
 OR to_regprocedure('convay_private.resolve_pack_file_reference(uuid,text,text)') IS NOT NULL
 OR to_regprocedure('convay_private.pack_pins(public.convay_entity_records)') IS NOT NULL
 OR to_regprocedure('convay_private.manage_meeting_pack(text,uuid,text,uuid,jsonb)') IS NOT NULL
 OR to_regprocedure('public.convay_manage_meeting_pack(text,uuid,text,uuid,jsonb)') IS NOT NULL
 OR to_regprocedure('convay_private.guard_scoped_frozen_pack()') IS NOT NULL
 OR to_regprocedure('convay_private.reminder_recipient_preview(public.convay_entity_records,jsonb,text,numeric)') IS NOT NULL
 OR to_regprocedure('convay_private.reminder_scope_still_eligible(public.convay_entity_records,convay_private.meeting_invitation_outbox,jsonb,jsonb)') IS NOT NULL
 OR to_regprocedure('convay_private.manage_meeting_reminders(text,uuid,text,uuid,jsonb)') IS NOT NULL
 OR to_regprocedure('public.convay_manage_meeting_reminders(text,uuid,text,uuid,jsonb)') IS NOT NULL
 OR to_regprocedure('convay_private.read_meeting_readiness(uuid,text)') IS NOT NULL
 OR to_regprocedure('public.convay_read_meeting_readiness(uuid,text)') IS NOT NULL
 OR to_regprocedure('convay_private.commit_minutes_review(uuid,text,text,uuid,bigint,text,text)') IS NOT NULL
 OR to_regprocedure('public.convay_commit_minutes_review(uuid,text,text,uuid,bigint,text,text)') IS NOT NULL THEN RAISE EXCEPTION 'Partial premeeting batch already exists; refuse replacement' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.premeeting_actor(uuid,text)'::regprocedure)) IS DISTINCT FROM '26760276d9f123176a72eabae4af7b09' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_actor(uuid,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_actor(uuid,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_actor(uuid,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.premeeting_member(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'ab95166e327aa0e26f0e2f9f48763dd8' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_member(uuid,uuid)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_member(uuid,uuid)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_member(uuid,uuid)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.premeeting_root(uuid,text,text)'::regprocedure)) IS DISTINCT FROM '86a103d25d39524f229b1b1e2c3a7587' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_root(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_root(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_root(uuid,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.premeeting_manager(public.convay_entity_records)'::regprocedure)) IS DISTINCT FROM '364536eecc38f8d8ad0abd4858aa8f9c' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_manager(public.convay_entity_records)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_manager(public.convay_entity_records)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_manager(public.convay_entity_records)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.premeeting_roster(public.convay_entity_records)'::regprocedure)) IS DISTINCT FROM 'b91d258fea8b9111777cadaffd60384e' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_roster(public.convay_entity_records)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_roster(public.convay_entity_records)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_roster(public.convay_entity_records)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.read_premeeting_roster(uuid,text)'::regprocedure)) IS DISTINCT FROM 'dfc55f609e8d13e865f303da8f2d264d' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.read_premeeting_roster(uuid,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.read_premeeting_roster(uuid,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.read_premeeting_roster(uuid,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_premeeting_roster(uuid,text)'::regprocedure)) IS DISTINCT FROM '1edf9462d205f5d3f79d1f070e5362e8' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_premeeting_roster(uuid,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_premeeting_roster(uuid,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: public.convay_read_premeeting_roster(uuid,text)' USING ERRCODE='55000'; END IF;
 PERFORM set_config('convay.widget_batch_rows',(SELECT md5(coalesce(string_agg(to_jsonb(r)::text,E'\n' ORDER BY entity_key,record_id),'')) FROM public.convay_entity_records r),true);
END $preflight$;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-premeeting-batch'));

-- Persist queue intents and recipient work separately from user-account invitations.
-- No provider is preconfigured; no row can acquire a provider-backed state until
-- a trusted administrator configures an approved adapter outside this packet.
CREATE TABLE convay_private.meeting_invitation_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid, meeting_record_id text NOT NULL, meeting_revision bigint NOT NULL CHECK(meeting_revision>0),
 user_id uuid NOT NULL, link_id text NOT NULL, link_revision bigint NOT NULL CHECK(link_revision>0),
 queued_by uuid NOT NULL, queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','dispatching','sent','delivered','failed','unknown','cancelled')),
 message_kind text NOT NULL DEFAULT 'invitation' CHECK(message_kind IN ('invitation','reminder')),
 reminder_target_scope text CHECK(reminder_target_scope IS NULL OR (message_kind='reminder' AND reminder_target_scope IN ('All Meeting Participants','Pending RSVPs','Unacknowledged Documents'))),
 reminder_freeze_ids uuid[] NOT NULL DEFAULT '{}',
 not_before timestamptz NOT NULL DEFAULT '-infinity',
 attempt integer NOT NULL DEFAULT 0 CHECK(attempt BETWEEN 0 AND 5),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 provider_key text, provider_message_id text, lease_id uuid, lease_until timestamptz,
 failure_code text, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(meeting_record_id,meeting_revision,user_id,message_kind,not_before)
);
CREATE TABLE convay_private.meeting_premeeting_requests (
 actor_id uuid NOT NULL, request_id uuid NOT NULL, tenant_id uuid, meeting_record_id text NOT NULL,
 action text NOT NULL, intent jsonb NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(actor_id,request_id)
);
CREATE TABLE convay_private.meeting_invitation_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, outbox_id uuid NOT NULL REFERENCES convay_private.meeting_invitation_outbox(id),
 previous_state text, state text NOT NULL, actor_id uuid, provider_event_id text, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX meeting_invitation_provider_event_unique ON convay_private.meeting_invitation_events(outbox_id,provider_event_id) WHERE provider_event_id IS NOT NULL;
CREATE TABLE convay_private.meeting_invitation_adapters (
 provider_key text PRIMARY KEY CHECK(provider_key ~ '^[a-z0-9_-]{1,64}$'),
 enabled boolean NOT NULL DEFAULT false
);
CREATE INDEX meeting_invitation_work_idx ON convay_private.meeting_invitation_outbox(state,queued_at);
ALTER TABLE convay_private.meeting_invitation_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_premeeting_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_invitation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_invitation_adapters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_invitation_outbox,convay_private.meeting_premeeting_requests,
 convay_private.meeting_invitation_events,convay_private.meeting_invitation_adapters FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.invitation_audit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   INSERT INTO convay_private.meeting_invitation_events(outbox_id,state,actor_id) VALUES(new.id,new.state,auth.uid());
 ELSIF new.state IS DISTINCT FROM old.state THEN
   INSERT INTO convay_private.meeting_invitation_events(outbox_id,previous_state,state,actor_id)
     VALUES(new.id,old.state,new.state,auth.uid());
 END IF;
 RETURN new;
END $$;
CREATE TRIGGER convay_invitation_audit AFTER INSERT OR UPDATE ON convay_private.meeting_invitation_outbox
 FOR EACH ROW EXECUTE FUNCTION convay_private.invitation_audit();

CREATE FUNCTION convay_private.premeeting_manage(p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE; a uuid:=auth.uid(); roster jsonb; item jsonb; prior convay_private.meeting_premeeting_requests%ROWTYPE;
 outrow convay_private.meeting_invitation_outbox%ROWTYPE; response text; note text; expected_revision bigint;
 deadline text; day date; zone text; current_day date; result jsonb; intent jsonb; users jsonb; user_text text; old_response text;
BEGIN
 IF coalesce(p_action,'') NOT IN ('queue','read_invitations','retry','respond','read_my_rsvp') THEN
   RAISE EXCEPTION 'Unknown pre-meeting operation' USING ERRCODE='22023'; END IF;
 IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>65536 THEN
   RAISE EXCEPTION 'Invalid pre-meeting payload' USING ERRCODE='22023'; END IF;
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,CASE WHEN p_action='respond' THEN 'mtg_rsvp' ELSE 'mtg_view' END);
 IF p_action IN ('queue','retry','read_invitations') THEN PERFORM convay_private.premeeting_manager(m); END IF;
 roster:=convay_private.premeeting_roster(m);
 IF p_action IN ('read_my_rsvp','respond') THEN
   SELECT value INTO item FROM pg_catalog.jsonb_array_elements(roster) WHERE value->>'user_id'=a::text;
   IF NOT FOUND THEN RAISE EXCEPTION 'Only the assigned participant may respond' USING ERRCODE='42501'; END IF;
   IF p_action='read_my_rsvp' THEN RETURN item||pg_catalog.jsonb_build_object('meeting_revision',m.revision,
     'meeting_id',m.payload->>'meeting_id'); END IF;
 END IF;
 IF p_action='read_invitations' THEN
   RETURN pg_catalog.jsonb_build_object('meeting_revision',m.revision,'provider_configured',
     EXISTS(SELECT 1 FROM convay_private.meeting_invitation_adapters WHERE enabled),
     'items',coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id',o.id,'user_id',o.user_id,'state',o.state,'revision',o.revision,'attempt',o.attempt,
      'meeting_revision',o.meeting_revision,'provider_message_id',o.provider_message_id,'failure_code',o.failure_code)
      ORDER BY o.queued_at,o.id) FROM convay_private.meeting_invitation_outbox o
      WHERE o.meeting_record_id=m.record_id AND o.tenant_id IS NOT DISTINCT FROM p_tenant_id AND o.message_kind='invitation'),'[]'::jsonb));
 END IF;
 IF p_request_id IS NULL OR coalesce(p_payload->>'meeting_revision','') !~ '^[1-9][0-9]{0,17}$' THEN
   RAISE EXCEPTION 'Request and meeting revision required' USING ERRCODE='22023'; END IF;
 intent:=p_payload;
 IF p_action='queue' THEN
   IF pg_catalog.jsonb_typeof(p_payload->'user_ids') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Recipient IDs required' USING ERRCODE='22023'; END IF;
   IF pg_catalog.jsonb_array_length(p_payload->'user_ids') NOT BETWEEN 1 AND 200 OR
     (SELECT count(DISTINCT value) FROM pg_catalog.jsonb_array_elements(p_payload->'user_ids'))<>pg_catalog.jsonb_array_length(p_payload->'user_ids') THEN
     RAISE EXCEPTION 'Unique recipients required' USING ERRCODE='22023'; END IF;
   SELECT pg_catalog.jsonb_agg(value ORDER BY value) INTO users FROM pg_catalog.jsonb_array_elements(p_payload->'user_ids');
   intent:=p_payload||pg_catalog.jsonb_build_object('user_ids',users);
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(a::text||':'||p_request_id::text,0));
 SELECT * INTO prior FROM convay_private.meeting_premeeting_requests WHERE actor_id=a AND request_id=p_request_id;
 IF FOUND THEN
   IF prior.action<>p_action OR prior.tenant_id IS DISTINCT FROM p_tenant_id OR prior.meeting_record_id<>p_record_id
      OR prior.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Request intent differs' USING ERRCODE='22023'; END IF;
   RETURN prior.result||'{"replayed":true}'::jsonb;
 END IF;
 IF m.revision<>(p_payload->>'meeting_revision')::bigint THEN RAISE EXCEPTION 'Stale meeting revision' USING ERRCODE='40001'; END IF;
 IF coalesce(m.payload->>'approval_status','') NOT IN ('Scheduled','Published') THEN
   RAISE EXCEPTION 'Meeting is not open for invitations or RSVP' USING ERRCODE='23514'; END IF;
 IF p_action='queue' THEN
   result:='[]';
   FOR user_text IN SELECT value#>>'{}' FROM pg_catalog.jsonb_array_elements(users) LOOP
     SELECT value INTO item FROM pg_catalog.jsonb_array_elements(roster) WHERE value->>'user_id'=user_text;
     IF NOT FOUND THEN RAISE EXCEPTION 'Recipient not on canonical roster' USING ERRCODE='42501'; END IF;
     IF NOT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=user_text::uuid AND u.email_confirmed_at IS NOT NULL
       AND nullif(u.email,'') IS NOT NULL) THEN RAISE EXCEPTION 'Verified recipient contact required' USING ERRCODE='23514'; END IF;
     INSERT INTO convay_private.meeting_invitation_outbox(tenant_id,meeting_record_id,meeting_revision,user_id,link_id,link_revision,queued_by)
       VALUES(p_tenant_id,m.record_id,m.revision,user_text::uuid,item->>'link_id',(item->>'link_revision')::bigint,a)
       ON CONFLICT(meeting_record_id,meeting_revision,user_id,message_kind,not_before) DO NOTHING;
     SELECT * INTO STRICT outrow FROM convay_private.meeting_invitation_outbox WHERE meeting_record_id=m.record_id
        AND meeting_revision=m.revision AND user_id=user_text::uuid AND message_kind='invitation';
     IF outrow.link_id IS DISTINCT FROM item->>'link_id' OR outrow.link_revision<>(item->>'link_revision')::bigint THEN
       RAISE EXCEPTION 'Recipient roster changed' USING ERRCODE='40001'; END IF;
     result:=result||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id',outrow.id,'user_id',outrow.user_id,'state',outrow.state,'revision',outrow.revision));
   END LOOP;
   result:=pg_catalog.jsonb_build_object('items',result,'provider_configured',EXISTS(SELECT 1 FROM convay_private.meeting_invitation_adapters WHERE enabled));
 ELSIF p_action='retry' THEN
   IF coalesce(p_payload->>'outbox_id','') !~ '^[0-9a-f-]{36}$' OR coalesce(p_payload->>'revision','') !~ '^[1-9][0-9]{0,17}$' THEN
     RAISE EXCEPTION 'Outbox identity and revision required' USING ERRCODE='22023'; END IF;
   SELECT * INTO outrow FROM convay_private.meeting_invitation_outbox WHERE id=(p_payload->>'outbox_id')::uuid
     AND meeting_record_id=m.record_id AND meeting_revision=m.revision AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND message_kind='invitation' FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Invitation unavailable' USING ERRCODE='42501'; END IF;
   IF outrow.revision<>(p_payload->>'revision')::bigint THEN RAISE EXCEPTION 'Stale invitation revision' USING ERRCODE='40001'; END IF;
   IF outrow.state<>'failed' OR outrow.attempt>=5 OR outrow.provider_message_id IS NOT NULL THEN
     RAISE EXCEPTION 'Only definitively failed attempts can retry' USING ERRCODE='23514'; END IF;
   IF NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(roster) a WHERE a.value->>'user_id'=outrow.user_id::text
      AND a.value->>'link_id'=outrow.link_id AND (a.value->>'link_revision')::bigint=outrow.link_revision) THEN
     RAISE EXCEPTION 'Recipient roster changed' USING ERRCODE='40001'; END IF;
   UPDATE convay_private.meeting_invitation_outbox SET state='queued',revision=revision+1,lease_id=NULL,lease_until=NULL,
      failure_code=NULL,provider_key=NULL,updated_at=clock_timestamp() WHERE id=outrow.id RETURNING * INTO outrow;
   result:=pg_catalog.jsonb_build_object('id',outrow.id,'state',outrow.state,'revision',outrow.revision);
 ELSE
   -- A participant can only modify the two existing canonical rows for self.
   -- Pending is a creation state, not a fabricated participant response.
   IF p_payload ? 'user_id' AND p_payload->>'user_id' IS DISTINCT FROM a::text THEN
     RAISE EXCEPTION 'RSVP actor mismatch' USING ERRCODE='42501'; END IF;
   IF coalesce(p_payload->>'rsvp_revision','') !~ '^[1-9][0-9]{0,17}$'
      OR (p_payload->>'rsvp_revision')::bigint<>(item->>'rsvp_revision')::bigint THEN
     RAISE EXCEPTION 'Stale RSVP revision' USING ERRCODE='40001'; END IF;
   response:=p_payload->>'response'; note:=coalesce(p_payload->>'decline_reason','');
   IF coalesce(response,'') NOT IN ('Accepted','Declined','Tentative') OR length(note)>1000
     OR (response<>'Declined' AND note<>'') OR p_payload ? 'proxy_nominee' THEN
     RAISE EXCEPTION 'Invalid RSVP response; proxy assignment requires its approved workflow' USING ERRCODE='23514'; END IF;
   IF NOT EXISTS(SELECT 1 FROM convay_private.meeting_invitation_outbox o WHERE o.meeting_record_id=m.record_id
      AND o.tenant_id IS NOT DISTINCT FROM p_tenant_id AND o.meeting_revision=m.revision AND o.user_id=a
      AND o.link_id=item->>'link_id' AND o.link_revision=(item->>'link_revision')::bigint
      AND o.message_kind='invitation' AND o.state IN ('sent','delivered')) THEN
     RAISE EXCEPTION 'No verified invitation for this roster revision' USING ERRCODE='42501'; END IF;
   deadline:=nullif(m.payload->>'rsvp_deadline','');zone:=split_part(coalesce(m.payload->>'time_zone',''),' (',1);
   IF deadline IS NOT NULL THEN
     IF deadline !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone)
       THEN RAISE EXCEPTION 'RSVP deadline is invalid' USING ERRCODE='23514'; END IF;
     BEGIN day:=deadline::date; EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
       RAISE EXCEPTION 'RSVP deadline is invalid' USING ERRCODE='23514'; END;
     current_day:=(clock_timestamp() AT TIME ZONE zone)::date;
     IF current_day>day THEN RAISE EXCEPTION 'RSVP deadline has passed' USING ERRCODE='23514'; END IF;
   END IF;
   old_response:=item->>'response';
   IF old_response=response THEN RAISE EXCEPTION 'RSVP response already recorded' USING ERRCODE='23514'; END IF;
   UPDATE public.convay_entity_records SET payload=payload||pg_catalog.jsonb_build_object(
     'response',response,'response_date',CASE WHEN EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN (clock_timestamp() AT TIME ZONE zone)::date ELSE (clock_timestamp() AT TIME ZONE 'UTC')::date END,'response_at',clock_timestamp(),'decline_reason',note,'response_actor_id',a::text)
     WHERE entity_key='bms.rsvp' AND record_id=item->>'rsvp_id' AND tenant_id IS NOT DISTINCT FROM p_tenant_id
       AND revision=(item->>'rsvp_revision')::bigint;
   IF NOT FOUND THEN RAISE EXCEPTION 'RSVP changed concurrently' USING ERRCODE='40001'; END IF;
   UPDATE public.convay_entity_records SET payload=payload||pg_catalog.jsonb_build_object('rsvp_status',response)
     WHERE entity_key='bms.participants' AND record_id=item->>'participant_id' AND tenant_id IS NOT DISTINCT FROM p_tenant_id
       AND revision=(item->>'participant_revision')::bigint;
   IF NOT FOUND THEN RAISE EXCEPTION 'Participant changed concurrently' USING ERRCODE='40001'; END IF;
   roster:=convay_private.premeeting_roster(m);
   SELECT value INTO STRICT item FROM pg_catalog.jsonb_array_elements(roster) WHERE value->>'user_id'=a::text;
   result:=item||pg_catalog.jsonb_build_object('meeting_revision',m.revision,'previous_response',old_response);
 END IF;
 INSERT INTO convay_private.meeting_premeeting_requests(actor_id,request_id,tenant_id,meeting_record_id,action,intent,result)
   VALUES(a,p_request_id,p_tenant_id,m.record_id,p_action,intent,result);
 RETURN result||'{"replayed":false}'::jsonb;
END $$;
CREATE FUNCTION public.convay_premeeting_manage(p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.premeeting_manage(p_action,p_tenant_id,p_record_id,p_request_id,p_payload)
$$;

-- Worker boundary: service-only, configured adapter, durable lease, explicit
-- provider evidence. No approved provider is installed or enabled here.
CREATE FUNCTION public.convay_premeeting_delivery_worker(p_action text,p_provider text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE o convay_private.meeting_invitation_outbox%ROWTYPE; m public.convay_entity_records%ROWTYPE;
 email text; next_state text; event_id text; msg text; lease uuid; item jsonb; roster_evidence jsonb;
BEGIN
 IF current_setting('request.jwt.claim.role',true) IS DISTINCT FROM 'service_role'
    AND coalesce(auth.jwt()->>'role','')<>'service_role' THEN
   RAISE EXCEPTION 'Trusted delivery adapter required' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM convay_private.meeting_invitation_adapters WHERE provider_key=p_provider AND enabled FOR SHARE;
 IF NOT FOUND THEN
   RAISE EXCEPTION 'Approved delivery adapter not configured' USING ERRCODE='42501'; END IF;
 IF coalesce(p_action,'') NOT IN ('claim','settle','callback') OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
   RAISE EXCEPTION 'Invalid delivery operation' USING ERRCODE='22023'; END IF;
 IF p_action='claim' THEN
   IF p_payload<>'{}'::jsonb THEN RAISE EXCEPTION 'Invalid claim payload' USING ERRCODE='22023'; END IF;
   -- Expired leases are UNKNOWN, never automatically resent after ambiguity.
   UPDATE convay_private.meeting_invitation_outbox SET state='unknown',revision=revision+1,updated_at=clock_timestamp()
      WHERE state='dispatching' AND lease_until<clock_timestamp() AND provider_key=p_provider;
   SELECT * INTO o FROM convay_private.meeting_invitation_outbox WHERE state='queued' AND attempt<5 AND not_before<=clock_timestamp()
      ORDER BY queued_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN RETURN '{"state":"empty"}'::jsonb; END IF;
   SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=o.meeting_record_id
      AND tenant_id IS NOT DISTINCT FROM o.tenant_id AND revision=o.meeting_revision FOR SHARE NOWAIT;
   IF NOT FOUND OR coalesce(m.payload->>'approval_status','') NOT IN ('Scheduled','Published')
     OR (o.message_kind='reminder' AND (convay_private.meeting_window(m.payload->>'meeting_date',m.payload->>'start_time',m.payload->>'end_time',m.payload->>'time_zone') IS NULL
       OR lower(convay_private.meeting_window(m.payload->>'meeting_date',m.payload->>'start_time',m.payload->>'end_time',m.payload->>'time_zone'))<=clock_timestamp()))
     OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records l WHERE l.entity_key='bms.meetingParticipantLinks'
       AND l.record_id=o.link_id AND l.revision=o.link_revision AND l.tenant_id IS NOT DISTINCT FROM o.tenant_id
       AND l.payload->>'user_id'=o.user_id::text AND l.payload->>'meeting_id'=m.payload->>'meeting_id')
     OR (o.tenant_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM convay_private.tenants t JOIN convay_private.tenant_memberships tm ON tm.tenant_id=t.id
       WHERE t.id=o.tenant_id AND t.lifecycle_state='active' AND tm.user_id=o.user_id AND tm.membership_state='active' AND tm.revoked_at IS NULL AND tm.revision>0))
   THEN
     UPDATE convay_private.meeting_invitation_outbox SET state='cancelled',revision=revision+1,updated_at=clock_timestamp() WHERE id=o.id;
     RETURN pg_catalog.jsonb_build_object('state','cancelled','id',o.id);
   END IF;
   -- Revalidate the complete canonical roster and lock its sources before
   -- granting a lease. A recipient link alone cannot certify an old queue
   -- after participant adapters, leadership, or membership have changed.
   BEGIN
     roster_evidence:=convay_private.premeeting_roster(m);
     SELECT value INTO item FROM jsonb_array_elements(roster_evidence)
       WHERE value->>'user_id'=o.user_id::text AND value->>'link_id'=o.link_id
         AND (value->>'link_revision')::bigint=o.link_revision;
     IF NOT FOUND THEN RAISE EXCEPTION 'Canonical recipient changed' USING ERRCODE='23514'; END IF;
     -- The invitation-only batch precedes the optional reminder batch.
     -- Do not resolve the reminder-specific function for legacy/invitation rows.
     IF o.reminder_target_scope IS NOT NULL THEN
       IF to_regprocedure('convay_private.reminder_scope_still_eligible(public.convay_entity_records,convay_private.meeting_invitation_outbox,jsonb,jsonb)') IS NULL
       THEN RAISE EXCEPTION 'Reminder scope guard unavailable' USING ERRCODE='23514'; END IF;
       IF NOT coalesce(convay_private.reminder_scope_still_eligible(m,o,item,roster_evidence),false)
       THEN RAISE EXCEPTION 'Reminder scope no longer eligible' USING ERRCODE='23514'; END IF;
     END IF;
   EXCEPTION WHEN insufficient_privilege OR check_violation OR invalid_parameter_value THEN
     UPDATE convay_private.meeting_invitation_outbox SET state='cancelled',revision=revision+1,
       failure_code='recipient_roster_unavailable',updated_at=clock_timestamp() WHERE id=o.id;
     RETURN pg_catalog.jsonb_build_object('state','cancelled','id',o.id);
   END;
   SELECT u.email INTO email FROM auth.users u JOIN public.user_profiles p ON p.user_id=u.id
      WHERE u.id=o.user_id AND p.account_status='active' AND u.email_confirmed_at IS NOT NULL;
   IF nullif(email,'') IS NULL THEN
     UPDATE convay_private.meeting_invitation_outbox SET state='cancelled',revision=revision+1,failure_code='recipient_unavailable',updated_at=clock_timestamp() WHERE id=o.id;
     RETURN pg_catalog.jsonb_build_object('state','cancelled','id',o.id);
   END IF;
   lease:=gen_random_uuid();
   UPDATE convay_private.meeting_invitation_outbox SET state='dispatching',provider_key=p_provider,lease_id=lease,
     lease_until=clock_timestamp()+interval '5 minutes',attempt=attempt+1,revision=revision+1,updated_at=clock_timestamp() WHERE id=o.id;
   RETURN pg_catalog.jsonb_build_object('state','dispatching','id',o.id,'lease_id',lease,'recipient_email',email,
     'meeting_record_id',o.meeting_record_id,'meeting_id',m.payload->>'meeting_id','meeting_title',m.payload->>'meeting_title',
     'meeting_date',m.payload->>'meeting_date','start_time',m.payload->>'start_time','time_zone',m.payload->>'time_zone',
     'message_kind',o.message_kind,'scheduled_for',CASE WHEN o.message_kind='reminder' THEN o.not_before ELSE NULL END,
     'provider_idempotency_key',o.id::text||':'||(o.attempt+1)::text);
 END IF;
 IF coalesce(p_payload->>'id','') !~ '^[0-9a-f-]{36}$' THEN RAISE EXCEPTION 'Invalid delivery ID' USING ERRCODE='22023'; END IF;
 SELECT * INTO o FROM convay_private.meeting_invitation_outbox WHERE id=(p_payload->>'id')::uuid AND provider_key=p_provider FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Delivery unavailable' USING ERRCODE='42501'; END IF;
 next_state:=p_payload->>'state';msg:=nullif(p_payload->>'provider_message_id','');event_id:=nullif(p_payload->>'provider_event_id','');
 IF p_action='settle' THEN
   IF o.lease_id::text IS DISTINCT FROM p_payload->>'lease_id' OR o.lease_id IS NULL THEN RAISE EXCEPTION 'Delivery lease mismatch' USING ERRCODE='42501'; END IF;
   IF o.state=next_state AND o.provider_message_id IS NOT DISTINCT FROM msg AND next_state IN ('sent','failed','unknown') THEN
     RETURN pg_catalog.jsonb_build_object('id',o.id,'state',o.state,'revision',o.revision,'replayed',true); END IF;
   IF o.state NOT IN ('dispatching','unknown') OR coalesce(next_state,'') NOT IN ('sent','failed','unknown')
     OR (next_state='sent' AND (msg IS NULL OR length(msg)>240))
     OR (next_state<>'sent' AND msg IS NOT NULL)
     OR (next_state='failed' AND coalesce(p_payload->>'failure_code','') !~ '^[a-z0-9_-]{1,80}$')
   THEN RAISE EXCEPTION 'Invalid dispatch outcome' USING ERRCODE='23514'; END IF;
   UPDATE convay_private.meeting_invitation_outbox SET state=next_state,provider_message_id=msg,
     failure_code=CASE WHEN next_state='failed' THEN p_payload->>'failure_code' ELSE NULL END,revision=revision+1,updated_at=clock_timestamp()
     WHERE id=o.id RETURNING * INTO o;
 ELSE
   -- The approved external adapter must authenticate the callback before this
   -- service-only RPC. A browser or a user role can never assert delivery.
   IF event_id IS NULL OR length(event_id)>240 OR msg IS NULL OR msg IS DISTINCT FROM o.provider_message_id
      OR next_state NOT IN ('delivered','failed') THEN RAISE EXCEPTION 'Invalid delivery callback' USING ERRCODE='23514'; END IF;
   IF EXISTS(SELECT 1 FROM convay_private.meeting_invitation_events e WHERE e.outbox_id=o.id AND e.provider_event_id=event_id AND e.state=next_state) THEN
      RETURN pg_catalog.jsonb_build_object('id',o.id,'state',o.state,'revision',o.revision,'replayed',true); END IF;
   IF o.state<>'sent' THEN RAISE EXCEPTION 'Delivery callback state mismatch' USING ERRCODE='23514'; END IF;
   UPDATE convay_private.meeting_invitation_outbox SET state=next_state,revision=revision+1,updated_at=clock_timestamp()
     WHERE id=o.id RETURNING * INTO o;
   INSERT INTO convay_private.meeting_invitation_events(outbox_id,previous_state,state,provider_event_id) VALUES(o.id,'sent',next_state,event_id);
 END IF;
 RETURN pg_catalog.jsonb_build_object('id',o.id,'state',o.state,'revision',o.revision,'replayed',false);
END $$;

REVOKE ALL ON FUNCTION convay_private.premeeting_actor(uuid,text),convay_private.premeeting_member(uuid,uuid),
 convay_private.premeeting_root(uuid,text,text),convay_private.premeeting_manager(public.convay_entity_records),
 convay_private.premeeting_roster(public.convay_entity_records),convay_private.invitation_audit()
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION convay_private.read_premeeting_roster(uuid,text),public.convay_read_premeeting_roster(uuid,text),
 convay_private.premeeting_manage(text,uuid,text,uuid,jsonb),public.convay_premeeting_manage(text,uuid,text,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.read_premeeting_roster(uuid,text),public.convay_read_premeeting_roster(uuid,text),
 convay_private.premeeting_manage(text,uuid,text,uuid,jsonb),public.convay_premeeting_manage(text,uuid,text,uuid,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.convay_premeeting_delivery_worker(text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_premeeting_delivery_worker(text,text,jsonb) TO service_role;
-- Scoped scheduling guard: tenant activation is still enforced by the existing
-- BEFORE trigger. A restored existing tenant record can be scheduled only with
-- current membership, permission, and its original approval requirement.
CREATE FUNCTION convay_private.guard_scoped_premeeting_schedule()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_status text; required_before text; required_after text;
BEGIN
 IF new.entity_key<>'bms.meetings' OR new.tenant_id IS NULL
   OR coalesce(new.payload->>'approval_status','') NOT IN ('Scheduled','Published') THEN RETURN new; END IF;
 IF TG_OP='UPDATE' THEN
   old_status:=old.payload->>'approval_status';
   required_before:=lower(btrim(coalesce(old.payload->>'require_pre_schedule_signoff','')));
   IF old_status=new.payload->>'approval_status' THEN RETURN new; END IF;
 ELSE old_status:='';required_before:=''; END IF;
 required_after:=lower(btrim(coalesce(new.payload->>'require_pre_schedule_signoff','')));
 PERFORM convay_private.premeeting_actor(new.tenant_id,'mtg_update');
 PERFORM convay_private.premeeting_manager(new);
 IF new.payload->>'approval_status'='Scheduled' AND old_status IS DISTINCT FROM 'Approved'
   AND (required_before IN ('true','yes','1','required','on') OR required_after IN ('true','yes','1','required','on')) THEN
   RAISE EXCEPTION 'Persisted sign-off requires approval before scheduling' USING ERRCODE='23514'; END IF;
 IF convay_private.meeting_window(new.payload->>'meeting_date',new.payload->>'start_time',new.payload->>'end_time',new.payload->>'time_zone') IS NULL THEN
   RAISE EXCEPTION 'Valid canonical meeting window required' USING ERRCODE='23514'; END IF;
 RETURN new;
END $$;
CREATE TRIGGER convay_a8_scoped_premeeting_schedule BEFORE INSERT OR UPDATE OF payload ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.guard_scoped_premeeting_schedule();

-- Final-state validation is deferred so the existing atomic parent-first
-- submission can complete all its children before checking the invariant.
CREATE FUNCTION convay_private.check_scoped_scheduled_roster()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE; tenant uuid; mid text; key text;
BEGIN
 IF TG_OP='DELETE' THEN tenant:=old.tenant_id;mid:=old.payload->>'meeting_id';key:=old.entity_key;
 ELSE tenant:=new.tenant_id;mid:=new.payload->>'meeting_id';key:=new.entity_key; END IF;
 IF tenant IS NULL OR key NOT IN ('bms.meetings','bms.meetingParticipantLinks','bms.participants','bms.rsvp') THEN RETURN NULL; END IF;
 IF TG_OP='UPDATE' AND key='bms.meetings' AND old.payload->>'approval_status'=new.payload->>'approval_status'
   AND old.payload->'meeting_date' IS NOT DISTINCT FROM new.payload->'meeting_date'
   AND old.payload->'start_time' IS NOT DISTINCT FROM new.payload->'start_time'
   AND old.payload->'end_time' IS NOT DISTINCT FROM new.payload->'end_time'
   AND old.payload->'time_zone' IS NOT DISTINCT FROM new.payload->'time_zone'
   AND old.payload->'committee' IS NOT DISTINCT FROM new.payload->'committee'
   AND old.payload->'chairperson_user_id' IS NOT DISTINCT FROM new.payload->'chairperson_user_id'
   AND old.payload->'secretary_user_id' IS NOT DISTINCT FROM new.payload->'secretary_user_id'
   AND old.payload->'organizer_user_id' IS NOT DISTINCT FROM new.payload->'organizer_user_id'
   AND old.payload->'allow_proxy_attendance' IS NOT DISTINCT FROM new.payload->'allow_proxy_attendance'
   AND old.payload->'proxy_cutoff_hours' IS NOT DISTINCT FROM new.payload->'proxy_cutoff_hours'
 THEN RETURN NULL; END IF;
 IF TG_OP='UPDATE' AND key<>'bms.meetings' AND old.payload->>'meeting_id' IS DISTINCT FROM new.payload->>'meeting_id' THEN
   RAISE EXCEPTION 'Canonical scheduled child cannot change meeting identity' USING ERRCODE='23514'; END IF;
 SELECT * INTO m FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
   AND x.tenant_id=tenant AND x.payload->>'meeting_id'=mid FOR UPDATE NOWAIT;
 IF NOT FOUND OR m.payload->>'approval_status' NOT IN ('Scheduled','Published') THEN RETURN NULL; END IF;
 PERFORM convay_private.premeeting_actor(tenant,'mtg_view');
 PERFORM convay_private.premeeting_roster(m);
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER convay_z9_scoped_scheduled_roster
 AFTER INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION convay_private.check_scoped_scheduled_roster();

-- Prevent a direct tenant registry PATCH from bypassing the revisioned
-- participant-response contract. Do not rewrite legacy unscoped admin paths.
-- Only the exact SECURITY DEFINER owner of premeeting_manage may execute a
-- protected RSVP mutation, and the request still binds auth.uid() to self.
CREATE FUNCTION convay_private.guard_scoped_rsvp_response()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE owner_name name; user_text text; mid text;
BEGIN
 IF new.tenant_id IS NULL OR new.entity_key NOT IN ('bms.rsvp','bms.participants') THEN RETURN new; END IF;
 IF new.entity_key='bms.rsvp' THEN
   IF old.payload->'response' IS NOT DISTINCT FROM new.payload->'response'
    AND old.payload->'response_date' IS NOT DISTINCT FROM new.payload->'response_date'
    AND old.payload->'response_at' IS NOT DISTINCT FROM new.payload->'response_at'
    AND old.payload->'decline_reason' IS NOT DISTINCT FROM new.payload->'decline_reason'
    AND old.payload->'response_actor_id' IS NOT DISTINCT FROM new.payload->'response_actor_id'
    AND old.payload->'proxy_nominee' IS NOT DISTINCT FROM new.payload->'proxy_nominee' THEN RETURN new; END IF;
 ELSE
   IF old.payload->'rsvp_status' IS NOT DISTINCT FROM new.payload->'rsvp_status' THEN RETURN new; END IF;
 END IF;
 SELECT pg_catalog.pg_get_userbyid(p.proowner) INTO owner_name FROM pg_catalog.pg_proc p
  WHERE p.oid='convay_private.premeeting_manage(text,uuid,text,uuid,jsonb)'::regprocedure;
 IF current_user IS DISTINCT FROM owner_name OR auth.uid() IS NULL
    OR NOT convay_private.tenant_member_active(new.tenant_id)
 THEN RAISE EXCEPTION 'Use the revisioned RSVP response RPC' USING ERRCODE='42501'; END IF;
 IF new.entity_key='bms.rsvp' THEN
   SELECT p.payload->>'user_id' INTO user_text FROM public.convay_entity_records p
    WHERE p.entity_key='bms.participants' AND p.tenant_id=new.tenant_id AND p.record_id=new.payload->>'participant_id'
    AND p.payload->>'meeting_id'=new.payload->>'meeting_id';
 ELSE user_text:=new.payload->>'user_id'; END IF;
 IF user_text IS DISTINCT FROM auth.uid()::text THEN RAISE EXCEPTION 'RSVP actor mismatch' USING ERRCODE='42501'; END IF;
 RETURN new;
END $$;
CREATE TRIGGER convay_a8_scoped_rsvp_response BEFORE UPDATE OF payload ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.guard_scoped_rsvp_response();

-- SQL07 immutable confirmation evidence, bound to canonical meeting and all
-- three roster row revisions. Does not set attendance/live quorum or invent a
-- status transition. A changed schedule, roster, response or rule is stale.
CREATE TABLE convay_private.meeting_roster_confirmations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,meeting_record_id text NOT NULL,
 meeting_revision bigint NOT NULL,roster_hash text NOT NULL,policy_hash text NOT NULL,
 roster jsonb NOT NULL,quorum jsonb NOT NULL,confirmed_by uuid NOT NULL,request_id uuid NOT NULL,
 confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(confirmed_by,request_id),
 UNIQUE(meeting_record_id,meeting_revision,roster_hash,policy_hash)
);
ALTER TABLE convay_private.meeting_roster_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_roster_confirmations FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.premeeting_quorum_forecast(m public.convay_entity_records,roster jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE q public.convay_entity_records%ROWTYPE; chosen public.convay_entity_records%ROWTYPE;
 n int:=0; eligible int; accepted int; required int; minimum int; pct numeric; roles text[];
 role_name text; missing_roles text[]:='{}'; required_unaccepted int; mid text:=m.payload->>'meeting_id';
BEGIN
 SELECT count(*) FILTER(WHERE value->'quorum_eligible'='true'::jsonb),
        count(*) FILTER(WHERE value->'quorum_eligible'='true'::jsonb AND value->>'response'='Accepted'),
        count(*) FILTER(WHERE value->'is_required'='true'::jsonb AND value->>'response'<>'Accepted')
 INTO eligible,accepted,required_unaccepted FROM pg_catalog.jsonb_array_elements(roster);
 FOR q IN SELECT * FROM public.convay_entity_records r WHERE r.entity_key='bms.quorumrules'
    AND r.tenant_id IS NOT DISTINCT FROM m.tenant_id AND r.payload->>'status'='Active'
    AND r.payload->>'meeting_id'=mid ORDER BY r.record_id FOR SHARE NOWAIT LOOP
   chosen:=q;n:=n+1;
 END LOOP;
 IF n=0 THEN
   FOR q IN SELECT * FROM public.convay_entity_records r WHERE r.entity_key='bms.quorumrules'
     AND r.tenant_id IS NOT DISTINCT FROM m.tenant_id AND r.payload->>'status'='Active'
     AND nullif(r.payload->>'meeting_id','') IS NULL
     AND r.payload->>'governance_body_id'=m.payload->>'committee'
     ORDER BY r.record_id FOR SHARE NOWAIT LOOP chosen:=q;n:=n+1; END LOOP;
 END IF;
 IF n=0 THEN RETURN pg_catalog.jsonb_build_object('state','not_configured','eligible',eligible,
    'accepted',accepted,'required_unaccepted',required_unaccepted,'live_quorum_verified',false); END IF;
 IF n<>1 OR coalesce(chosen.payload->>'rule_type','') NOT IN ('fixed_number','percentage')
    OR coalesce(chosen.payload->>'minimum_members_count','') !~ '^[0-9]{1,6}$'
    OR coalesce(chosen.payload->>'minimum_percentage','') !~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' THEN
   RAISE EXCEPTION 'Canonical quorum policy is ambiguous or unsupported' USING ERRCODE='23514'; END IF;
 minimum:=(chosen.payload->>'minimum_members_count')::int;pct:=(chosen.payload->>'minimum_percentage')::numeric;
 IF minimum>100000 OR pct>100 THEN RAISE EXCEPTION 'Invalid quorum thresholds' USING ERRCODE='23514'; END IF;
 required:=greatest(minimum,ceil(eligible*pct/100)::int);
 IF required<1 THEN RAISE EXCEPTION 'Positive quorum threshold required' USING ERRCODE='23514'; END IF;
 IF pg_catalog.jsonb_typeof(chosen.payload->'required_roles')='array' THEN
   SELECT array_agg(value) INTO roles FROM pg_catalog.jsonb_array_elements_text(chosen.payload->'required_roles');
 ELSIF pg_catalog.jsonb_typeof(chosen.payload->'required_roles')='string' THEN roles:=string_to_array(chosen.payload->>'required_roles',',');
 ELSE roles:='{}'; END IF;
 FOREACH role_name IN ARRAY coalesce(roles,'{}') LOOP
   role_name:=btrim(role_name);
   IF role_name<>'' AND NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(roster) a
      WHERE a.value->>'participant_type'=role_name AND a.value->>'response'='Accepted')
   THEN missing_roles:=array_append(missing_roles,role_name); END IF;
 END LOOP;
 RETURN pg_catalog.jsonb_build_object('state',CASE WHEN accepted>=required AND required_unaccepted=0 AND cardinality(missing_roles)=0 THEN 'expected' ELSE 'not_expected' END,
  'eligible',eligible,'accepted',accepted,'required',required,'required_unaccepted',required_unaccepted,
  'missing_roles',to_jsonb(missing_roles),'rule_id',chosen.record_id,'rule_revision',chosen.revision,'live_quorum_verified',false);
END $$;

CREATE FUNCTION convay_private.confirm_premeeting_roster(p_tenant_id uuid,p_record_id text,p_request_id uuid,p_expected_revision bigint,p_expected_roster_hash text,p_write boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE; r jsonb; q jsonb; rh text; qh text;
 old_row convay_private.meeting_roster_confirmations%ROWTYPE; current_row convay_private.meeting_roster_confirmations%ROWTYPE;
BEGIN
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 PERFORM convay_private.premeeting_manager(m);
 r:=convay_private.premeeting_roster(m);q:=convay_private.premeeting_quorum_forecast(m,r);
 rh:=encode(sha256(convert_to(r::text,'UTF8')),'hex');qh:=encode(sha256(convert_to(q::text,'UTF8')),'hex');
 SELECT * INTO current_row FROM convay_private.meeting_roster_confirmations WHERE meeting_record_id=m.record_id
   AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND meeting_revision=m.revision AND roster_hash=rh AND policy_hash=qh;
 IF NOT coalesce(p_write,false) THEN
   RETURN pg_catalog.jsonb_build_object('meeting_revision',m.revision,'roster_hash',rh,'quorum',q,
     'state',CASE WHEN current_row.id IS NOT NULL THEN 'confirmed'
        WHEN EXISTS(SELECT 1 FROM convay_private.meeting_roster_confirmations c WHERE c.meeting_record_id=m.record_id AND c.tenant_id IS NOT DISTINCT FROM p_tenant_id)
        THEN 'stale' ELSE 'not_confirmed' END,'confirmation_id',current_row.id);
 END IF;
 IF p_request_id IS NULL OR p_expected_revision IS DISTINCT FROM m.revision OR p_expected_roster_hash IS DISTINCT FROM rh THEN
   RAISE EXCEPTION 'Meeting roster revision is stale' USING ERRCODE='40001'; END IF;
 IF m.payload->>'approval_status' NOT IN ('Scheduled','Published') OR q->>'state'<>'expected' THEN
   RAISE EXCEPTION 'Required participant and configured quorum forecast must pass' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(r) a
    WHERE a.value->'is_required'='true'::jsonb AND a.value->>'response'<>'Accepted') THEN
   RAISE EXCEPTION 'Required RSVP not accepted' USING ERRCODE='23514'; END IF;
 SELECT * INTO old_row FROM convay_private.meeting_roster_confirmations WHERE confirmed_by=auth.uid() AND request_id=p_request_id;
 IF FOUND AND (old_row.meeting_record_id<>m.record_id OR old_row.tenant_id IS DISTINCT FROM p_tenant_id
   OR old_row.meeting_revision<>m.revision OR old_row.roster_hash<>rh OR old_row.policy_hash<>qh) THEN
   RAISE EXCEPTION 'Confirmation intent differs' USING ERRCODE='22023'; END IF;
 IF current_row.id IS NULL THEN
   INSERT INTO convay_private.meeting_roster_confirmations(tenant_id,meeting_record_id,meeting_revision,roster_hash,policy_hash,roster,quorum,confirmed_by,request_id)
     VALUES(p_tenant_id,m.record_id,m.revision,rh,qh,r,q,auth.uid(),p_request_id) RETURNING * INTO current_row;
 END IF;
 RETURN pg_catalog.jsonb_build_object('meeting_revision',m.revision,'roster_hash',rh,'quorum',q,'state','confirmed',
    'confirmation_id',current_row.id,'confirmed_by',current_row.confirmed_by,'confirmed_at',current_row.confirmed_at);
END $$;
CREATE FUNCTION public.convay_confirm_premeeting_roster(p_tenant_id uuid,p_record_id text,p_request_id uuid,p_expected_revision bigint,p_expected_roster_hash text,p_write boolean)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.confirm_premeeting_roster(p_tenant_id,p_record_id,p_request_id,p_expected_revision,p_expected_roster_hash,p_write)
$$;
REVOKE ALL ON FUNCTION convay_private.guard_scoped_premeeting_schedule(),convay_private.check_scoped_scheduled_roster(),
 convay_private.guard_scoped_rsvp_response(),convay_private.premeeting_quorum_forecast(public.convay_entity_records,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION convay_private.confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean),
 public.convay_confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean),
 public.convay_confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean) TO authenticated;


-- SQL07 finalization is distinct from provisional forecast confirmation.
-- The meeting revision scopes the lock; an authorized explicit reopen with
-- reason is append-only, and a changed meeting revision needs fresh evidence.
CREATE TABLE convay_private.meeting_roster_finalization_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tenant_id uuid, meeting_record_id text NOT NULL, meeting_revision bigint NOT NULL,
 confirmation_id uuid NOT NULL REFERENCES convay_private.meeting_roster_confirmations(id),
 action text NOT NULL CHECK(action IN ('finalize','reopen')),
 actor_id uuid NOT NULL, request_id uuid NOT NULL, reason text,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(actor_id,request_id)
);
CREATE INDEX meeting_roster_finalization_lookup ON convay_private.meeting_roster_finalization_events(meeting_record_id,meeting_revision,id DESC);
ALTER TABLE convay_private.meeting_roster_finalization_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_roster_finalization_events FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.active_roster_finalization(m public.convay_entity_records)
RETURNS convay_private.meeting_roster_finalization_events LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $lock$
 SELECT x FROM convay_private.meeting_roster_finalization_events x
 WHERE x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision
 ORDER BY id DESC LIMIT 1
$lock$;
CREATE FUNCTION convay_private.finalize_premeeting_roster(
 p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_expected_revision bigint,p_confirmation_id uuid,p_reason text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $final$
DECLARE m public.convay_entity_records%ROWTYPE; e convay_private.meeting_roster_finalization_events%ROWTYPE;
 old_e convay_private.meeting_roster_finalization_events%ROWTYPE; conf jsonb; a uuid:=auth.uid(); reason text:=nullif(btrim(p_reason),'');
BEGIN
 IF p_action NOT IN ('read','finalize','reopen') THEN RAISE EXCEPTION 'Unknown roster lock operation' USING ERRCODE='22023'; END IF;
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 PERFORM convay_private.premeeting_manager(m);
 e:=convay_private.active_roster_finalization(m);
 IF p_action='read' THEN
  RETURN pg_catalog.jsonb_build_object('meeting_revision',m.revision,'state',CASE WHEN e.action='finalize' THEN 'finalized' ELSE 'open' END,
    'event_id',e.id,'confirmation_id',e.confirmation_id,'actor_id',e.actor_id,'occurred_at',e.occurred_at);
 END IF;
 IF p_request_id IS NULL OR p_confirmation_id IS NULL OR p_expected_revision IS NULL OR length(coalesce(reason,''))>1000
 OR (p_action='reopen' AND reason IS NULL) OR (p_action='finalize' AND reason IS NOT NULL)
 THEN RAISE EXCEPTION 'Exact confirmation, request, revision and applicable reason required' USING ERRCODE='22023'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(a::text||':roster-lock:'||p_request_id::text,0));
 SELECT * INTO old_e FROM convay_private.meeting_roster_finalization_events WHERE actor_id=a AND request_id=p_request_id;
 IF FOUND THEN
   IF old_e.tenant_id IS DISTINCT FROM p_tenant_id OR old_e.meeting_record_id<>m.record_id
   OR old_e.meeting_revision<>p_expected_revision OR old_e.confirmation_id<>p_confirmation_id
   OR old_e.action<>p_action OR old_e.reason IS DISTINCT FROM reason THEN RAISE EXCEPTION 'Roster lock intent differs' USING ERRCODE='22023'; END IF;
   RETURN pg_catalog.jsonb_build_object('meeting_revision',old_e.meeting_revision,'state',CASE WHEN old_e.action='finalize' THEN 'finalized' ELSE 'open' END,
    'event_id',old_e.id,'confirmation_id',old_e.confirmation_id,'actor_id',old_e.actor_id,'occurred_at',old_e.occurred_at,'replayed',true);
 END IF;
 IF m.revision<>p_expected_revision THEN RAISE EXCEPTION 'Stale meeting revision' USING ERRCODE='40001'; END IF;
 IF coalesce(m.payload->>'approval_status','') NOT IN ('Scheduled','Published') THEN
   RAISE EXCEPTION 'Premeeting roster may only change before start' USING ERRCODE='23514'; END IF;
 IF p_action='finalize' THEN
  IF e.action='finalize' THEN RAISE EXCEPTION 'Roster is already finalized' USING ERRCODE='23514'; END IF;
  conf:=convay_private.confirm_premeeting_roster(p_tenant_id,p_record_id,NULL,NULL,NULL,false);
  IF conf->>'state'<>'confirmed' OR conf->>'confirmation_id' IS DISTINCT FROM p_confirmation_id::text THEN
   RAISE EXCEPTION 'Current exact roster confirmation required' USING ERRCODE='23514'; END IF;
  -- No approved alternate-assignment contract is evidenced; do not convert
  -- permission to nominate a proxy into proof that an alternate is verified.
  IF EXISTS(SELECT 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.rsvp'
    AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.payload->>'meeting_id'=m.payload->>'meeting_id'
    AND nullif(btrim(coalesce(x.payload->>'proxy_nominee','')),'') IS NOT NULL)
  THEN RAISE EXCEPTION 'Proxy alternate verification unavailable' USING ERRCODE='23514'; END IF;
 ELSE
  IF e.action IS DISTINCT FROM 'finalize' OR e.confirmation_id IS DISTINCT FROM p_confirmation_id THEN
   RAISE EXCEPTION 'Only the current finalized roster can reopen' USING ERRCODE='23514'; END IF;
 END IF;
 INSERT INTO convay_private.meeting_roster_finalization_events(tenant_id,meeting_record_id,meeting_revision,confirmation_id,
  action,actor_id,request_id,reason) VALUES(p_tenant_id,m.record_id,m.revision,p_confirmation_id,p_action,a,p_request_id,reason) RETURNING * INTO e;
 RETURN pg_catalog.jsonb_build_object('meeting_revision',m.revision,'state',CASE WHEN p_action='finalize' THEN 'finalized' ELSE 'open' END,
  'event_id',e.id,'confirmation_id',e.confirmation_id,'actor_id',e.actor_id,'occurred_at',e.occurred_at,'replayed',false);
END $final$;
CREATE FUNCTION public.convay_finalize_premeeting_roster(
 p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_expected_revision bigint,p_confirmation_id uuid,p_reason text
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.finalize_premeeting_roster(p_action,p_tenant_id,p_record_id,p_request_id,p_expected_revision,p_confirmation_id,p_reason)
$api$;

CREATE FUNCTION convay_private.guard_finalized_premeeting_roster()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $guard$
DECLARE row_data public.convay_entity_records%ROWTYPE; m public.convay_entity_records%ROWTYPE;
 e convay_private.meeting_roster_finalization_events%ROWTYPE;
BEGIN
 IF TG_OP='INSERT' THEN row_data:=new; ELSE row_data:=old; END IF;
 IF row_data.entity_key NOT IN ('bms.meetingParticipantLinks','bms.participants','bms.rsvp') THEN
   IF TG_OP='DELETE' THEN RETURN old; ELSE RETURN new; END IF;
 END IF;
 -- Parent row locking also serializes finalization with roster updates.
 SELECT * INTO m FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
  AND x.tenant_id IS NOT DISTINCT FROM row_data.tenant_id AND x.payload->>'meeting_id'=row_data.payload->>'meeting_id'
  FOR UPDATE NOWAIT;
 IF FOUND AND m.payload->>'approval_status' IN ('Scheduled','Published') THEN
   e:=convay_private.active_roster_finalization(m);
   IF e.action='finalize' THEN
     IF TG_OP='UPDATE' AND row_data.entity_key='bms.participants'
       AND (old.payload-'attendance_status') IS NOT DISTINCT FROM (new.payload-'attendance_status')
       AND old.tenant_id IS NOT DISTINCT FROM new.tenant_id AND old.record_id=new.record_id
     THEN RETURN new; END IF;
     RAISE EXCEPTION 'Finalized participant roster requires explicit authorized reopen' USING ERRCODE='23514';
   END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN old; ELSE RETURN new; END IF;
END $guard$;
CREATE TRIGGER convay_a9_finalized_roster BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.guard_finalized_premeeting_roster();
REVOKE ALL ON FUNCTION convay_private.active_roster_finalization(public.convay_entity_records),convay_private.guard_finalized_premeeting_roster() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION convay_private.finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text),
 public.convay_finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text),
 public.convay_finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text) TO authenticated;

SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-board-pack-batch'));

CREATE FUNCTION convay_private.resolve_pack_file_reference(
 p_tenant_id uuid,p_document_id text,p_version_id text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $file$
DECLARE
 c public.convay_document_content%ROWTYPE;
 o storage.objects%ROWTYPE;
 v_actor uuid:=auth.uid();
BEGIN
 IF v_actor IS NULL OR p_tenant_id IS NULL OR p_document_id IS NULL OR p_version_id IS NULL
    OR length(p_document_id) NOT BETWEEN 1 AND 160 OR length(p_version_id) NOT BETWEEN 1 AND 160
    OR p_document_id !~ '^[a-zA-Z0-9_-]+$' OR p_version_id !~ '^[a-zA-Z0-9_-]+$'
    OR p_version_id='latest' THEN
   RAISE EXCEPTION 'Canonical document and version required' USING ERRCODE='23514';
 END IF;
 PERFORM 1 FROM convay_private.tenant_memberships m
 JOIN convay_private.tenants t ON t.id=m.tenant_id
 JOIN public.user_profiles p ON p.user_id=m.user_id
 WHERE m.tenant_id=p_tenant_id AND m.user_id=v_actor
   AND m.membership_state='active' AND m.revoked_at IS NULL AND m.revision>0
   AND t.lifecycle_state='active' AND p.account_status='active'
 FOR SHARE OF m,t,p NOWAIT;
 IF NOT FOUND OR NOT coalesce(convay_private.registry_authorized('bms.documents','read'),false)
    OR NOT coalesce(convay_private.registry_authorized('bms.docversions','read'),false)
    OR NOT coalesce(convay_private.document_scope_authorized(p_document_id,'view'),false) THEN
   RAISE EXCEPTION 'Document reference unavailable' USING ERRCODE='42501';
 END IF;
 PERFORM 1 FROM public.convay_entity_records d
 JOIN public.convay_entity_records v ON v.entity_key='bms.docversions'
    AND v.record_id=p_version_id AND v.tenant_id=d.tenant_id
    AND v.payload->>'document_id'=d.record_id AND v.payload->>'version_id'=v.record_id
 WHERE d.entity_key='bms.documents' AND d.record_id=p_document_id
   AND d.tenant_id=p_tenant_id AND d.payload->>'doc_id'=p_document_id
   AND d.payload->>'approval_status' IN ('Approved','Published')
 FOR SHARE OF d,v NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'Document reference unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO c FROM public.convay_document_content
 WHERE id='file:'||p_document_id||':'||p_version_id
   AND document_id=p_document_id AND version_id=p_version_id AND content_type='original_file'
 FOR SHARE NOWAIT;
 IF NOT FOUND OR c.storage_path IS NULL
    OR split_part(c.storage_path,'/',1)<>p_document_id
    OR split_part(c.storage_path,'/',2)<>p_version_id
    OR split_part(c.storage_path,'/',3)<>'original'
    OR split_part(c.storage_path,'/',4) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR array_length(string_to_array(c.storage_path,'/'),1)<>4
    OR NOT coalesce(convay_private.storage_tenant_member_active(c.storage_path),false) THEN
   RAISE EXCEPTION 'Document content unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO o FROM storage.objects
 WHERE bucket_id='convay-documents' AND name=c.storage_path
 FOR SHARE NOWAIT;
 IF NOT FOUND OR nullif(o.version,'') IS NULL OR o.metadata IS NULL
    OR coalesce(o.metadata->>'size','') !~ '^[0-9]{1,12}$'
    OR nullif(o.metadata->>'mimetype','') IS NULL
    OR NOT EXISTS (SELECT 1 FROM storage.buckets b WHERE b.id='convay-documents' AND NOT b.public)
 THEN RAISE EXCEPTION 'Private stored object unavailable' USING ERRCODE='42501'; END IF;
 -- EntryForm file default: max 5 files, 2 MB each. The authoritative
 -- object metadata (not user metadata or request fields) must match content.
 IF (o.metadata->>'size')::bigint NOT BETWEEN 1 AND 104857600
    OR c.size IS DISTINCT FROM (o.metadata->>'size')::bigint
    OR c.mime_type IS DISTINCT FROM o.metadata->>'mimetype' THEN
   RAISE EXCEPTION 'Stored file metadata or size invalid' USING ERRCODE='23514';
 END IF;
 RETURN pg_catalog.jsonb_build_object('document_id',p_document_id,'version_id',p_version_id,
   'content_id',c.id,'storage_path',c.storage_path,'storage_version',o.version,'fileName',c.file_name,'sizeBytes',c.size);
END $file$;
REVOKE ALL ON FUNCTION convay_private.resolve_pack_file_reference(uuid,text,text) FROM PUBLIC,anon,authenticated;

CREATE TABLE convay_private.meeting_pack_freezes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
 pack_record_id text NOT NULL, pack_revision bigint NOT NULL CHECK(pack_revision>0),
 meeting_record_id text NOT NULL, meeting_revision bigint NOT NULL CHECK(meeting_revision>0),
 pins jsonb NOT NULL, ack_required boolean NOT NULL, review_deadline date,
 frozen_by uuid NOT NULL, request_id uuid NOT NULL, frozen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(pack_record_id,pack_revision), UNIQUE(frozen_by,request_id)
);
CREATE TABLE convay_private.meeting_pack_grants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), freeze_id uuid NOT NULL REFERENCES convay_private.meeting_pack_freezes(id),
 actor_id uuid NOT NULL, request_id uuid NOT NULL, expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(actor_id,request_id)
);
CREATE TABLE convay_private.meeting_pack_receipts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), grant_id uuid NOT NULL UNIQUE REFERENCES convay_private.meeting_pack_grants(id),
 actor_id uuid NOT NULL, authorized_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE convay_private.meeting_pack_acknowledgements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), freeze_id uuid NOT NULL REFERENCES convay_private.meeting_pack_freezes(id),
 actor_id uuid NOT NULL, grant_id uuid NOT NULL REFERENCES convay_private.meeting_pack_grants(id),
 acknowledged_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(freeze_id,actor_id)
);
ALTER TABLE convay_private.meeting_pack_freezes ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_pack_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_pack_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.meeting_pack_acknowledgements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_pack_freezes,convay_private.meeting_pack_grants,
 convay_private.meeting_pack_receipts,convay_private.meeting_pack_acknowledgements FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.pack_pins(p public.convay_entity_records)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $pins$
DECLARE l public.convay_entity_records%ROWTYPE; ref jsonb; pins jsonb:='[]'; total bigint:=0; n int:=0;
BEGIN
 PERFORM convay_private.premeeting_actor(p.tenant_id,'doc_download');
 FOR l IN SELECT * FROM public.convay_entity_records x
  WHERE x.entity_key='bms.doc.pack_links' AND x.tenant_id=p.tenant_id
  AND x.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id') AND x.payload->>'link_status'='active'
  ORDER BY CASE WHEN coalesce(x.payload->>'sort_order','') ~ '^[0-9]{1,8}$' THEN (x.payload->>'sort_order')::int ELSE 2147483647 END,
   x.record_id FOR SHARE NOWAIT LOOP
  n:=n+1;
  IF n>200 OR l.payload->>'link_id' IS DISTINCT FROM l.record_id OR
    EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(pins) a WHERE a.value->>'document_id'=l.payload->>'document_id')
  THEN RAISE EXCEPTION 'Invalid or duplicate pack document link' USING ERRCODE='23514'; END IF;
  ref:=convay_private.resolve_pack_file_reference(p.tenant_id,l.payload->>'document_id',l.payload->>'linked_version_id');
  IF nullif(ref->>'fileName','') IS NULL OR length(ref->>'fileName')>240
     OR (ref->>'fileName') ~ '[[:cntrl:]/]' THEN
    RAISE EXCEPTION 'Invalid stored filename' USING ERRCODE='23514'; END IF;
  total:=total+(ref->>'sizeBytes')::bigint;
  IF total>104857600 THEN RAISE EXCEPTION 'Board pack exceeds 100 MiB' USING ERRCODE='23514'; END IF;
  pins:=pins||pg_catalog.jsonb_build_array(ref||pg_catalog.jsonb_build_object('link_id',l.record_id,'link_revision',l.revision));
 END LOOP;
 IF n=0 THEN RAISE EXCEPTION 'No authorized pinned pack documents' USING ERRCODE='23514'; END IF;
 RETURN pins;
END $pins$;

CREATE FUNCTION convay_private.manage_meeting_pack(
 p_action text,p_tenant_id uuid,p_pack_id text,p_request_id uuid,p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $pack$
DECLARE p public.convay_entity_records%ROWTYPE; m public.convay_entity_records%ROWTYPE;
 f convay_private.meeting_pack_freezes%ROWTYPE; g convay_private.meeting_pack_grants%ROWTYPE;
 r convay_private.meeting_pack_receipts%ROWTYPE; a convay_private.meeting_pack_acknowledgements%ROWTYPE;
 actor uuid:=auth.uid(); mid text; files jsonb; pins jsonb; v_roster jsonb; deadline date; grant_id uuid; zone text;
BEGIN
 IF p_tenant_id IS NULL OR p_action NOT IN ('freeze','manifest','receipt','ack','read_ack') OR
   p_pack_id IS NULL OR length(p_pack_id) NOT BETWEEN 1 AND 180 OR p_payload IS NULL
   OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>8192
 THEN RAISE EXCEPTION 'Invalid tenant pack operation' USING ERRCODE='22023'; END IF;
 PERFORM convay_private.premeeting_actor(p_tenant_id,'pack_view');
 IF p_action='freeze' THEN PERFORM convay_private.premeeting_actor(p_tenant_id,'pack_publish'); END IF;
 SELECT * INTO p FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
  AND x.record_id=p_pack_id AND x.tenant_id=p_tenant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pack unavailable' USING ERRCODE='42501'; END IF;
 mid:=p.payload->>'meeting_id';
 IF mid IS NULL OR (p.payload ? 'related_meeting' AND p.payload->>'related_meeting' IS DISTINCT FROM mid)
 THEN RAISE EXCEPTION 'Canonical pack meeting identity required' USING ERRCODE='23514'; END IF;
 SELECT * INTO m FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings' AND x.tenant_id=p_tenant_id
  AND x.payload->>'meeting_id'=mid FOR UPDATE NOWAIT;
 IF NOT FOUND OR m.payload->>'approval_status' NOT IN ('Scheduled','Published') THEN
  RAISE EXCEPTION 'Scheduled meeting required' USING ERRCODE='23514'; END IF;
 SELECT * INTO p FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks' AND x.record_id=p_pack_id
  AND x.tenant_id=p_tenant_id AND x.payload->>'meeting_id'=mid FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pack changed concurrently' USING ERRCODE='40001'; END IF;
 v_roster:=convay_private.premeeting_roster(m);
 IF (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize'
   OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_roster_confirmations c
     WHERE c.id=(convay_private.active_roster_finalization(m)).confirmation_id
      AND c.tenant_id=p_tenant_id AND c.meeting_record_id=m.record_id AND c.meeting_revision=m.revision
      AND c.roster_hash=encode(sha256(convert_to(v_roster::text,'UTF8')),'hex')
      AND c.policy_hash=encode(sha256(convert_to(convay_private.premeeting_quorum_forecast(m,v_roster)::text,'UTF8')),'hex'))
 THEN RAISE EXCEPTION 'Current finalized participant confirmation required' USING ERRCODE='23514'; END IF;
 IF p_action='freeze' THEN
   PERFORM convay_private.premeeting_manager(m);
 ELSE
   IF NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(v_roster) x WHERE x.value->>'user_id'=actor::text AND x.value->>'response'='Accepted') THEN
    RAISE EXCEPTION 'Only current assigned participants may access pack' USING ERRCODE='42501'; END IF;
 END IF;
 pins:=convay_private.pack_pins(p);
 IF p_action='freeze' THEN
  IF p_request_id IS NULL OR coalesce(p_payload->>'expected_revision','') !~ '^[1-9][0-9]{0,17}$' THEN
    RAISE EXCEPTION 'Pack request and revision required' USING ERRCODE='22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':pack:'||p_request_id::text,0));
  SELECT * INTO f FROM convay_private.meeting_pack_freezes WHERE frozen_by=actor AND request_id=p_request_id;
  IF FOUND THEN
   IF f.pack_record_id<>p.record_id OR f.pack_revision<>(p_payload->>'expected_revision')::bigint+1
    OR f.pack_revision<>p.revision OR f.meeting_revision<>m.revision OR f.pins IS DISTINCT FROM pins
    OR p.payload->>'approval_status'<>'Published' THEN RAISE EXCEPTION 'Frozen pack intent changed' USING ERRCODE='40001'; END IF;
  ELSE
   IF p.payload->>'approval_status' IS DISTINCT FROM 'Approved' OR p.revision<>(p_payload->>'expected_revision')::bigint
    OR pg_catalog.jsonb_typeof(p.payload->'ack_required') IS DISTINCT FROM 'boolean' THEN
     RAISE EXCEPTION 'Approved pack with exact revision required' USING ERRCODE='23514'; END IF;
   IF p.payload->'ack_required'='true'::jsonb THEN
    IF coalesce(p.payload->>'review_deadline','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
     RAISE EXCEPTION 'Acknowledgement deadline required' USING ERRCODE='23514'; END IF;
    deadline:=(p.payload->>'review_deadline')::date;
    IF deadline<current_date OR deadline>(m.payload->>'meeting_date')::date THEN
     RAISE EXCEPTION 'Invalid acknowledgement deadline' USING ERRCODE='23514'; END IF;
   END IF;
   INSERT INTO convay_private.meeting_pack_freezes(tenant_id,pack_record_id,pack_revision,meeting_record_id,meeting_revision,pins,
    ack_required,review_deadline,frozen_by,request_id) VALUES(p_tenant_id,p.record_id,p.revision+1,m.record_id,m.revision,pins,
    (p.payload->>'ack_required')::boolean,deadline,actor,p_request_id) RETURNING * INTO f;
   UPDATE public.convay_entity_records SET payload=payload||pg_catalog.jsonb_build_object('approval_status','Published',
      'published_at',clock_timestamp(),'frozen_revision',f.pack_revision,'frozen_pack_id',f.id)
     WHERE entity_key='bms.boardpacks' AND record_id=p.record_id AND tenant_id=p_tenant_id AND revision=p.revision
     RETURNING * INTO p;
   IF NOT FOUND OR p.revision<>f.pack_revision THEN RAISE EXCEPTION 'Pack publication revision mismatch' USING ERRCODE='40001'; END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'freezeId',f.id,'frozenRevision',f.pack_revision,'approvalStatus','Published');
 END IF;
 IF p.payload->>'approval_status' IS DISTINCT FROM 'Published' THEN RAISE EXCEPTION 'Published pack required' USING ERRCODE='23514'; END IF;
 SELECT * INTO f FROM convay_private.meeting_pack_freezes x WHERE x.pack_record_id=p.record_id AND x.tenant_id=p_tenant_id
   AND x.pack_revision=p.revision AND x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision;
 IF NOT FOUND OR f.pins IS DISTINCT FROM pins THEN RAISE EXCEPTION 'Frozen material versions changed or unavailable' USING ERRCODE='40001'; END IF;
 IF p_action='read_ack' THEN
  SELECT * INTO a FROM convay_private.meeting_pack_acknowledgements x WHERE x.freeze_id=f.id AND x.actor_id=actor;
  RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'frozenRevision',f.pack_revision,'ackRequired',f.ack_required,
    'acknowledged',a.id IS NOT NULL,'acknowledgementId',a.id,'acknowledgedAt',a.acknowledged_at);
 END IF;
 IF p_action='manifest' THEN
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'Manifest request required' USING ERRCODE='22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':manifest:'||p_request_id::text,0));
  SELECT * INTO g FROM convay_private.meeting_pack_grants WHERE actor_id=actor AND request_id=p_request_id;
  IF FOUND THEN
   IF g.freeze_id<>f.id OR g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Manifest request expired or changed' USING ERRCODE='40001'; END IF;
  ELSE
   INSERT INTO convay_private.meeting_pack_grants(freeze_id,actor_id,request_id,expires_at)
    VALUES(f.id,actor,p_request_id,clock_timestamp()+interval '10 minutes') RETURNING * INTO g;
  END IF;
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('documentId',v->>'document_id','versionId',v->>'version_id',
   'fileName',v->>'fileName','sizeBytes',v->'sizeBytes') ORDER BY n) INTO files
   FROM pg_catalog.jsonb_array_elements(f.pins) WITH ORDINALITY x(v,n);
  RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'manifestId',g.id,'approvalStatus','Published',
    'frozenRevision',f.pack_revision,'expiresAt',g.expires_at,'files',files);
 END IF;
 IF coalesce(p_payload->>'manifest_id','') !~ '^[0-9a-f-]{36}$' THEN RAISE EXCEPTION 'Manifest identity required' USING ERRCODE='22023'; END IF;
 grant_id:=(p_payload->>'manifest_id')::uuid;
 SELECT * INTO g FROM convay_private.meeting_pack_grants x WHERE x.id=grant_id AND x.freeze_id=f.id AND x.actor_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Manifest unavailable' USING ERRCODE='42501'; END IF;
 IF g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Manifest expired' USING ERRCODE='23514'; END IF;
 IF p_action='receipt' THEN
  INSERT INTO convay_private.meeting_pack_receipts(grant_id,actor_id) VALUES(g.id,actor) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT r FROM convay_private.meeting_pack_receipts x WHERE x.grant_id=g.id AND x.actor_id=actor;
  RETURN pg_catalog.jsonb_build_object('receiptId',r.id,'packId',p.record_id,'manifestId',g.id,'authorizationOnly',true);
 END IF;
 IF NOT f.ack_required OR f.review_deadline IS NULL THEN RAISE EXCEPTION 'Acknowledgement not applicable' USING ERRCODE='23514'; END IF;
 SELECT * INTO a FROM convay_private.meeting_pack_acknowledgements x WHERE x.freeze_id=f.id AND x.actor_id=actor;
 IF NOT FOUND THEN
  zone:=split_part(coalesce(m.payload->>'time_zone',''),' (',1);
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN RAISE EXCEPTION 'Invalid meeting timezone' USING ERRCODE='23514'; END IF;
  IF (clock_timestamp() AT TIME ZONE zone)::date>f.review_deadline OR
   NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_receipts x WHERE x.grant_id=g.id AND x.actor_id=actor)
  THEN RAISE EXCEPTION 'Acknowledgement requires current material authorization before deadline' USING ERRCODE='23514'; END IF;
  INSERT INTO convay_private.meeting_pack_acknowledgements(freeze_id,actor_id,grant_id) VALUES(f.id,actor,g.id) RETURNING * INTO a;
 END IF;
 RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'frozenRevision',f.pack_revision,'acknowledged',true,
   'acknowledgementId',a.id,'acknowledgedAt',a.acknowledged_at);
END $pack$;
CREATE FUNCTION public.convay_manage_meeting_pack(p_action text,p_tenant_id uuid,p_pack_id text,p_request_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.manage_meeting_pack(p_action,p_tenant_id,p_pack_id,p_request_id,p_payload)
$api$;
REVOKE ALL ON FUNCTION convay_private.pack_pins(public.convay_entity_records) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION convay_private.manage_meeting_pack(text,uuid,text,uuid,jsonb),public.convay_manage_meeting_pack(text,uuid,text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.manage_meeting_pack(text,uuid,text,uuid,jsonb),public.convay_manage_meeting_pack(text,uuid,text,uuid,jsonb) TO authenticated;

-- Scoped publication cannot bypass the transactionally persisted frozen pins.
CREATE FUNCTION convay_private.guard_scoped_frozen_pack()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $guard$
DECLARE row_data public.convay_entity_records%ROWTYPE;
BEGIN
 IF TG_OP='INSERT' THEN row_data:=new; ELSE row_data:=old; END IF;
 IF row_data.tenant_id IS NULL THEN IF TG_OP='DELETE' THEN RETURN old; ELSE RETURN new; END IF; END IF;
 IF row_data.entity_key='bms.boardpacks' AND TG_OP<>'DELETE' AND new.payload->>'approval_status'='Published' THEN
   IF TG_OP='UPDATE' AND old.payload->>'approval_status'='Published' THEN
     IF EXISTS(SELECT 1 FROM convay_private.meeting_pack_freezes f WHERE f.pack_record_id=old.record_id AND f.tenant_id=old.tenant_id)
       AND new.payload IS DISTINCT FROM old.payload THEN RAISE EXCEPTION 'Published frozen pack requires a new controlled version' USING ERRCODE='23514'; END IF;
   ELSE
     IF TG_OP<>'UPDATE' OR old.payload->>'approval_status' IS DISTINCT FROM 'Approved'
       OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_freezes f WHERE f.pack_record_id=old.record_id AND f.tenant_id=old.tenant_id
         AND f.pack_revision=old.revision+1 AND f.frozen_by=auth.uid() AND f.id::text=new.payload->>'frozen_pack_id'
         AND f.pack_revision::text=new.payload->>'frozen_revision')
     THEN RAISE EXCEPTION 'Use the authorized frozen board pack publication RPC' USING ERRCODE='23514'; END IF;
   END IF;
 ELSIF row_data.entity_key='bms.doc.pack_links' THEN
   IF EXISTS(SELECT 1 FROM public.convay_entity_records p JOIN convay_private.meeting_pack_freezes f
     ON f.pack_record_id=p.record_id AND f.tenant_id=p.tenant_id AND f.pack_revision=p.revision
     WHERE p.entity_key='bms.boardpacks' AND p.tenant_id=row_data.tenant_id AND p.payload->>'approval_status'='Published'
       AND row_data.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id'))
   THEN RAISE EXCEPTION 'Frozen board pack links require a new controlled version' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN old; ELSE RETURN new; END IF;
END $guard$;
CREATE TRIGGER convay_a9_frozen_pack BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.guard_scoped_frozen_pack();
REVOKE ALL ON FUNCTION convay_private.guard_scoped_frozen_pack() FROM PUBLIC,anon,authenticated,service_role;

SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-readiness-batch'));

-- Exact manager-visible audience and due time, reused at queue inside the
-- same meeting lock. No raw document contents, names, or acknowledgement
-- records belonging to another tenant are returned.
CREATE FUNCTION convay_private.reminder_recipient_preview(
 m public.convay_entity_records, p_roster jsonb, p_scope text, p_hours numeric
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $preview$
DECLARE w tstzrange; due timestamptz; ids jsonb; missing_ids jsonb:='[]'::jsonb;
 pack_row public.convay_entity_records%ROWTYPE; f convay_private.meeting_pack_freezes%ROWTYPE;
 pack_count int:=0; freeze_ids uuid[]:='{}';
BEGIN
 PERFORM convay_private.premeeting_manager(m);
 IF p_scope IS NULL OR p_scope NOT IN ('All Meeting Participants','Pending RSVPs','Unacknowledged Documents')
  OR p_hours IS NULL OR p_hours NOT BETWEEN 1 AND 720 OR trunc(p_hours*3600)<>p_hours*3600
 THEN RAISE EXCEPTION 'Invalid reminder scope or lead time' USING ERRCODE='22023'; END IF;
 w:=convay_private.meeting_window(m.payload->>'meeting_date',m.payload->>'start_time',m.payload->>'end_time',m.payload->>'time_zone');
 IF w IS NULL OR lower(w)<=clock_timestamp() OR coalesce(m.payload->>'approval_status','') NOT IN ('Scheduled','Published')
 THEN RAISE EXCEPTION 'Upcoming scheduled meeting required' USING ERRCODE='23514'; END IF;
 due:=lower(w)-make_interval(secs=>(p_hours*3600)::double precision);
 IF due<=clock_timestamp() OR due>=lower(w)
 THEN RAISE EXCEPTION 'Reminder lead time has elapsed; choose a shorter lead time' USING ERRCODE='23514'; END IF;
 IF p_scope='Unacknowledged Documents' THEN
  IF m.tenant_id IS NULL THEN RAISE EXCEPTION 'Verified document acknowledgement recipients are unavailable' USING ERRCODE='23514'; END IF;
  PERFORM convay_private.premeeting_actor(m.tenant_id,'pack_view');
  -- Match the existing freeze/manifest eligibility and finalization contract.
  IF (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize'
    OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_roster_confirmations c
      WHERE c.id=(convay_private.active_roster_finalization(m)).confirmation_id
       AND c.tenant_id=m.tenant_id AND c.meeting_record_id=m.record_id AND c.meeting_revision=m.revision
       AND c.roster_hash=encode(sha256(convert_to(p_roster::text,'UTF8')),'hex')
       AND c.policy_hash=encode(sha256(convert_to(convay_private.premeeting_quorum_forecast(m,p_roster)::text,'UTF8')),'hex'))
  THEN RAISE EXCEPTION 'Current finalized participant confirmation required' USING ERRCODE='23514'; END IF;
  FOR pack_row IN SELECT * FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
   AND x.tenant_id=m.tenant_id AND x.payload->>'meeting_id'=m.payload->>'meeting_id'
   AND x.payload->>'approval_status'='Published' ORDER BY x.record_id FOR SHARE NOWAIT LOOP
   IF pack_row.payload ? 'related_meeting' AND pack_row.payload->>'related_meeting' IS DISTINCT FROM m.payload->>'meeting_id'
   THEN RAISE EXCEPTION 'Pack meeting identity changed' USING ERRCODE='23514'; END IF;
   SELECT * INTO f FROM convay_private.meeting_pack_freezes x WHERE x.pack_record_id=pack_row.record_id
    AND x.pack_revision=pack_row.revision AND x.tenant_id=m.tenant_id AND x.meeting_record_id=m.record_id
    AND x.meeting_revision=m.revision;
   IF NOT FOUND OR f.pins IS DISTINCT FROM convay_private.pack_pins(pack_row)
   THEN RAISE EXCEPTION 'Verified document acknowledgement recipients are unavailable' USING ERRCODE='23514'; END IF;
   pack_count:=pack_count+1;
   freeze_ids:=array_append(freeze_ids,f.id);
   IF f.ack_required THEN
    SELECT missing_ids||coalesce(jsonb_agg(v.value->'user_id'),'[]'::jsonb) INTO missing_ids
    FROM jsonb_array_elements(p_roster) v WHERE v.value->>'response'='Accepted'
      AND NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_acknowledgements a
                     WHERE a.freeze_id=f.id AND a.actor_id::text=v.value->>'user_id');
   END IF;
  END LOOP;
  IF pack_count=0 THEN RAISE EXCEPTION 'Verified document acknowledgement recipients are unavailable' USING ERRCODE='23514'; END IF;
  SELECT coalesce(jsonb_agg(DISTINCT value ORDER BY value),'[]'::jsonb) INTO ids FROM jsonb_array_elements(missing_ids);
 ELSE
  SELECT coalesce(jsonb_agg(v.value->'user_id' ORDER BY v.value->'user_id'),'[]'::jsonb) INTO ids
  FROM jsonb_array_elements(p_roster) v
  WHERE p_scope='All Meeting Participants' OR v.value->>'response'='Pending';
 END IF;
 RETURN jsonb_build_object('tenant_id',m.tenant_id,'record_id',m.record_id,'meeting_revision',m.revision,
  'target_scope',p_scope,'hours_before',p_hours,'user_ids',ids,'freeze_ids',to_jsonb(freeze_ids),
  'scheduled_for',to_char(due AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'));
END $preview$;
REVOKE ALL ON FUNCTION convay_private.reminder_recipient_preview(public.convay_entity_records,jsonb,text,numeric) FROM PUBLIC,anon,authenticated,service_role;

-- Private lease-time scope guard. This is not an actor's document access
-- endpoint: it returns only eligibility to the existing trusted worker.
-- No service-role or client grant is added to this helper.
CREATE FUNCTION convay_private.reminder_scope_still_eligible(
 m public.convay_entity_records,o convay_private.meeting_invitation_outbox,item jsonb,p_roster jsonb
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $scope$
DECLARE p public.convay_entity_records%ROWTYPE; f convay_private.meeting_pack_freezes%ROWTYPE;
 pin jsonb; current_ids uuid[]:='{}'; missing boolean:=false;
BEGIN
 IF o.reminder_target_scope='All Meeting Participants' THEN RETURN true; END IF;
 IF o.reminder_target_scope='Pending RSVPs' THEN RETURN item->>'response'='Pending'; END IF;
 IF o.reminder_target_scope IS DISTINCT FROM 'Unacknowledged Documents' OR m.tenant_id IS NULL
    OR item->>'response' IS DISTINCT FROM 'Accepted' OR cardinality(o.reminder_freeze_ids)=0 THEN RETURN false; END IF;
 IF (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize'
    OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_roster_confirmations c
      WHERE c.id=(convay_private.active_roster_finalization(m)).confirmation_id
       AND c.tenant_id=m.tenant_id AND c.meeting_record_id=m.record_id AND c.meeting_revision=m.revision
       AND c.roster_hash=encode(sha256(convert_to(p_roster::text,'UTF8')),'hex')
       AND c.policy_hash=encode(sha256(convert_to(convay_private.premeeting_quorum_forecast(m,p_roster)::text,'UTF8')),'hex'))
 THEN RETURN false; END IF;
 FOR p IN SELECT * FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
   AND x.tenant_id=m.tenant_id AND x.payload->>'meeting_id'=m.payload->>'meeting_id'
   AND x.payload->>'approval_status'='Published' ORDER BY x.record_id FOR SHARE NOWAIT LOOP
   IF p.payload ? 'related_meeting' AND p.payload->>'related_meeting' IS DISTINCT FROM m.payload->>'meeting_id' THEN RETURN false; END IF;
   SELECT * INTO f FROM convay_private.meeting_pack_freezes x WHERE x.pack_record_id=p.record_id
    AND x.pack_revision=p.revision AND x.tenant_id=m.tenant_id AND x.meeting_record_id=m.record_id
    AND x.meeting_revision=m.revision FOR SHARE NOWAIT;
   IF NOT FOUND OR NOT(f.id=ANY(o.reminder_freeze_ids)) THEN RETURN false; END IF;
   current_ids:=array_append(current_ids,f.id);
   -- Confirm immutable version and object identity; never expose file data.
   IF (SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.doc.pack_links'
     AND x.tenant_id=m.tenant_id AND x.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id')
     AND x.payload->>'link_status'='active')<>jsonb_array_length(f.pins) THEN RETURN false; END IF;
   FOR pin IN SELECT value FROM jsonb_array_elements(f.pins) LOOP
     PERFORM 1 FROM public.convay_entity_records l
      JOIN public.convay_entity_records d ON d.entity_key='bms.documents' AND d.tenant_id=l.tenant_id AND d.record_id=pin->>'document_id'
      JOIN public.convay_entity_records v ON v.entity_key='bms.docversions' AND v.tenant_id=l.tenant_id AND v.record_id=pin->>'version_id'
      JOIN public.convay_document_content c ON c.id=pin->>'content_id' AND c.document_id=d.record_id AND c.version_id=v.record_id
      JOIN storage.objects obj ON obj.bucket_id='convay-documents' AND obj.name=c.storage_path
      JOIN storage.buckets b ON b.id=obj.bucket_id AND NOT b.public
      WHERE l.entity_key='bms.doc.pack_links' AND l.tenant_id=m.tenant_id AND l.record_id=pin->>'link_id'
        AND l.revision=(pin->>'link_revision')::bigint AND l.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id')
        AND l.payload->>'link_status'='active' AND l.payload->>'document_id'=d.record_id AND l.payload->>'linked_version_id'=v.record_id
        AND d.payload->>'doc_id'=d.record_id AND d.payload->>'approval_status' IN ('Approved','Published')
        AND v.payload->>'document_id'=d.record_id AND v.payload->>'version_id'=v.record_id
        AND c.content_type='original_file' AND c.storage_path=pin->>'storage_path'
        AND c.file_name=pin->>'fileName' AND c.size=(pin->>'sizeBytes')::bigint
        AND obj.version=pin->>'storage_version' AND obj.metadata->>'size'=c.size::text AND obj.metadata->>'mimetype'=c.mime_type
      FOR SHARE OF l,d,v,c,obj,b NOWAIT;
     IF NOT FOUND THEN RETURN false; END IF;
   END LOOP;
   IF f.ack_required AND NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_acknowledgements a
     WHERE a.freeze_id=f.id AND a.actor_id=o.user_id) THEN missing:=true; END IF;
 END LOOP;
 RETURN current_ids=o.reminder_freeze_ids AND missing;
END $scope$;
REVOKE ALL ON FUNCTION convay_private.reminder_scope_still_eligible(public.convay_entity_records,convay_private.meeting_invitation_outbox,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.manage_meeting_reminders(p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $reminder$
DECLARE m public.convay_entity_records%ROWTYPE; roster jsonb; item jsonb; uid text;
 due_at timestamptz; w tstzrange; a uuid:=auth.uid(); prior convay_private.meeting_premeeting_requests%ROWTYPE;
 o convay_private.meeting_invitation_outbox%ROWTYPE; users jsonb; intent jsonb; result jsonb:='[]'; preview jsonb;
BEGIN
 IF p_action NOT IN ('queue','read','retry') OR p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
 OR octet_length(p_payload::text)>65536 THEN RAISE EXCEPTION 'Invalid reminder operation' USING ERRCODE='22023'; END IF;
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 PERFORM convay_private.premeeting_manager(m);
 roster:=convay_private.premeeting_roster(m);
 IF p_action='read' THEN
   IF p_payload<>'{}'::jsonb THEN
    IF p_request_id IS NOT NULL OR p_payload-ARRAY['target_scope','hours_before']<>'{}'::jsonb
      OR jsonb_typeof(p_payload->'hours_before') IS DISTINCT FROM 'number'
    THEN RAISE EXCEPTION 'Invalid reminder preview request' USING ERRCODE='22023'; END IF;
    RETURN convay_private.reminder_recipient_preview(m,roster,p_payload->>'target_scope',(p_payload->>'hours_before')::numeric);
   END IF;
   RETURN pg_catalog.jsonb_build_object('meeting_revision',m.revision,'provider_configured',
     EXISTS(SELECT 1 FROM convay_private.meeting_invitation_adapters WHERE enabled),
     'items',coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',x.id,'user_id',x.user_id,
        'state',x.state,'revision',x.revision,'attempt',x.attempt,'scheduled_for',x.not_before,'meeting_revision',x.meeting_revision,
        'failure_code',x.failure_code,'provider_message_id',x.provider_message_id) ORDER BY x.not_before,x.id)
        FROM convay_private.meeting_invitation_outbox x WHERE x.tenant_id IS NOT DISTINCT FROM p_tenant_id
        AND x.meeting_record_id=m.record_id AND x.message_kind='reminder'),'[]'::jsonb));
 END IF;
 IF p_request_id IS NULL OR coalesce(p_payload->>'meeting_revision','') !~ '^[1-9][0-9]{0,17}$'
 THEN RAISE EXCEPTION 'Reminder request and meeting revision required' USING ERRCODE='22023'; END IF;
 intent:=p_payload;
 IF p_action='queue' THEN
   IF pg_catalog.jsonb_typeof(p_payload->'user_ids') IS DISTINCT FROM 'array'
     OR coalesce(p_payload->>'scheduled_for','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(Z|[+-][0-9]{2}:[0-9]{2})$'
     THEN RAISE EXCEPTION 'Exact UTC or offset reminder and recipient IDs required' USING ERRCODE='22023'; END IF;
   due_at:=(p_payload->>'scheduled_for')::timestamptz;
   IF pg_catalog.jsonb_array_length(p_payload->'user_ids') NOT BETWEEN 1 AND 200 OR
    (SELECT count(DISTINCT value) FROM pg_catalog.jsonb_array_elements(p_payload->'user_ids'))<>pg_catalog.jsonb_array_length(p_payload->'user_ids')
    THEN RAISE EXCEPTION 'Unique recipients required' USING ERRCODE='22023'; END IF;
   SELECT pg_catalog.jsonb_agg(value ORDER BY value) INTO users FROM pg_catalog.jsonb_array_elements(p_payload->'user_ids');
   intent:=p_payload||pg_catalog.jsonb_build_object('user_ids',users,'scheduled_for',due_at);
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(a::text||':'||p_request_id::text,0));
 SELECT * INTO prior FROM convay_private.meeting_premeeting_requests WHERE actor_id=a AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.action<>'reminder_'||p_action OR prior.tenant_id IS DISTINCT FROM p_tenant_id OR prior.meeting_record_id<>p_record_id
   OR prior.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Reminder intent differs' USING ERRCODE='22023'; END IF;
  RETURN prior.result||'{"replayed":true}'::jsonb;
 END IF;
 IF m.revision<>(p_payload->>'meeting_revision')::bigint THEN RAISE EXCEPTION 'Stale meeting revision' USING ERRCODE='40001'; END IF;
 w:=convay_private.meeting_window(m.payload->>'meeting_date',m.payload->>'start_time',m.payload->>'end_time',m.payload->>'time_zone');
 IF w IS NULL OR lower(w)<=clock_timestamp() OR coalesce(m.payload->>'approval_status','') NOT IN ('Scheduled','Published')
 THEN RAISE EXCEPTION 'Upcoming scheduled meeting required' USING ERRCODE='23514'; END IF;
 IF p_action='queue' THEN
  IF due_at<=clock_timestamp() OR due_at>=lower(w) THEN RAISE EXCEPTION 'Reminder must be before meeting start and in future' USING ERRCODE='23514'; END IF;
  -- Keep the original explicit-user queue contract compatible. New scope-aware
  -- clients bind the exact current audience and lead time to their request.
  IF p_payload ? 'target_scope' OR p_payload ? 'hours_before' THEN
   IF p_payload-ARRAY['meeting_revision','user_ids','scheduled_for','target_scope','hours_before']<>'{}'::jsonb
      OR jsonb_typeof(p_payload->'hours_before') IS DISTINCT FROM 'number'
   THEN RAISE EXCEPTION 'Invalid scoped reminder request' USING ERRCODE='22023'; END IF;
   preview:=convay_private.reminder_recipient_preview(m,roster,p_payload->>'target_scope',(p_payload->>'hours_before')::numeric);
   IF preview->'user_ids' IS DISTINCT FROM users OR (preview->>'scheduled_for')::timestamptz IS DISTINCT FROM due_at
   THEN RAISE EXCEPTION 'Reminder audience or schedule changed; refresh and retry' USING ERRCODE='40001'; END IF;
  END IF;
  FOR uid IN SELECT value#>>'{}' FROM pg_catalog.jsonb_array_elements(users) LOOP
    SELECT value INTO item FROM pg_catalog.jsonb_array_elements(roster) WHERE value->>'user_id'=uid;
    IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=uid::uuid AND u.email_confirmed_at IS NOT NULL AND nullif(u.email,'') IS NOT NULL)
     THEN RAISE EXCEPTION 'Recipient unavailable' USING ERRCODE='42501'; END IF;
    IF NOT EXISTS(SELECT 1 FROM convay_private.meeting_invitation_outbox x WHERE x.meeting_record_id=m.record_id
     AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.meeting_revision=m.revision AND x.user_id=uid::uuid
     AND x.link_id=item->>'link_id' AND x.link_revision=(item->>'link_revision')::bigint
     AND x.message_kind='invitation' AND x.state IN ('sent','delivered'))
     THEN RAISE EXCEPTION 'Verified invitation required for reminder' USING ERRCODE='23514'; END IF;
    INSERT INTO convay_private.meeting_invitation_outbox(tenant_id,meeting_record_id,meeting_revision,user_id,link_id,link_revision,queued_by,message_kind,not_before,reminder_target_scope,reminder_freeze_ids)
     VALUES(p_tenant_id,m.record_id,m.revision,uid::uuid,item->>'link_id',(item->>'link_revision')::bigint,a,'reminder',due_at,p_payload->>'target_scope',ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(coalesce(preview->'freeze_ids','[]'::jsonb))))
     ON CONFLICT(meeting_record_id,meeting_revision,user_id,message_kind,not_before) DO NOTHING;
    SELECT * INTO STRICT o FROM convay_private.meeting_invitation_outbox x WHERE x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision
     AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.user_id=uid::uuid AND x.message_kind='reminder' AND x.not_before=due_at;
    IF o.link_id IS DISTINCT FROM item->>'link_id' OR o.link_revision<>(item->>'link_revision')::bigint
      OR o.reminder_target_scope IS DISTINCT FROM p_payload->>'target_scope'
      OR o.reminder_freeze_ids IS DISTINCT FROM ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(coalesce(preview->'freeze_ids','[]'::jsonb))) THEN
     RAISE EXCEPTION 'Reminder recipient changed' USING ERRCODE='40001'; END IF;
    result:=result||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id',o.id,'user_id',o.user_id,'state',o.state,
      'revision',o.revision,'scheduled_for',o.not_before));
  END LOOP;
  result:=pg_catalog.jsonb_build_object('items',result,'provider_configured',EXISTS(SELECT 1 FROM convay_private.meeting_invitation_adapters WHERE enabled));
 ELSE
  IF coalesce(p_payload->>'outbox_id','') !~ '^[0-9a-f-]{36}$' OR coalesce(p_payload->>'revision','') !~ '^[1-9][0-9]{0,17}$'
  THEN RAISE EXCEPTION 'Reminder identity and revision required' USING ERRCODE='22023'; END IF;
  SELECT * INTO o FROM convay_private.meeting_invitation_outbox x WHERE x.id=(p_payload->>'outbox_id')::uuid
   AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision
   AND x.message_kind='reminder' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reminder unavailable' USING ERRCODE='42501'; END IF;
  IF o.revision<>(p_payload->>'revision')::bigint THEN RAISE EXCEPTION 'Stale reminder revision' USING ERRCODE='40001'; END IF;
  IF o.state<>'failed' OR o.attempt>=5 OR o.provider_message_id IS NOT NULL THEN
   RAISE EXCEPTION 'Only definitively failed reminders can retry' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(roster) v WHERE v.value->>'user_id'=o.user_id::text
   AND v.value->>'link_id'=o.link_id AND (v.value->>'link_revision')::bigint=o.link_revision)
   THEN RAISE EXCEPTION 'Reminder recipient changed' USING ERRCODE='40001'; END IF;
  UPDATE convay_private.meeting_invitation_outbox SET state='queued',revision=revision+1,lease_id=NULL,lease_until=NULL,
    failure_code=NULL,provider_key=NULL,updated_at=clock_timestamp() WHERE id=o.id RETURNING * INTO o;
  result:=pg_catalog.jsonb_build_object('id',o.id,'state',o.state,'revision',o.revision);
 END IF;
 INSERT INTO convay_private.meeting_premeeting_requests(actor_id,request_id,tenant_id,meeting_record_id,action,intent,result)
 VALUES(a,p_request_id,p_tenant_id,m.record_id,'reminder_'||p_action,intent,result);
 RETURN result||'{"replayed":false}'::jsonb;
END $reminder$;
CREATE FUNCTION public.convay_manage_meeting_reminders(p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.manage_meeting_reminders(p_action,p_tenant_id,p_record_id,p_request_id,p_payload)
$api$;

CREATE FUNCTION convay_private.read_meeting_readiness(p_tenant_id uuid,p_record_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $ready$
DECLARE m public.convay_entity_records%ROWTYPE; roster jsonb; conf jsonb;
 inv_count int; required_count int; ack_missing int; pack_count int; blockers text[]:='{}'; room text;
 pack_row public.convay_entity_records%ROWTYPE; f convay_private.meeting_pack_freezes%ROWTYPE;
BEGIN
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 PERFORM convay_private.premeeting_manager(m);
 roster:=convay_private.premeeting_roster(m);
 conf:=convay_private.confirm_premeeting_roster(p_tenant_id,p_record_id,NULL,NULL,NULL,false);
 IF m.payload->>'approval_status' NOT IN ('Scheduled','Published') THEN blockers:=array_append(blockers,'meeting_not_scheduled'); END IF;
 IF conf->>'state'<>'confirmed' THEN blockers:=array_append(blockers,'roster_not_confirmed'); END IF;
 IF (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize' THEN blockers:=array_append(blockers,'roster_not_finalized'); END IF;
 IF conf->'quorum'->>'state'<>'expected' THEN blockers:=array_append(blockers,'quorum_forecast_not_met'); END IF;
 SELECT count(*) FILTER(WHERE value->'is_required'='true'::jsonb),count(*) FILTER(WHERE value->'is_required'='true'::jsonb AND EXISTS(
  SELECT 1 FROM convay_private.meeting_invitation_outbox o WHERE o.tenant_id IS NOT DISTINCT FROM p_tenant_id AND o.meeting_record_id=m.record_id
    AND o.meeting_revision=m.revision AND o.user_id::text=value->>'user_id' AND o.link_id=value->>'link_id'
    AND o.link_revision=(value->>'link_revision')::bigint AND o.message_kind='invitation' AND o.state IN ('sent','delivered')))
 INTO required_count,inv_count FROM pg_catalog.jsonb_array_elements(roster);
 IF inv_count<required_count THEN blockers:=array_append(blockers,'required_invitations_unverified'); END IF;
 pack_count:=0;ack_missing:=0;
 FOR pack_row IN SELECT * FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
   AND x.tenant_id IS NOT DISTINCT FROM p_tenant_id AND x.payload->>'meeting_id'=m.payload->>'meeting_id'
   AND x.payload->>'approval_status'='Published' ORDER BY x.record_id FOR SHARE NOWAIT LOOP
   SELECT * INTO f FROM convay_private.meeting_pack_freezes x WHERE x.pack_record_id=pack_row.record_id AND x.pack_revision=pack_row.revision
    AND x.tenant_id=p_tenant_id AND x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision;
   IF NOT FOUND THEN blockers:=array_append(blockers,'published_pack_not_frozen'); CONTINUE; END IF;
   BEGIN
     IF convay_private.pack_pins(pack_row) IS DISTINCT FROM f.pins THEN blockers:=array_append(blockers,'material_versions_changed'); CONTINUE; END IF;
   EXCEPTION WHEN insufficient_privilege OR check_violation THEN blockers:=array_append(blockers,'materials_unavailable'); CONTINUE;
   END;
   pack_count:=pack_count+1;
   IF f.ack_required THEN
     ack_missing:=ack_missing+(SELECT count(*) FROM pg_catalog.jsonb_array_elements(roster) v WHERE v.value->>'response'='Accepted'
      AND NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_acknowledgements a WHERE a.freeze_id=f.id AND a.actor_id::text=v.value->>'user_id'));
   END IF;
 END LOOP;
 IF pack_count=0 THEN blockers:=array_append(blockers,'material_applicability_unverified'); END IF;
 IF ack_missing>0 THEN blockers:=array_append(blockers,'material_acknowledgements_missing'); END IF;
 room:='unverified';
 -- No client metadata or absence of external data is accepted as room health.
 blockers:=array_append(blockers,'room_or_physical_readiness_unverified');
 RETURN pg_catalog.jsonb_build_object('meeting_revision',m.revision,'confirmation',conf,'required_invitation_count',required_count,
  'verified_invitation_count',inv_count,'frozen_pack_count',pack_count,'missing_acknowledgements',ack_missing,
  'room_health',room,'live_quorum_verified',false,'host_unlock_verified',false,'state','unverified','blockers',to_jsonb(blockers));
END $ready$;
CREATE FUNCTION public.convay_read_meeting_readiness(p_tenant_id uuid,p_record_id text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.read_meeting_readiness(p_tenant_id,p_record_id)
$api$;
REVOKE ALL ON FUNCTION convay_private.manage_meeting_reminders(text,uuid,text,uuid,jsonb),public.convay_manage_meeting_reminders(text,uuid,text,uuid,jsonb),
 convay_private.read_meeting_readiness(uuid,text),public.convay_read_meeting_readiness(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.manage_meeting_reminders(text,uuid,text,uuid,jsonb),public.convay_manage_meeting_reminders(text,uuid,text,uuid,jsonb),
 convay_private.read_meeting_readiness(uuid,text),public.convay_read_meeting_readiness(uuid,text) TO authenticated;

SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
CREATE TABLE convay_private.minutes_review_commands (
 actor_id uuid NOT NULL, request_id uuid NOT NULL, tenant_id uuid,
 meeting_record_id text NOT NULL, minutes_record_id text NOT NULL,
 intent jsonb NOT NULL, intent_hash text NOT NULL, receipt jsonb NOT NULL,
 PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE convay_private.minutes_review_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.minutes_review_commands FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.commit_minutes_review(
 p_tenant_id uuid,p_record_id text,p_minutes_id text,p_request_id uuid,
 p_expected_revision bigint,p_decision text,p_comment text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a uuid; m public.convay_entity_records%ROWTYPE; n public.convay_entity_records%ROWTYPE;
 prior convay_private.minutes_review_commands%ROWTYPE; intent jsonb; h text;
 target text; label text; patch jsonb; review_id text; actor_name text; at_time timestamptz;
 result jsonb; note text:=btrim(coalesce(p_comment,''));
BEGIN
 a:=convay_private.premeeting_actor(p_tenant_id,'arc_view');
 -- Match existing registry RLS for both sides of the transaction.
 IF NOT convay_private.registry_authorized('bms.minutes','update')
 OR NOT convay_private.registry_authorized('bms.reviews','create')
 OR NOT convay_private.registry_authorized('bms.reviews','read')
 THEN RAISE EXCEPTION 'Minutes and review permissions required' USING ERRCODE='42501'; END IF;
 IF p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<1
 OR coalesce(p_decision,'') NOT IN ('advance','revision')
 OR p_minutes_id IS NULL OR length(p_minutes_id) NOT BETWEEN 1 AND 180
 OR length(note)>4000 THEN RAISE EXCEPTION 'Invalid minutes review intent' USING ERRCODE='22023'; END IF;
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 SELECT * INTO n FROM public.convay_entity_records WHERE entity_key='bms.minutes'
 AND record_id=p_minutes_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id
 AND payload->>'meeting_id'=m.payload->>'meeting_id' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Minutes unavailable' USING ERRCODE='42501'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Active reviewer required' USING ERRCODE='42501'; END IF;
 intent:=jsonb_build_object('tenant_id',p_tenant_id,'record_id',p_record_id,'minutes_id',p_minutes_id,
 'expected_revision',p_expected_revision,'decision',p_decision,'comment',note);
 h:=encode(sha256(convert_to(intent::text,'UTF8')),'hex');
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(a::text||':minutes-review:'||p_request_id::text,0));
 SELECT * INTO prior FROM convay_private.minutes_review_commands WHERE actor_id=a AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.intent IS DISTINCT FROM intent OR prior.intent_hash IS DISTINCT FROM h
  THEN RAISE EXCEPTION 'Minutes review request intent differs' USING ERRCODE='22023'; END IF;
  RETURN prior.receipt||'{"replayed":true}'::jsonb;
 END IF;
 IF n.revision<>p_expected_revision THEN RAISE EXCEPTION 'Stale minutes revision' USING ERRCODE='40001'; END IF;
 IF p_decision='revision' THEN
  IF n.payload->>'approval_status' NOT IN ('Under Secretary Review','Under Chairperson Review','Member Review')
  OR length(note)<10 THEN RAISE EXCEPTION 'Review-stage revision instructions required' USING ERRCODE='23514'; END IF;
  target:='Revision Requested'; label:=target;
  patch:=jsonb_build_object('approval_status',target,'revision_instructions',note);
 ELSE
  target:=CASE n.payload->>'approval_status'
   WHEN 'Draft' THEN 'Under Secretary Review' WHEN 'Revision Requested' THEN 'Under Secretary Review'
   WHEN 'Under Secretary Review' THEN 'Under Chairperson Review' WHEN 'Under Chairperson Review' THEN 'Member Review'
   WHEN 'Member Review' THEN 'Approved' WHEN 'Approved' THEN 'Signed' ELSE NULL END;
  IF target IS NULL THEN RAISE EXCEPTION 'Invalid minutes stage' USING ERRCODE='23514'; END IF;
  label:=CASE WHEN target='Under Secretary Review' THEN 'Submitted for Secretary Review' ELSE target END;
  patch:=jsonb_build_object('approval_status',target);
  IF n.payload->>'approval_status'='Revision Requested' THEN
   IF coalesce(n.payload->>'version','') !~ '^(0|[1-9][0-9]{0,3})[.](0|[1-9][0-9]{0,3})$'
   THEN RAISE EXCEPTION 'Invalid stored minutes version' USING ERRCODE='23514'; END IF;
   patch:=patch||jsonb_build_object('version',split_part(n.payload->>'version','.',1)||'.'||(split_part(n.payload->>'version','.',2)::integer+1)::text);
  END IF;
 END IF;
 at_time:=clock_timestamp();
 review_id:='REV-'||a::text||'-'||p_request_id::text;
 -- Existing source-integrity and permission triggers enforce reviewer role,
 -- source identity, version history, signing metadata and immutable content.
 UPDATE public.convay_entity_records SET payload=payload||patch WHERE entity_key='bms.minutes'
 AND record_id=p_minutes_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=p_expected_revision
 RETURNING * INTO n;
 IF NOT FOUND OR n.revision<>p_expected_revision+1 OR n.payload->>'approval_status' IS DISTINCT FROM target
 THEN RAISE EXCEPTION 'Incomplete minutes state transition' USING ERRCODE='55000'; END IF;
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
 VALUES('bms.reviews',review_id,p_tenant_id,jsonb_build_object('id',review_id,'review_id',review_id,
 'entity_type','minutes_review','meeting_id',m.payload->>'meeting_id','minutes_id',p_minutes_id,
 'reviewer',actor_name,'reviewer_user_id',a,'decision',label,'comments',note,'request_id',p_request_id,
 'created_at',at_time,'minutes_revision',n.revision));
 result:=jsonb_build_object('state','committed','request_id',p_request_id,'tenant_id',p_tenant_id,
 'record_id',p_record_id,'minutes_id',p_minutes_id,'minutes_revision',n.revision,
 'approval_status',target,'version',n.payload->>'version','review_id',review_id,'actor_id',a,'recorded_at',at_time);
 INSERT INTO convay_private.minutes_review_commands(actor_id,request_id,tenant_id,meeting_record_id,minutes_record_id,intent,intent_hash,receipt)
 VALUES(a,p_request_id,p_tenant_id,p_record_id,p_minutes_id,intent,h,result);
 RETURN result||'{"replayed":false}'::jsonb;
END $fn$;
CREATE FUNCTION public.convay_commit_minutes_review(
 p_tenant_id uuid,p_record_id text,p_minutes_id text,p_request_id uuid,
 p_expected_revision bigint,p_decision text,p_comment text
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.commit_minutes_review(p_tenant_id,p_record_id,p_minutes_id,p_request_id,p_expected_revision,p_decision,p_comment)
$api$;
REVOKE ALL ON FUNCTION convay_private.commit_minutes_review(uuid,text,text,uuid,bigint,text,text),
 public.convay_commit_minutes_review(uuid,text,text,uuid,bigint,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.commit_minutes_review(uuid,text,text,uuid,bigint,text,text),
 public.convay_commit_minutes_review(uuid,text,text,uuid,bigint,text,text) TO authenticated;
REVOKE ALL ON FUNCTION convay_private.resolve_pack_file_reference(uuid,text,text) FROM service_role;
DO $verify$
DECLARE f regprocedure; t regclass; v_role text;
BEGIN
 IF md5(pg_get_functiondef('convay_private.premeeting_actor(uuid,text)'::regprocedure)) IS DISTINCT FROM '26760276d9f123176a72eabae4af7b09' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_actor(uuid,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_actor(uuid,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_actor(uuid,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.premeeting_member(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'ab95166e327aa0e26f0e2f9f48763dd8' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_member(uuid,uuid)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_member(uuid,uuid)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_member(uuid,uuid)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.premeeting_root(uuid,text,text)'::regprocedure)) IS DISTINCT FROM '86a103d25d39524f229b1b1e2c3a7587' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_root(uuid,text,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_root(uuid,text,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_root(uuid,text,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.premeeting_manager(public.convay_entity_records)'::regprocedure)) IS DISTINCT FROM '364536eecc38f8d8ad0abd4858aa8f9c' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_manager(public.convay_entity_records)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_manager(public.convay_entity_records)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_manager(public.convay_entity_records)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.premeeting_roster(public.convay_entity_records)'::regprocedure)) IS DISTINCT FROM 'b91d258fea8b9111777cadaffd60384e' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.premeeting_roster(public.convay_entity_records)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.premeeting_roster(public.convay_entity_records)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.premeeting_roster(public.convay_entity_records)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('convay_private.read_premeeting_roster(uuid,text)'::regprocedure)) IS DISTINCT FROM 'dfc55f609e8d13e865f303da8f2d264d' OR (SELECT proacl::text FROM pg_proc WHERE oid='convay_private.read_premeeting_roster(uuid,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='convay_private.read_premeeting_roster(uuid,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: convay_private.read_premeeting_roster(uuid,text)' USING ERRCODE='55000'; END IF;
 IF md5(pg_get_functiondef('public.convay_read_premeeting_roster(uuid,text)'::regprocedure)) IS DISTINCT FROM '1edf9462d205f5d3f79d1f070e5362e8' OR (SELECT proacl::text FROM pg_proc WHERE oid='public.convay_read_premeeting_roster(uuid,text)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres}' OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.convay_read_premeeting_roster(uuid,text)'::regprocedure) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'Existing roster function or grant changed: public.convay_read_premeeting_roster(uuid,text)' USING ERRCODE='55000'; END IF;
 IF (SELECT md5(coalesce(string_agg(to_jsonb(r)::text,E'\n' ORDER BY entity_key,record_id),'')) FROM public.convay_entity_records r) IS DISTINCT FROM current_setting('convay.widget_batch_rows',true) OR (SELECT md5(string_agg(tgname||':'||pg_get_triggerdef(oid)||':'||tgenabled::text,E'\n' ORDER BY tgname)) FROM pg_trigger WHERE tgrelid='public.convay_entity_records'::regclass AND NOT tgisinternal AND tgname NOT IN ('convay_a8_scoped_premeeting_schedule','convay_z9_scoped_scheduled_roster','convay_a8_scoped_rsvp_response','convay_a9_finalized_roster','convay_a9_frozen_pack')) IS DISTINCT FROM '2489f69d6ae91bb48dbf715ed663bedf' OR (SELECT md5(string_agg(policyname||':'||permissive||':'||roles::text||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,''),E'\n' ORDER BY policyname)) FROM pg_policies WHERE schemaname='public' AND tablename='convay_entity_records') IS DISTINCT FROM 'ba05d35db5e0a24c248f7eb22759c720' THEN RAISE EXCEPTION 'Existing records, trigger or RLS policy changed during installation' USING ERRCODE='55000'; END IF;
 FOREACH t IN ARRAY ARRAY['convay_private.meeting_invitation_outbox'::regclass,'convay_private.meeting_premeeting_requests'::regclass,'convay_private.meeting_invitation_events'::regclass,'convay_private.meeting_invitation_adapters'::regclass,'convay_private.meeting_roster_confirmations'::regclass,'convay_private.meeting_roster_finalization_events'::regclass,'convay_private.meeting_pack_freezes'::regclass,'convay_private.meeting_pack_grants'::regclass,'convay_private.meeting_pack_receipts'::regclass,'convay_private.meeting_pack_acknowledgements'::regclass,'convay_private.minutes_review_commands'::regclass] LOOP
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=t) THEN RAISE EXCEPTION 'New private table RLS disabled'; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
   IF has_table_privilege(v_role,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN RAISE EXCEPTION 'New private table grant mismatch'; END IF;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['convay_private.invitation_audit()'::regprocedure,'convay_private.guard_scoped_premeeting_schedule()'::regprocedure,'convay_private.check_scoped_scheduled_roster()'::regprocedure,'convay_private.guard_scoped_rsvp_response()'::regprocedure,'convay_private.premeeting_quorum_forecast(public.convay_entity_records,jsonb)'::regprocedure,'convay_private.active_roster_finalization(public.convay_entity_records)'::regprocedure,'convay_private.guard_finalized_premeeting_roster()'::regprocedure,'convay_private.resolve_pack_file_reference(uuid,text,text)'::regprocedure,'convay_private.pack_pins(public.convay_entity_records)'::regprocedure,'convay_private.guard_scoped_frozen_pack()'::regprocedure,'convay_private.reminder_recipient_preview(public.convay_entity_records,jsonb,text,numeric)'::regprocedure,'convay_private.reminder_scope_still_eligible(public.convay_entity_records,convay_private.meeting_invitation_outbox,jsonb,jsonb)'::regprocedure] LOOP
  IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'Private helper grant mismatch'; END IF;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['convay_private.premeeting_manage(text,uuid,text,uuid,jsonb)'::regprocedure,'public.convay_premeeting_manage(text,uuid,text,uuid,jsonb)'::regprocedure,'convay_private.confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean)'::regprocedure,'public.convay_confirm_premeeting_roster(uuid,text,uuid,bigint,text,boolean)'::regprocedure,'convay_private.finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text)'::regprocedure,'public.convay_finalize_premeeting_roster(text,uuid,text,uuid,bigint,uuid,text)'::regprocedure,'convay_private.manage_meeting_pack(text,uuid,text,uuid,jsonb)'::regprocedure,'public.convay_manage_meeting_pack(text,uuid,text,uuid,jsonb)'::regprocedure,'convay_private.manage_meeting_reminders(text,uuid,text,uuid,jsonb)'::regprocedure,'public.convay_manage_meeting_reminders(text,uuid,text,uuid,jsonb)'::regprocedure,'convay_private.read_meeting_readiness(uuid,text)'::regprocedure,'public.convay_read_meeting_readiness(uuid,text)'::regprocedure,'convay_private.commit_minutes_review(uuid,text,text,uuid,bigint,text,text)'::regprocedure,'public.convay_commit_minutes_review(uuid,text,text,uuid,bigint,text,text)'::regprocedure] LOOP
  IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('service_role',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE') THEN RAISE EXCEPTION 'Authenticated RPC grant mismatch'; END IF;
 END LOOP;
 f:='public.convay_premeeting_delivery_worker(text,text,jsonb)'::regprocedure;
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'Worker grant mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.meeting_invitation_adapters) THEN RAISE EXCEPTION 'Provider activation is outside this SQL release'; END IF;
END $verify$;
NOTIFY pgrst,'reload schema';
COMMIT;
