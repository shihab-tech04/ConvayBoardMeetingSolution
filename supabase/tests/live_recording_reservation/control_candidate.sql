-- Staged, not a production migration. Real job registration, entitlement,
-- policy presentation, admission/consent enforcement and watchdog are release
-- prerequisites. This is a private authorized command/receipt boundary only.
begin;
-- Owner-provisioned, immutable real policy facts. No default entitlement, price,
-- retention or consent notice. A revision can be revoked, not rewritten/reused.
create table convay_private.recording_capture_policies (
  policy_id uuid primary key default gen_random_uuid(),
  tenant_id uuid,
  policy_revision text not null check(length(btrim(policy_revision)) between 1 and 180),
  consent_notice text not null check(length(btrim(consent_notice)) between 1 and 12000),
  entitlement_reference text not null check(length(btrim(entitlement_reference)) between 1 and 500),
  valid_from timestamptz not null, entitlement_until timestamptz not null,
  max_capture_seconds integer not null check(max_capture_seconds>0),
  retention_seconds integer not null check(retention_seconds>=max_capture_seconds),
  max_open_jobs integer not null check(max_open_jobs>0),
  revoked_at timestamptz,
  check(valid_from<entitlement_until),
  unique nulls not distinct(tenant_id,policy_revision)
);
create unique index recording_capture_one_policy on convay_private.recording_capture_policies(tenant_id) nulls not distinct where revoked_at is null;
alter table convay_private.recording_capture_policies enable row level security;
revoke all on convay_private.recording_capture_policies from public,anon,authenticated,service_role;
create function convay_private.recording_policy_immutable() returns trigger language plpgsql set search_path='' as $immutable$
begin
  if tg_op='DELETE' or old.revoked_at is not null or new.revoked_at is null
    or (to_jsonb(old)-'revoked_at') is distinct from (to_jsonb(new)-'revoked_at')
    then raise exception 'Recording policy facts are immutable' using errcode='42501';end if;
  return new;
end $immutable$;
revoke all on function convay_private.recording_policy_immutable() from public,anon,authenticated,service_role;
create trigger recording_policy_immutable before update or delete on convay_private.recording_capture_policies
for each row execute function convay_private.recording_policy_immutable();

create table convay_private.recording_capture_jobs (
  reservation_id uuid primary key, policy_id uuid not null references convay_private.recording_capture_policies(policy_id),
  tenant_id uuid, meeting_id text not null,
  session_id text not null, room_name text not null check(room_name ~ '^cv-room-[0-9a-f]{40}$'),
  leader_id uuid not null, enabled boolean not null default false,
  policy_revision text not null check(length(btrim(policy_revision))>0),
  entitlement_until timestamptz not null, expires_at timestamptz not null,
  retention_until timestamptz not null, prepared_at timestamptz not null default clock_timestamp(),
  stop_requested_at timestamptz, dispatch_after timestamptz not null default clock_timestamp(),
  check(expires_at <= entitlement_until and expires_at <= retention_until),
  unique nulls not distinct (tenant_id,meeting_id,session_id)
);
create unique index recording_capture_one_enabled_room on convay_private.recording_capture_jobs(room_name) where enabled;
create table convay_private.recording_capture_consents (
  reservation_id uuid references convay_private.recording_capture_jobs(reservation_id),
  participant_id uuid not null, policy_revision text not null,
  consented_at timestamptz not null, consent_until timestamptz not null, revoked_at timestamptz,
  primary key(reservation_id,participant_id), check(consented_at<consent_until)
);
alter table convay_private.recording_capture_jobs enable row level security;
alter table convay_private.recording_capture_consents enable row level security;
revoke all on convay_private.recording_capture_jobs,convay_private.recording_capture_consents from public,anon,authenticated,service_role;
-- Append immutable decision evidence; a changed affirmative decision does not
-- overwrite the historical withdrawal that preceded it.
create table convay_private.recording_consent_events (
  event_id bigint generated always as identity primary key,
  reservation_id uuid not null references convay_private.recording_capture_jobs(reservation_id),
  participant_id uuid not null, policy_revision text not null,
  consented boolean not null, decision_at timestamptz not null, consent_until timestamptz not null
);
alter table convay_private.recording_consent_events enable row level security;
revoke all on convay_private.recording_consent_events from public,anon,authenticated,service_role;
create function convay_private.record_recording_consent_event() returns trigger language plpgsql security invoker set search_path='' as $event$
begin
  if tg_op='UPDATE' and to_jsonb(old) is not distinct from to_jsonb(new) then return new;end if;
  insert into convay_private.recording_consent_events(reservation_id,participant_id,policy_revision,consented,decision_at,consent_until)
    values(new.reservation_id,new.participant_id,new.policy_revision,new.revoked_at is null,coalesce(new.revoked_at,new.consented_at),new.consent_until);
  return new;
