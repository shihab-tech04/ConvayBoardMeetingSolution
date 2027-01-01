-- LM-05 SQL dependency, staged outside production migrations. No jobs,
-- consents, entitlement periods or retention policy are created in production.
begin;
create table convay_private.caption_capture_jobs (
  capture_id uuid primary key, tenant_id uuid, meeting_id text not null,
  session_id text not null, room_name text not null check(room_name ~ '^cv-room-[0-9a-f]{40}$'),
  language text not null check(language in ('en','bn')), job_id text not null unique,
  leader_id uuid not null, enabled boolean not null default false,
  consent_policy_revision text not null check(length(btrim(consent_policy_revision))>0),
  provider_entitlement_until timestamptz not null, expires_at timestamptz not null,
  retention_until timestamptz not null, check(expires_at<=provider_entitlement_until),
  check(expires_at<=retention_until)
);
create unique index caption_one_enabled_room on convay_private.caption_capture_jobs(room_name) where enabled;
create table convay_private.caption_capture_consents (
  capture_id uuid not null references convay_private.caption_capture_jobs(capture_id),
  participant_id uuid not null, policy_revision text not null,
  consented_at timestamptz not null, consent_until timestamptz not null, revoked_at timestamptz,
  can_receive boolean not null default false, primary key(capture_id,participant_id),
  check(consented_at<consent_until)
);
create table convay_private.caption_final_segments (
  capture_id uuid not null references convay_private.caption_capture_jobs(capture_id),
  segment_id uuid not null, speaker_identity text not null, track_sid text not null,
  text_content text not null check(octet_length(text_content) between 1 and 8192),
  recorded_at timestamptz not null default clock_timestamp(), retention_until timestamptz not null,
  primary key(capture_id,segment_id)
);
alter table convay_private.caption_capture_jobs enable row level security;
alter table convay_private.caption_capture_consents enable row level security;
alter table convay_private.caption_final_segments enable row level security;
revoke all on convay_private.caption_capture_jobs,convay_private.caption_capture_consents,convay_private.caption_final_segments from public,anon,authenticated,service_role;

-- An invited, authenticated participant may opt in to the exact configured
-- policy for their own capture, not be consented by the host or worker.
-- No caller-supplied actor, tenant, expiry, or recipient identity is trusted.
-- A former invitee may withdraw their own previously recorded consent even
-- after access disappears. This is deliberately independent of job enablement.
create function public.convay_set_caption_consent(p_capture_id uuid,p_policy_revision text,p_consent boolean,p_can_receive boolean)
returns jsonb language plpgsql security definer set search_path='' as $consent$
declare j convay_private.caption_capture_jobs%rowtype; actor uuid:=auth.uid();
  scope record; previous_consent convay_private.caption_capture_consents%rowtype; at_time timestamptz;
  until_time timestamptz;
begin
  if actor is null or p_capture_id is null or p_consent is null or p_can_receive is null
    or (not p_consent and p_can_receive) then raise exception 'Invalid consent decision' using errcode='22023';end if;
  -- Shared job-first lock order serializes consent changes with worker leases.
  select * into j from convay_private.caption_capture_jobs where capture_id=p_capture_id for update;
  if not found then raise exception 'Caption consent unavailable' using errcode='42501';end if;
  select * into previous_consent from convay_private.caption_capture_consents where capture_id=j.capture_id and participant_id=actor for update;
  if not p_consent and found then
    update convay_private.caption_capture_consents set revoked_at=coalesce(revoked_at,clock_timestamp()),can_receive=false
      where capture_id=j.capture_id and participant_id=actor;
    return jsonb_build_object('captureId',j.capture_id,'consented',false,'canReceive',false);
  end if;
  at_time:=clock_timestamp();until_time:=least(j.expires_at,j.provider_entitlement_until,j.retention_until);
  if at_time>=until_time or p_policy_revision is distinct from j.consent_policy_revision
    or not exists(select 1 from public.user_profiles p where p.user_id=actor and p.account_status='active')
    or not coalesce(convay_private.has_permission('mtg_join'),false)
    or (j.tenant_id is null and not coalesce(convay_private.legacy_unscoped_authorized(),false))
    or (j.tenant_id is not null and not coalesce(convay_private.tenant_member_active(j.tenant_id),false))
    then raise exception 'Caption consent unavailable' using errcode='42501';end if;
  select * into strict scope from convay_private.resolve_live_attendance_scope(j.tenant_id,j.meeting_id,j.session_id);
  if scope.canonical_meeting_id is distinct from j.meeting_id or scope.active_session_id is distinct from j.session_id
    or not exists(select 1 from public.convay_entity_records l where l.entity_key='bms.meetingParticipantLinks'
      and l.tenant_id is not distinct from j.tenant_id and l.payload->>'meeting_id'=j.meeting_id and l.payload->>'user_id'=actor::text)
    then raise exception 'Caption consent unavailable' using errcode='42501';end if;
  at_time:=clock_timestamp();
  if at_time>=until_time then raise exception 'Caption consent expired' using errcode='42501';end if;
  if p_consent then
    insert into convay_private.caption_capture_consents(capture_id,participant_id,policy_revision,consented_at,consent_until,revoked_at,can_receive)
    values(j.capture_id,actor,j.consent_policy_revision,at_time,until_time,null,p_can_receive)
    on conflict(capture_id,participant_id) do update set policy_revision=excluded.policy_revision,consented_at=excluded.consented_at,
      consent_until=excluded.consent_until,revoked_at=null,can_receive=excluded.can_receive;
  end if;
  return jsonb_build_object('captureId',j.capture_id,'consented',p_consent,'canReceive',p_consent and p_can_receive);
