-- LM-04: durable single-use provider start reservation. Staged private SQL,
-- NOT an applied migration or API. Consent, entitlement, retention, capture
-- permission, private object verification and provider activation remain
-- prerequisites for a separately reviewed trusted command gateway.
begin;
create table convay_private.live_recording_reservations (
  reservation_id uuid primary key,
  tenant_id uuid,
  meeting_id text not null check (meeting_id ~ '^[A-Za-z0-9_-]{1,180}$'),
  session_id text not null check (session_id ~ '^[A-Za-z0-9_-]{1,180}$'),
  room_name text not null check (room_name ~ '^cv-room-[0-9a-f]{40}$'),
  actor_id uuid not null,
  provider_id text unique check (provider_id ~ '^EG_[A-Za-z0-9_-]{1,180}$'),
  state text not null default 'issued' check (state in ('issued','starting','recording','processing','ready','failed')),
  issued_at timestamptz not null default clock_timestamp(),
  observed_at timestamptz,
  check ((state='issued')=(provider_id is null)),
  check ((state='issued')=(observed_at is null))
);
alter table convay_private.live_recording_reservations enable row level security;
revoke all on table convay_private.live_recording_reservations from public, anon, authenticated, service_role;
-- A timeout after claim leaves an unresolved issued reservation. It is not
-- safe to release it or retry the provider blindly. Only exact terminal
-- evidence can make the room available for a different reservation.
create unique index live_recording_one_open_room on convay_private.live_recording_reservations(room_name)
  where state not in ('ready','failed');

create function convay_private.claim_live_recording_start(
  p_id uuid, p_tenant uuid, p_meeting text, p_session text, p_room text, p_actor uuid
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare scoped record; meeting public.convay_entity_records%rowtype;
  s public.convay_entity_records%rowtype; r convay_private.live_recording_reservations%rowtype;
  room_identity text; expected_room text; fresh boolean;
begin
  -- The eventual privileged caller must already have a verified actor JWT,
  -- capture-specific consent/permissions and entitlement; no browser grants.
  if p_id is null or p_actor is null or auth.uid() is distinct from p_actor
     or p_session is null or p_room is null or not coalesce(convay_private.has_permission('mtg_join'),false)
     or not exists(select 1 from public.user_profiles where user_id=p_actor and account_status='active') then
    raise exception 'Recording actor or scope unavailable' using errcode='42501';
  end if;
  select * into strict scoped from convay_private.resolve_live_attendance_scope(p_tenant,p_meeting,p_session);
  select * into strict meeting from public.convay_entity_records where entity_key='bms.meetings'
    and record_id=scoped.meeting_record_id and tenant_id is not distinct from p_tenant;
  select * into strict s from public.convay_entity_records where entity_key='bms.liveSessions'
    and record_id=scoped.active_session_id and tenant_id is not distinct from p_tenant;
  if s.payload->>'session_status' is distinct from 'active' or scoped.canonical_meeting_id is distinct from p_meeting
    or not exists(select 1 from public.convay_entity_records l where l.entity_key='bms.meetingParticipantLinks'
      and l.tenant_id is not distinct from p_tenant and l.payload->>'meeting_id'=p_meeting and l.payload->>'user_id'=p_actor::text) then
    raise exception 'Recording session or participant not authorized' using errcode='42501';
  end if;
  -- Same room identity as tenantScope.ts; no browser-provided room alias.
  room_identity:=coalesce(meeting.payload->>'id',meeting.payload->>'meeting_id',p_meeting);
  if scoped.reopened then room_identity:=room_identity||':'||scoped.active_session_id; end if;
  if p_tenant is not null then room_identity:='tenant:'||p_tenant::text||':'||room_identity; end if;
  expected_room:='cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:'||room_identity,'UTF8')),'hex'),1,40);
  if p_room is distinct from expected_room then raise exception 'Recording room does not match current session' using errcode='42501'; end if;
  -- The primary key and partial unique index arbitrate retry/concurrent starts.
  insert into convay_private.live_recording_reservations(reservation_id,tenant_id,meeting_id,session_id,room_name,actor_id)
    values(p_id,p_tenant,p_meeting,p_session,p_room,p_actor) on conflict(reservation_id) do nothing;
  fresh:=found;
  select * into strict r from convay_private.live_recording_reservations where reservation_id=p_id for update;
  if r.tenant_id is distinct from p_tenant or r.meeting_id is distinct from p_meeting
    or r.session_id is distinct from p_session or r.room_name is distinct from p_room or r.actor_id is distinct from p_actor then
    raise exception 'Recording reservation replay identity changed' using errcode='42501';
  end if;
  return jsonb_build_object('reservationId',r.reservation_id,'tenantId',r.tenant_id,'roomName',r.room_name,
    'providerId',r.provider_id,'state',r.state,'dispatchAllowed',fresh);