end $event$;
revoke all on function convay_private.record_recording_consent_event() from public,anon,authenticated,service_role;
create trigger recording_consent_event after insert or update on convay_private.recording_capture_consents
for each row execute function convay_private.record_recording_consent_event();


-- Lock the exact policy facts during use. Revocation and expiration deny
-- new consent or capture leases even when a prepared job still exists.
create function convay_private.recording_policy_current(j convay_private.recording_capture_jobs)
returns boolean language plpgsql security invoker set search_path='' as $current$
declare p convay_private.recording_capture_policies%rowtype;
begin
  select * into p from convay_private.recording_capture_policies where policy_id=j.policy_id for share;
  return found and p.tenant_id is not distinct from j.tenant_id and p.policy_revision=j.policy_revision
    and p.revoked_at is null and p.valid_from<=clock_timestamp() and p.entitlement_until>clock_timestamp()
    and j.entitlement_until<=p.entitlement_until
    and j.expires_at<=j.prepared_at+make_interval(secs=>p.max_capture_seconds)
    and j.retention_until<=j.prepared_at+make_interval(secs=>p.retention_seconds);
end $current$;
revoke all on function convay_private.recording_policy_current(convay_private.recording_capture_jobs) from public,anon,authenticated,service_role;

create function public.convay_set_recording_consent(p_id uuid,p_policy text,p_consent boolean)
returns jsonb language plpgsql security definer set search_path='' as $consent$
declare j convay_private.recording_capture_jobs%rowtype; actor uuid:=auth.uid(); scope record; t timestamptz; expiry timestamptz;
begin
  if actor is null or p_id is null or p_consent is null then raise exception 'Invalid recording consent decision' using errcode='22023';end if;
  select * into j from convay_private.recording_capture_jobs where reservation_id=p_id for update;
  if not found then raise exception 'Recording consent unavailable' using errcode='42501';end if;
  -- Withdrawal is a personal operation even after invitation or membership loss.
  if not p_consent then
    update convay_private.recording_capture_consents set revoked_at=coalesce(revoked_at,clock_timestamp())
      where reservation_id=p_id and participant_id=actor;
    if found then return jsonb_build_object('reservationId',p_id,'consented',false);end if;
  end if;
  expiry:=least(j.expires_at,j.entitlement_until,j.retention_until);
  if expiry<=clock_timestamp() or p_policy is distinct from j.policy_revision
    or j.stop_requested_at is not null
    or not coalesce(convay_private.has_permission('mtg_join'),false)
    or not exists(select 1 from public.user_profiles p where p.user_id=actor and p.account_status='active')
    then raise exception 'Recording consent unavailable' using errcode='42501';end if;
  select * into strict scope from convay_private.resolve_live_attendance_scope(j.tenant_id,j.meeting_id,j.session_id);
  if not coalesce(convay_private.recording_policy_current(j),false)
    or scope.canonical_meeting_id is distinct from j.meeting_id or scope.active_session_id is distinct from j.session_id
    or not exists(select 1 from public.convay_entity_records l where l.entity_key='bms.meetingParticipantLinks'
      and l.tenant_id is not distinct from j.tenant_id and l.payload->>'meeting_id'=j.meeting_id and l.payload->>'user_id'=actor::text)
    then raise exception 'Recording consent unavailable' using errcode='42501';end if;
  t:=clock_timestamp();if expiry<=t then raise exception 'Recording consent expired' using errcode='42501';end if;
  if p_consent then
    insert into convay_private.recording_capture_consents values(p_id,actor,j.policy_revision,t,expiry,null)
      on conflict(reservation_id,participant_id) do update set policy_revision=excluded.policy_revision,consented_at=excluded.consented_at,
        consent_until=excluded.consent_until,revoked_at=null;
  end if;
  return jsonb_build_object('reservationId',p_id,'consented',p_consent);