end $consent$;
revoke all on function public.convay_set_caption_consent(uuid,text,boolean,boolean) from public,anon,authenticated,service_role;
grant execute on function public.convay_set_caption_consent(uuid,text,boolean,boolean) to authenticated;

-- Only the server-owned worker ingress with real provider proof can use this
-- RPC. Service role remains a trusted principal; do not grant it direct tables.
-- Jobs/consent facts must originate in the separately authorized signed
-- activation/consent workflow, not the worker or a request-supplied actor.
create function public.convay_caption_control(p_command jsonb,p_provider_identities text[],p_provider_track_confirmed boolean)
returns jsonb language plpgsql security definer set search_path='' as $capture$
declare j convay_private.caption_capture_jobs%rowtype; c convay_private.caption_capture_consents%rowtype;
  existing convay_private.caption_final_segments%rowtype; m public.convay_entity_records%rowtype; s public.convay_entity_records%rowtype;
  scope record; caller_claim text:=current_setting('request.jwt.claim.sub',true);
  action text:=p_command->>'action'; captured uuid; segment uuid; member text; room_identity text; expected_room text;
  until_at timestamptz; recipients text[]:=array[]::text[]; lease_seconds float8; result jsonb; speaker_id text:=p_command->>'speakerIdentity';
  track_id text:=p_command->>'trackSid'; content text;