end $$;
revoke all on function convay_private.claim_live_recording_start(uuid,uuid,text,text,text,uuid) from public, anon, authenticated, service_role;

-- Bind an exact start ACK once. An ACK cannot prove Recording or Ready.
create function convay_private.bind_live_recording_provider(p_id uuid,p_room text,p_provider text)
returns text language plpgsql security invoker set search_path='' as $$
declare r convay_private.live_recording_reservations%rowtype;
begin
  select * into strict r from convay_private.live_recording_reservations where reservation_id=p_id for update;
  if p_room is distinct from r.room_name or p_provider is null or p_provider !~ '^EG_[A-Za-z0-9_-]{1,180}$'
    or (r.provider_id is not null and r.provider_id is distinct from p_provider) then
    raise exception 'Recording provider receipt does not match reservation' using errcode='42501';
  end if;
  if r.provider_id is null then
    update convay_private.live_recording_reservations set provider_id=p_provider,state='starting',observed_at=clock_timestamp()
      where reservation_id=p_id returning * into r;
  end if;
  return r.state;
end $$;
revoke all on function convay_private.bind_live_recording_provider(uuid,text,text) from public, anon, authenticated, service_role;

-- Receipt projection from separately verified exact provider readback. Ready
-- requires private, non-empty, exact MP4 object evidence. No raw media data.
-- Out-of-order readbacks cannot regress or reopen terminal jobs.
create function convay_private.observe_live_recording_provider(
  p_id uuid,p_room text,p_provider text,p_status integer,p_backup boolean,
  p_object_key text,p_content_type text,p_size bigint,p_private boolean
) returns text language plpgsql security invoker set search_path='' as $$
declare r convay_private.live_recording_reservations%rowtype; next_state text; expected_key text;
begin
  select * into strict r from convay_private.live_recording_reservations where reservation_id=p_id for update;
  if r.provider_id is null or p_room is distinct from r.room_name or p_provider is distinct from r.provider_id then
    raise exception 'Recording observation does not match reservation' using errcode='42501';
  end if;
  if r.state in ('ready','failed') then return r.state; end if;
  expected_key:=case when r.tenant_id is null then 'legacy' else 'tenant/'||r.tenant_id::text end||'/'||r.room_name||'/'||r.reservation_id::text||'.mp4';
  next_state:=case p_status when 0 then 'starting' when 1 then 'recording' when 2 then 'processing'
    when 3 then case when p_backup is true then 'failed'
      when p_backup is false and p_private is true and p_object_key=expected_key and p_content_type='video/mp4' and p_size>0 then 'ready' else 'processing' end
    when 4 then 'failed' when 5 then 'failed' when 6 then 'failed' else null end;
  -- A missing/unknown provider status must not assert a new state or allow a
  -- subsequent start. The caller must surface unavailable readback, not cache.
  if next_state is null then return 'unknown'; end if;
  if (r.state='processing' and next_state in ('starting','recording')) or (r.state='recording' and next_state='starting') then
    return 'unknown';
  end if;
  update convay_private.live_recording_reservations set state=next_state,observed_at=clock_timestamp() where reservation_id=p_id;
  return next_state;
end $$;
revoke all on function convay_private.observe_live_recording_provider(uuid,text,text,integer,boolean,text,text,bigint,boolean) from public, anon, authenticated, service_role;
commit;