end $consent$;
revoke all on function public.convay_set_recording_consent(uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.convay_set_recording_consent(uuid,text,boolean) to authenticated;

-- Short lived proof for the exact configured leader, current session, provider
-- roster and each participant's own explicit current consent.
create function convay_private.recording_capture_lease(j convay_private.recording_capture_jobs,p_identities text[])
returns float8 language plpgsql security invoker set search_path='' as $lease$
declare prev text:=current_setting('request.jwt.claim.sub',true); scope record;
  m public.convay_entity_records%rowtype; s public.convay_entity_records%rowtype;
  c convay_private.recording_capture_consents%rowtype; actor text; deadline timestamptz;
  room_identity text; outcome float8:=0;
begin
  if not j.enabled or j.stop_requested_at is not null or coalesce(cardinality(p_identities),0) not between 1 and 256
    or exists(select 1 from unnest(p_identities) v where v is null or v !~ '^cv-user-[0-9a-f]{40}$')
    or (select count(distinct v) from unnest(p_identities) v)<>cardinality(p_identities)
    then return 0;end if;
  deadline:=least(j.expires_at,j.entitlement_until,j.retention_until);
  if deadline<=clock_timestamp() then return 0;end if;
  begin
    perform set_config('request.jwt.claim.sub',j.leader_id::text,true);
    select * into strict scope from convay_private.resolve_live_attendance_scope(j.tenant_id,j.meeting_id,j.session_id);
    select * into strict m from public.convay_entity_records where entity_key='bms.meetings'
      and tenant_id is not distinct from j.tenant_id and record_id=scope.meeting_record_id;
    select * into strict s from public.convay_entity_records where entity_key='bms.liveSessions'
      and tenant_id is not distinct from j.tenant_id and record_id=scope.active_session_id;
    if not coalesce(convay_private.recording_policy_current(j),false)
      or s.payload->>'session_status' is distinct from 'active' or scope.canonical_meeting_id is distinct from j.meeting_id
      or not coalesce(convay_private.has_permission('mtg_start'),false)
      or not coalesce(convay_private.is_meeting_leader(j.leader_id,m.payload,m.created_by),false)
      or not exists(select 1 from public.user_profiles p where p.user_id=j.leader_id and p.account_status='active')
      then raise exception 'Recording leader unavailable' using errcode='42501';end if;
    room_identity:=coalesce(m.payload->>'id',m.payload->>'meeting_id',j.meeting_id);
    if scope.reopened then room_identity:=room_identity||':'||scope.active_session_id;end if;
    if j.tenant_id is not null then room_identity:='tenant:'||j.tenant_id::text||':'||room_identity;end if;
    if j.room_name is distinct from 'cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:'||room_identity,'UTF8')),'hex'),1,40)
      then raise exception 'Recording room mismatch' using errcode='42501';end if;
    -- Capture authority requires the leader in the actual room.
    if not ('cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||j.leader_id::text,'UTF8')),'hex'),1,40))=any(p_identities)
      then raise exception 'Recording leader not present' using errcode='42501';end if;
    foreach actor in array p_identities loop
      select * into strict c from convay_private.recording_capture_consents cc where cc.reservation_id=j.reservation_id
        and 'cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||cc.participant_id::text,'UTF8')),'hex'),1,40)=actor for share;
      perform set_config('request.jwt.claim.sub',c.participant_id::text,true);
      if c.policy_revision is distinct from j.policy_revision or c.revoked_at is not null
        or c.consented_at>clock_timestamp() or c.consent_until<=clock_timestamp()
        or not coalesce(convay_private.has_permission('mtg_join'),false)
        or not exists(select 1 from public.user_profiles p where p.user_id=c.participant_id and p.account_status='active')
        or (j.tenant_id is null and not coalesce(convay_private.legacy_unscoped_authorized(),false))
        or (j.tenant_id is not null and not coalesce(convay_private.tenant_member_active(j.tenant_id),false))
        or not exists(select 1 from public.convay_entity_records l where l.entity_key='bms.meetingParticipantLinks'
          and l.tenant_id is not distinct from j.tenant_id and l.payload->>'meeting_id'=j.meeting_id and l.payload->>'user_id'=c.participant_id::text)
        then raise exception 'Recording participant unavailable' using errcode='42501';end if;
      deadline:=least(deadline,c.consent_until);
    end loop;
    outcome:=greatest(0,least(5.0,extract(epoch from (deadline-clock_timestamp()))));
  exception when insufficient_privilege or no_data_found or too_many_rows or check_violation or invalid_parameter_value or serialization_failure then outcome:=0;
  end;
  perform set_config('request.jwt.claim.sub',coalesce(prev,''),true);
  return outcome;
end $lease$;
revoke all on function convay_private.recording_capture_lease(convay_private.recording_capture_jobs,text[]) from public,anon,authenticated,service_role;

create function public.convay_recording_authorize(p_id uuid,p_room text,p_session text,p_action text,p_identities text[])
returns jsonb language plpgsql security definer set search_path='' as $authorize$
declare j convay_private.recording_capture_jobs%rowtype;r convay_private.live_recording_reservations%rowtype;
  lease float8; receipt jsonb; prev text:=current_setting('request.jwt.claim.sub',true);
begin
  if p_action is null or p_action not in ('start','reconcile','stop') then raise exception 'Invalid recording operation' using errcode='22023';end if;
  select * into strict j from convay_private.recording_capture_jobs where reservation_id=p_id for update;
  if p_room is distinct from j.room_name or p_session is distinct from j.session_id then raise exception 'Recording scope mismatch' using errcode='42501';end if;
  lease:=case when p_action='stop' then 0 else convay_private.recording_capture_lease(j,p_identities) end;
  if p_action='start' then
    if lease<=0 then raise exception 'Recording authorization unavailable' using errcode='42501';end if;
    perform set_config('request.jwt.claim.sub',j.leader_id::text,true);
    receipt:=convay_private.claim_live_recording_start(p_id,j.tenant_id,j.meeting_id,j.session_id,j.room_name,j.leader_id);
    perform set_config('request.jwt.claim.sub',coalesce(prev,''),true);
  else
    select * into r from convay_private.live_recording_reservations where reservation_id=p_id for update;
    if not found then
      receipt:=jsonb_build_object('reservationId',p_id,'tenantId',j.tenant_id,'roomName',j.room_name,'providerId',null,'state','not_started','dispatchAllowed',false);
    else
      if r.tenant_id is distinct from j.tenant_id or r.meeting_id is distinct from j.meeting_id or r.session_id is distinct from j.session_id
        or r.room_name is distinct from j.room_name or r.actor_id is distinct from j.leader_id then raise exception 'Recording reservation mismatch' using errcode='42501';end if;
      receipt:=jsonb_build_object('reservationId',p_id,'tenantId',r.tenant_id,'roomName',r.room_name,'providerId',r.provider_id,'state',r.state,'dispatchAllowed',false);
    end if;
  end if;
  return receipt||jsonb_build_object('sessionId',j.session_id,'captureAllowed',lease>0,'leaseSeconds',lease);
end $authorize$;
revoke all on function public.convay_recording_authorize(uuid,text,text,text,text[]) from public,anon,authenticated,service_role;
grant execute on function public.convay_recording_authorize(uuid,text,text,text,text[]) to service_role;

-- Cleanup/readback must remain available to the trusted controller even after
-- consent/role/session expires. Exact persisted reservation proof is mandatory.
create function convay_private.recording_control_exact(p_id uuid,p_room text,p_session text)
returns void language plpgsql security invoker set search_path='' as $exact$
declare j convay_private.recording_capture_jobs%rowtype;r convay_private.live_recording_reservations%rowtype;
begin
  select * into strict j from convay_private.recording_capture_jobs where reservation_id=p_id for update;
  select * into strict r from convay_private.live_recording_reservations where reservation_id=p_id for update;
  if p_room is distinct from j.room_name or p_session is distinct from j.session_id or r.room_name is distinct from j.room_name
    or r.session_id is distinct from j.session_id or r.meeting_id is distinct from j.meeting_id
    or r.tenant_id is distinct from j.tenant_id or r.actor_id is distinct from j.leader_id then raise exception 'Recording reservation mismatch' using errcode='42501';end if;
end $exact$;
revoke all on function convay_private.recording_control_exact(uuid,text,text) from public,anon,authenticated,service_role;

create function public.convay_recording_bind(p_id uuid,p_room text,p_session text,p_provider text)
returns jsonb language plpgsql security definer set search_path='' as $bind$
declare next text;
begin
  perform convay_private.recording_control_exact(p_id,p_room,p_session);
  next:=convay_private.bind_live_recording_provider(p_id,p_room,p_provider);
  return jsonb_build_object('reservationId',p_id,'roomName',p_room,'sessionId',p_session,'providerId',p_provider,'state',next);
end $bind$;
revoke all on function public.convay_recording_bind(uuid,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.convay_recording_bind(uuid,text,text,text) to service_role;

create function public.convay_recording_observe(p_id uuid,p_room text,p_session text,p_provider text,p_status integer,p_backup boolean,
  p_object_key text,p_content_type text,p_size bigint,p_private boolean)
returns jsonb language plpgsql security definer set search_path='' as $observe$
declare next text;
begin
  perform convay_private.recording_control_exact(p_id,p_room,p_session);
  next:=convay_private.observe_live_recording_provider(p_id,p_room,p_provider,p_status,p_backup,p_object_key,p_content_type,p_size,p_private);
  return jsonb_build_object('reservationId',p_id,'roomName',p_room,'sessionId',p_session,'providerId',p_provider,'state',next);
end $observe$;
revoke all on function public.convay_recording_observe(uuid,text,text,text,integer,boolean,text,text,bigint,boolean) from public,anon,authenticated,service_role;
grant execute on function public.convay_recording_observe(uuid,text,text,text,integer,boolean,text,text,bigint,boolean) to service_role;
commit;