begin
  if jsonb_typeof(p_command) is distinct from 'object' or action is null or action not in ('authorize','append-final')
    or not coalesce(p_command->>'captureId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false)
    or coalesce(cardinality(p_provider_identities),0) not between 1 and 4
    or (select count(distinct v) from unnest(p_provider_identities) v)<>cardinality(p_provider_identities)
    or exists(select 1 from unnest(p_provider_identities) v where v is null or v !~ '^cv-user-[0-9a-f]{40}$')
    or exists(select 1 from jsonb_object_keys(p_command) x where x not in
      ('action','captureId','roomName','sessionId','language','jobId','speakerIdentity','trackSid','segmentId','text'))
  then raise exception 'Invalid caption command' using errcode='22023';end if;
  captured:=(p_command->>'captureId')::uuid;
  select * into strict j from convay_private.caption_capture_jobs where capture_id=captured for update;
  if not j.enabled or j.room_name is distinct from p_command->>'roomName'
    or j.session_id is distinct from p_command->>'sessionId' or j.language is distinct from p_command->>'language'
    or j.job_id is distinct from p_command->>'jobId'
    or least(j.expires_at,j.provider_entitlement_until,j.retention_until)<=clock_timestamp()
    or not exists(select 1 from public.user_profiles p where p.user_id=j.leader_id and p.account_status='active')
    then raise exception 'Caption job unavailable' using errcode='42501';end if;
  perform pg_catalog.set_config('request.jwt.claim.sub',j.leader_id::text,true);
  select * into strict scope from convay_private.resolve_live_attendance_scope(j.tenant_id,j.meeting_id,j.session_id);
  select * into strict m from public.convay_entity_records where entity_key='bms.meetings'
    and tenant_id is not distinct from j.tenant_id and record_id=scope.meeting_record_id;
  select * into strict s from public.convay_entity_records where entity_key='bms.liveSessions'
    and tenant_id is not distinct from j.tenant_id and record_id=scope.active_session_id;
  if s.payload->>'session_status' is distinct from 'active' or scope.canonical_meeting_id is distinct from j.meeting_id
    or not coalesce(convay_private.has_permission('mtg_start'),false)
    or not coalesce(convay_private.is_meeting_leader(j.leader_id,m.payload,m.created_by),false)
    then raise exception 'Caption meeting or leader unavailable' using errcode='42501';end if;
  room_identity:=coalesce(m.payload->>'id',m.payload->>'meeting_id',j.meeting_id);
  if scope.reopened then room_identity:=room_identity||':'||scope.active_session_id;end if;
  if j.tenant_id is not null then room_identity:='tenant:'||j.tenant_id::text||':'||room_identity;end if;
  expected_room:='cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:'||room_identity,'UTF8')),'hex'),1,40);
  if j.room_name is distinct from expected_room then raise exception 'Caption room mismatch' using errcode='42501';end if;
  until_at:=least(j.expires_at,j.provider_entitlement_until,j.retention_until);
  -- All provider-confirmed humans must have current affirmative consent for
  -- the exact policy, still be invited, active and entitled to join.
  foreach member in array p_provider_identities loop
    select * into strict c from convay_private.caption_capture_consents cc where cc.capture_id=j.capture_id
      and 'cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||cc.participant_id::text,'UTF8')),'hex'),1,40)=member for share;
    perform pg_catalog.set_config('request.jwt.claim.sub',c.participant_id::text,true);
    if c.policy_revision is distinct from j.consent_policy_revision or c.revoked_at is not null
      or c.consented_at>clock_timestamp() or c.consent_until<=clock_timestamp()
      or not exists(select 1 from public.user_profiles p where p.user_id=c.participant_id and p.account_status='active')
      or not coalesce(convay_private.has_permission('mtg_join'),false)
      or (j.tenant_id is null and not coalesce(convay_private.legacy_unscoped_authorized(),false))
      or (j.tenant_id is not null and not coalesce(convay_private.tenant_member_active(j.tenant_id),false))
      or not exists(select 1 from public.convay_entity_records l where l.entity_key='bms.meetingParticipantLinks'
         and l.tenant_id is not distinct from j.tenant_id and l.payload->>'meeting_id'=j.meeting_id and l.payload->>'user_id'=c.participant_id::text)
      then raise exception 'Caption participant consent or access unavailable' using errcode='42501';end if;
    until_at:=least(until_at,c.consent_until);
    if c.can_receive then recipients:=array_append(recipients,member);end if;
  end loop;
  if speaker_id is not null or track_id is not null or action='append-final' then
    if speaker_id is null or not speaker_id=any(p_provider_identities)
      or track_id is null or track_id !~ '^TR_[A-Za-z0-9_-]{1,180}$'
      or p_provider_track_confirmed is distinct from true
      then raise exception 'Caption track unavailable' using errcode='42501';end if;
  end if;
  lease_seconds:=least(5.0,extract(epoch from (until_at-clock_timestamp())));
  if lease_seconds<=0 then raise exception 'Caption lease expired' using errcode='42501';end if;
  result:=jsonb_build_object('allowed',true,'captureId',j.capture_id,'roomName',j.room_name,'sessionId',j.session_id,
    'jobId',j.job_id,'language',j.language,'leaseSeconds',lease_seconds);
  if speaker_id is not null then result:=result||jsonb_build_object('speakerIdentity',speaker_id,'trackSid',track_id);end if;
  if action='append-final' then
    if not coalesce(p_command->>'segmentId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false)
      or jsonb_typeof(p_command->'text') is distinct from 'string' then raise exception 'Invalid caption final segment' using errcode='22023';end if;
    segment:=(p_command->>'segmentId')::uuid;content:=btrim(p_command->>'text');
    if content='' or octet_length(content)>8192 then raise exception 'Invalid caption final text' using errcode='22023';end if;
    insert into convay_private.caption_final_segments(capture_id,segment_id,speaker_identity,track_sid,text_content,retention_until)
      values(j.capture_id,segment,speaker_id,track_id,content,j.retention_until) on conflict(capture_id,segment_id) do nothing;
    select * into strict existing from convay_private.caption_final_segments where capture_id=j.capture_id and segment_id=segment;
    if existing.speaker_identity is distinct from speaker_id or existing.track_sid is distinct from track_id or existing.text_content is distinct from content
      then raise exception 'Caption segment replay mismatch' using errcode='42501';end if;
    result:=result||jsonb_build_object('persisted',true,'segmentId',segment,'recipientIdentities',to_jsonb(recipients));
  end if;
  perform pg_catalog.set_config('request.jwt.claim.sub',coalesce(caller_claim,''),true);
  return result;
end $capture$;
revoke all on function public.convay_caption_control(jsonb,text[],boolean) from public,anon,authenticated,service_role;
grant execute on function public.convay_caption_control(jsonb,text[],boolean) to service_role;
commit;
