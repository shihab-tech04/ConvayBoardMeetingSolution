-- Convay Batch A/B candidate: canonical pre-meeting, invitations and RSVP.
-- Manual installation only, after SQL-01/02/03/04. No activation, provider setup,
-- hosted migration history changes, or automatic delivery. Existing signatures
-- and legacy write paths are retained. All tenant-owned operations fail closed.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-premeeting-batch'));

CREATE OR REPLACE FUNCTION convay_private.premeeting_actor(p_tenant uuid,p_permission text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();
BEGIN
 IF a IS NULL OR NOT coalesce(convay_private.has_permission(p_permission),false) THEN
   RAISE EXCEPTION 'Meeting permission required' USING ERRCODE='42501'; END IF;
 IF p_tenant IS NULL THEN
   IF NOT coalesce(convay_private.legacy_unscoped_authorized(),false) THEN
     RAISE EXCEPTION 'Meeting scope denied' USING ERRCODE='42501'; END IF;
   PERFORM 1 FROM public.user_profiles WHERE user_id=a AND account_status='active' FOR SHARE NOWAIT;
 ELSE
   PERFORM 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants t ON t.id=m.tenant_id
   JOIN public.user_profiles p ON p.user_id=m.user_id
   WHERE m.tenant_id=p_tenant AND m.user_id=a AND m.membership_state='active'
     AND m.revoked_at IS NULL AND m.revision>0 AND t.lifecycle_state='active' AND p.account_status='active'
   FOR SHARE OF m,t,p NOWAIT;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active meeting scope required' USING ERRCODE='42501'; END IF;
 RETURN a;
END $$;

CREATE OR REPLACE FUNCTION convay_private.premeeting_member(p_tenant uuid,p_user uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF p_tenant IS NULL THEN
   PERFORM 1 FROM public.user_profiles p WHERE p.user_id=p_user AND p.account_status='active'
     AND (p.account_role='super_admin' OR NOT EXISTS(SELECT 1 FROM convay_private.tenant_memberships m
       JOIN convay_private.tenants t ON t.id=m.tenant_id WHERE m.user_id=p_user AND m.membership_state='active'
       AND m.revoked_at IS NULL AND t.lifecycle_state<>'offboarded')) FOR SHARE NOWAIT;
 ELSE
   PERFORM 1 FROM convay_private.tenant_memberships m JOIN public.user_profiles p ON p.user_id=m.user_id
     WHERE m.tenant_id=p_tenant AND m.user_id=p_user AND m.membership_state='active'
       AND m.revoked_at IS NULL AND m.revision>0 AND p.account_status='active'
     FOR SHARE OF m,p NOWAIT;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Participant unavailable' USING ERRCODE='42501'; END IF;
END $$;

CREATE OR REPLACE FUNCTION convay_private.premeeting_root(p_tenant uuid,p_record text,p_permission text)
RETURNS public.convay_entity_records LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE;
BEGIN
 PERFORM convay_private.premeeting_actor(p_tenant,p_permission);
 IF p_record IS NULL OR length(p_record) NOT BETWEEN 1 AND 180 THEN
   RAISE EXCEPTION 'Invalid meeting identity' USING ERRCODE='22023'; END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=p_record
   AND tenant_id IS NOT DISTINCT FROM p_tenant FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Meeting unavailable' USING ERRCODE='42501'; END IF;
 IF m.payload->>'meeting_id' IS NULL OR m.payload->>'meeting_id'='' THEN
   RAISE EXCEPTION 'Missing canonical meeting ID' USING ERRCODE='23514'; END IF;
 -- A business meeting identity is only meaningful within its tenant boundary.
 IF (SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
     AND x.tenant_id IS NOT DISTINCT FROM p_tenant AND x.payload->>'meeting_id'=m.payload->>'meeting_id')<>1
 THEN RAISE EXCEPTION 'Ambiguous canonical meeting identity' USING ERRCODE='23514'; END IF;
 RETURN m;
END $$;

CREATE OR REPLACE FUNCTION convay_private.premeeting_manager(m public.convay_entity_records)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 PERFORM convay_private.premeeting_actor(m.tenant_id,'mtg_participants');
 IF auth.uid()::text IS DISTINCT FROM m.payload->>'organizer_user_id'
    AND auth.uid()::text IS DISTINCT FROM m.payload->>'secretary_user_id'
    AND NOT EXISTS(SELECT 1 FROM convay_private.tenant_memberships x
      WHERE x.tenant_id=m.tenant_id AND x.user_id=auth.uid() AND x.membership_role='tenant_admin'
        AND x.membership_state='active' AND x.revoked_at IS NULL)
    AND NOT (m.tenant_id IS NULL AND EXISTS(SELECT 1 FROM public.user_profiles p
      WHERE p.user_id=auth.uid() AND p.account_role='super_admin' AND p.account_status='active'))
 THEN RAISE EXCEPTION 'Meeting roster manager required' USING ERRCODE='42501'; END IF;
END $$;

-- Lock the root before calling this helper. All three representations must
-- describe exactly the same roster. Never infer an identity from display names.
CREATE OR REPLACE FUNCTION convay_private.premeeting_roster(m public.convay_entity_records)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE l public.convay_entity_records%ROWTYPE; p public.convay_entity_records%ROWTYPE;
 r public.convay_entity_records%ROWTYPE; uid uuid; n int; mid text:=m.payload->>'meeting_id';
 result jsonb:='[]'; staged jsonb:='[]'; src jsonb; ctx jsonb; key text; role_id text;
BEGIN
 IF coalesce(mid,'')='' OR (SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
      AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid)<>1
 THEN RAISE EXCEPTION 'Ambiguous canonical meeting identity' USING ERRCODE='23514'; END IF;
 FOR l IN SELECT * FROM public.convay_entity_records x WHERE x.entity_key='bms.meetingParticipantLinks'
   AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid
   ORDER BY x.record_id FOR SHARE NOWAIT LOOP
   IF coalesce(l.payload->>'user_id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR pg_catalog.jsonb_typeof(l.payload->'quorum_eligible') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(l.payload->'voting_eligible') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(l.payload->'is_required') IS DISTINCT FROM 'boolean'
     OR coalesce(l.payload->>'attendance_requirement','') NOT IN ('Mandatory','Optional','By Invitation')
     OR (l.payload->>'attendance_requirement'='Mandatory') IS DISTINCT FROM (l.payload->'is_required'='true'::jsonb)
   THEN RAISE EXCEPTION 'Invalid canonical participant link' USING ERRCODE='23514'; END IF;
   uid:=(l.payload->>'user_id')::uuid;
   IF EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(result) a WHERE a.value->>'user_id'=uid::text) THEN
     RAISE EXCEPTION 'Duplicate canonical participant' USING ERRCODE='23514'; END IF;
   PERFORM convay_private.premeeting_member(m.tenant_id,uid);
   SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.participants'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid AND x.payload->>'user_id'=uid::text;
   IF n<>1 THEN RAISE EXCEPTION 'Participant adapter missing or ambiguous' USING ERRCODE='23514'; END IF;
   SELECT * INTO p FROM public.convay_entity_records x WHERE x.entity_key='bms.participants'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid AND x.payload->>'user_id'=uid::text
     FOR SHARE NOWAIT;
   IF p.payload->>'participant_id' IS DISTINCT FROM p.record_id
     OR p.payload->>'role' IS DISTINCT FROM l.payload->>'participant_type'
     OR p.payload->>'attendance_requirement' IS DISTINCT FROM l.payload->>'attendance_requirement'
     OR p.payload->>'quorum_eligible' IS DISTINCT FROM (CASE WHEN l.payload->'quorum_eligible'='true'::jsonb THEN 'Yes' ELSE 'No' END)
     OR p.payload->>'voting_eligible' IS DISTINCT FROM (CASE WHEN l.payload->'voting_eligible'='true'::jsonb THEN 'Yes' ELSE 'No' END)
   THEN RAISE EXCEPTION 'Participant adapter differs from canonical link' USING ERRCODE='23514'; END IF;
   SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.rsvp'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid
     AND x.payload->>'participant_id'=p.record_id;
   IF n<>1 THEN RAISE EXCEPTION 'RSVP adapter missing or ambiguous' USING ERRCODE='23514'; END IF;
   SELECT * INTO r FROM public.convay_entity_records x WHERE x.entity_key='bms.rsvp'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid
     AND x.payload->>'participant_id'=p.record_id FOR SHARE NOWAIT;
   IF r.payload->>'rsvp_id' IS DISTINCT FROM r.record_id
     OR coalesce(r.payload->>'response','') NOT IN ('Pending','Accepted','Declined','Tentative')
     OR r.payload->>'response' IS DISTINCT FROM p.payload->>'rsvp_status'
   THEN RAISE EXCEPTION 'RSVP differs from participant adapter' USING ERRCODE='23514'; END IF;
   BEGIN src:=(l.payload->>'selection_sources_json')::jsonb;
   EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Invalid participant source JSON' USING ERRCODE='23514'; END;
   IF pg_catalog.jsonb_typeof(src) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(src)=0
      OR NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(src) a
        WHERE a.value->>'type'=l.payload->>'selection_source_type' AND a.value->>'source_id'=l.payload->>'selection_source_id')
   THEN RAISE EXCEPTION 'Canonical primary participant source mismatch' USING ERRCODE='23514'; END IF;
   staged:=staged||pg_catalog.jsonb_build_array(l.payload||pg_catalog.jsonb_build_object('selection_sources',src));
   result:=result||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
     'user_id',uid,'link_id',l.record_id,'link_revision',l.revision,
     'participant_id',p.record_id,'participant_revision',p.revision,
     'rsvp_id',r.record_id,'rsvp_revision',r.revision,'response',r.payload->>'response',
     'participant_type',l.payload->>'participant_type','is_required',l.payload->'is_required',
     'quorum_eligible',l.payload->'quorum_eligible','voting_eligible',l.payload->'voting_eligible'));
 END LOOP;
 n:=pg_catalog.jsonb_array_length(result);
 IF n NOT BETWEEN 1 AND 200 OR n<>(SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.participants'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid)
   OR n<>(SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.rsvp'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid) THEN
   RAISE EXCEPTION 'Canonical roster is incomplete or has orphan adapters' USING ERRCODE='23514'; END IF;
 IF m.tenant_id IS NOT NULL THEN
   ctx:=m.payload;
   FOREACH key IN ARRAY ARRAY['chairperson','secretary','organizer'] LOOP
     role_id:=m.payload->>(key||'_user_id');
     IF role_id IS NULL OR role_id='' THEN RAISE EXCEPTION 'Canonical leadership identity required' USING ERRCODE='23514'; END IF;
     ctx:=ctx||pg_catalog.jsonb_build_object(key,role_id);
   END LOOP;
   PERFORM convay_private.validate_staged_participant_roster(to_jsonb(staged::text),m.tenant_id,true);
   PERFORM convay_private.validate_staged_roster_context(to_jsonb(staged::text),m.tenant_id,ctx,true);
 END IF;
 RETURN result;
END $$;

-- New checked read contract. Legacy canonical rows remain readable only through
-- existing permissions; this does not rewrite legacy data or activate tenants.
CREATE OR REPLACE FUNCTION convay_private.read_premeeting_roster(p_tenant_id uuid,p_record_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE; roster jsonb;
BEGIN
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 PERFORM convay_private.premeeting_manager(m);
 roster:=convay_private.premeeting_roster(m);
 RETURN pg_catalog.jsonb_build_object('record_id',m.record_id,'meeting_id',m.payload->>'meeting_id',
 'revision',m.revision,'status',m.payload->>'approval_status','participants',roster);
END $$;
CREATE OR REPLACE FUNCTION public.convay_read_premeeting_roster(p_tenant_id uuid,p_record_id text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.read_premeeting_roster(p_tenant_id,p_record_id)
$$;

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

CREATE OR REPLACE FUNCTION convay_private.invitation_audit()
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

CREATE OR REPLACE FUNCTION convay_private.premeeting_manage(p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_payload jsonb)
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
CREATE OR REPLACE FUNCTION public.convay_premeeting_manage(p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.premeeting_manage(p_action,p_tenant_id,p_record_id,p_request_id,p_payload)
$$;

-- Worker boundary: service-only, configured adapter, durable lease, explicit
-- provider evidence. No approved provider is installed or enabled here.
CREATE OR REPLACE FUNCTION public.convay_premeeting_delivery_worker(p_action text,p_provider text,p_payload jsonb)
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
CREATE OR REPLACE FUNCTION convay_private.guard_scoped_premeeting_schedule()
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
CREATE OR REPLACE FUNCTION convay_private.check_scoped_scheduled_roster()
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
CREATE OR REPLACE FUNCTION convay_private.guard_scoped_rsvp_response()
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

CREATE OR REPLACE FUNCTION convay_private.premeeting_quorum_forecast(m public.convay_entity_records,roster jsonb)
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

CREATE OR REPLACE FUNCTION convay_private.confirm_premeeting_roster(p_tenant_id uuid,p_record_id text,p_request_id uuid,p_expected_revision bigint,p_expected_roster_hash text,p_write boolean)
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
CREATE OR REPLACE FUNCTION public.convay_confirm_premeeting_roster(p_tenant_id uuid,p_record_id text,p_request_id uuid,p_expected_revision bigint,p_expected_roster_hash text,p_write boolean)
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

CREATE OR REPLACE FUNCTION convay_private.active_roster_finalization(m public.convay_entity_records)
RETURNS convay_private.meeting_roster_finalization_events LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $lock$
 SELECT x FROM convay_private.meeting_roster_finalization_events x
 WHERE x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision
 ORDER BY id DESC LIMIT 1
$lock$;
CREATE OR REPLACE FUNCTION convay_private.finalize_premeeting_roster(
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
CREATE OR REPLACE FUNCTION public.convay_finalize_premeeting_roster(
 p_action text,p_tenant_id uuid,p_record_id text,p_request_id uuid,p_expected_revision bigint,p_confirmation_id uuid,p_reason text
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.finalize_premeeting_roster(p_action,p_tenant_id,p_record_id,p_request_id,p_expected_revision,p_confirmation_id,p_reason)
$api$;

CREATE OR REPLACE FUNCTION convay_private.guard_finalized_premeeting_roster()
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

COMMIT;
