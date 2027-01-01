-- Staged exact current-policy job provisioning. No policy/entitlement rows are
-- automatically created. No capture starts until a leader requests start AND
-- the existing worker independently verifies the entire provider roster.
begin;
create function convay_private.recording_session_actor(p_tenant uuid,p_meeting text,p_session text,p_leader boolean)
returns table(canonical_meeting text,room_name text,can_manage boolean)
language plpgsql security invoker set search_path='' as $actor$
declare actor uuid:=auth.uid(); sc record; m public.convay_entity_records%rowtype; ss public.convay_entity_records%rowtype; raw_room text;
begin
  if actor is null or p_session is null or p_session !~ '^SES-[A-Za-z0-9_-]{1,176}$'
    or not exists(select 1 from public.user_profiles where user_id=actor and account_status='active')
    or not coalesce(convay_private.has_permission('mtg_join'),false) then raise exception 'Recording session unavailable' using errcode='42501';end if;
  select * into strict sc from convay_private.resolve_live_attendance_scope(p_tenant,p_meeting,p_session);
  select * into strict m from public.convay_entity_records where entity_key='bms.meetings' and tenant_id is not distinct from p_tenant and record_id=sc.meeting_record_id;
  select * into strict ss from public.convay_entity_records where entity_key='bms.liveSessions' and tenant_id is not distinct from p_tenant and record_id=sc.active_session_id;
  if sc.canonical_meeting_id is distinct from p_meeting or ss.payload->>'session_status' is distinct from 'active'
    or not exists(select 1 from public.convay_entity_records l where l.entity_key='bms.meetingParticipantLinks'
      and l.tenant_id is not distinct from p_tenant and l.payload->>'meeting_id'=p_meeting and l.payload->>'user_id'=actor::text)
    then raise exception 'Recording session unavailable' using errcode='42501';end if;
  can_manage:=coalesce(convay_private.has_permission('mtg_start'),false) and coalesce(convay_private.is_meeting_leader(actor,m.payload,m.created_by),false);
  if p_leader and not can_manage then raise exception 'Recording leader required' using errcode='42501';end if;
  raw_room:=coalesce(m.payload->>'id',m.payload->>'meeting_id',p_meeting);
  if sc.reopened then raw_room:=raw_room||':'||sc.active_session_id;end if;
  if p_tenant is not null then raw_room:='tenant:'||p_tenant::text||':'||raw_room;end if;
  canonical_meeting:=sc.canonical_meeting_id;
  room_name:='cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:'||raw_room,'UTF8')),'hex'),1,40);
  return next;
end $actor$;
revoke all on function convay_private.recording_session_actor(uuid,text,text,boolean) from public,anon,authenticated,service_role;

-- Authorized participants can read actual approved notice and their own consent.
-- No other participant's decision, entitlement reference, provider ID or key.
create function public.convay_recording_context(p_tenant uuid,p_meeting text,p_session text)
returns jsonb language plpgsql security definer set search_path='' as $context$
declare a record; p convay_private.recording_capture_policies%rowtype; j convay_private.recording_capture_jobs%rowtype; c convay_private.recording_capture_consents%rowtype;
begin
  select * into strict a from convay_private.recording_session_actor(p_tenant,p_meeting,p_session,false);
  select * into p from convay_private.recording_capture_policies where tenant_id is not distinct from p_tenant
    and revoked_at is null and valid_from<=clock_timestamp() and entitlement_until>clock_timestamp();
  if not found then return jsonb_build_object('available',false);end if;
  select * into j from convay_private.recording_capture_jobs where tenant_id is not distinct from p_tenant and meeting_id=p_meeting and session_id=p_session;
  if j.reservation_id is not null then
    if j.policy_id is distinct from p.policy_id or j.room_name is distinct from a.room_name or j.expires_at<=clock_timestamp() or j.stop_requested_at is not null
      then return jsonb_build_object('available',false);end if;
    select * into c from convay_private.recording_capture_consents where reservation_id=j.reservation_id and participant_id=auth.uid();
  end if;
  return jsonb_build_object('available',true,'policyRevision',p.policy_revision,'consentNotice',p.consent_notice,'canManage',a.can_manage,
    'reservationId',j.reservation_id,'requested',coalesce(j.enabled,false),'expiresAt',j.expires_at,'consented',
    coalesce(c.revoked_at is null and c.policy_revision=p.policy_revision and c.consent_until>clock_timestamp(),false));
end $context$;
revoke all on function public.convay_recording_context(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.convay_recording_context(uuid,text,text) to authenticated;

-- Prepare exactly one capture for the current session. Generated server ID,
-- SQL-derived room and leader; serialized quota across the policy workspace.
create function public.convay_recording_prepare(p_tenant uuid,p_meeting text,p_session text,p_policy text)
returns jsonb language plpgsql security definer set search_path='' as $prepare$
declare a record; p convay_private.recording_capture_policies%rowtype; j convay_private.recording_capture_jobs%rowtype; at_time timestamptz; existing_count integer;
begin
  select * into strict a from convay_private.recording_session_actor(p_tenant,p_meeting,p_session,true);
  select * into p from convay_private.recording_capture_policies where tenant_id is not distinct from p_tenant
    and policy_revision=p_policy and revoked_at is null and valid_from<=clock_timestamp() and entitlement_until>clock_timestamp() for update;
  if not found then raise exception 'Recording policy unavailable' using errcode='42501';end if;
  select * into j from convay_private.recording_capture_jobs where tenant_id is not distinct from p_tenant and meeting_id=p_meeting and session_id=p_session;
  if found then
    if j.policy_id is distinct from p.policy_id or j.leader_id is distinct from auth.uid() or j.room_name is distinct from a.room_name
      or j.stop_requested_at is not null or j.expires_at<=clock_timestamp() then raise exception 'Recording job unavailable' using errcode='42501';end if;
  else
    -- A prior uncertain provider start consumes capacity even if its consent/
    -- entitlement has expired. Never release quota by forgetting live work.
    select count(*) into existing_count from convay_private.recording_capture_jobs x
      left join convay_private.live_recording_reservations r on r.reservation_id=x.reservation_id
      where x.tenant_id is not distinct from p_tenant and
        ((r.reservation_id is null and x.stop_requested_at is null and x.expires_at>clock_timestamp())
          or (r.reservation_id is not null and r.state not in ('ready','failed')));
    if existing_count>=p.max_open_jobs then raise exception 'Recording capacity unavailable' using errcode='42501';end if;
    at_time:=clock_timestamp();
    if at_time>=p.entitlement_until then raise exception 'Recording entitlement expired' using errcode='42501';end if;
    insert into convay_private.recording_capture_jobs(reservation_id,policy_id,tenant_id,meeting_id,session_id,room_name,leader_id,policy_revision,entitlement_until,expires_at,retention_until,prepared_at)
      values(gen_random_uuid(),p.policy_id,p_tenant,p_meeting,p_session,a.room_name,auth.uid(),p.policy_revision,p.entitlement_until,
        least(p.entitlement_until,at_time+make_interval(secs=>p.max_capture_seconds)),at_time+make_interval(secs=>p.retention_seconds),at_time)
      returning * into j;
  end if;
  return jsonb_build_object('reservationId',j.reservation_id,'policyRevision',j.policy_revision,'requested',j.enabled,'expiresAt',j.expires_at);
end $prepare$;
revoke all on function public.convay_recording_prepare(uuid,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.convay_recording_prepare(uuid,text,text,text) to authenticated;

-- Explicit host request is not provider success. Stop is irreversible for this
-- capture/session, including former leaders' own previously requested job.
create function public.convay_recording_request(p_id uuid,p_policy text,p_start boolean)
returns jsonb language plpgsql security definer set search_path='' as $request$
declare j convay_private.recording_capture_jobs%rowtype; a record;
begin
  if auth.uid() is null or p_start is null then raise exception 'Invalid recording request' using errcode='22023';end if;
  select * into j from convay_private.recording_capture_jobs where reservation_id=p_id for update;
  if not found or j.leader_id is distinct from auth.uid() or p_policy is distinct from j.policy_revision
    then raise exception 'Recording request unavailable' using errcode='42501';end if;
  if not p_start then
    update convay_private.recording_capture_jobs set enabled=false,stop_requested_at=coalesce(stop_requested_at,clock_timestamp()),dispatch_after=clock_timestamp() where reservation_id=p_id;
  else
    select * into strict a from convay_private.recording_session_actor(j.tenant_id,j.meeting_id,j.session_id,true);
    if j.stop_requested_at is not null or j.expires_at<=clock_timestamp() or j.room_name is distinct from a.room_name
      or not coalesce(convay_private.recording_policy_current(j),false) then raise exception 'Recording request unavailable' using errcode='42501';end if;
    update convay_private.recording_capture_jobs set enabled=true,dispatch_after=clock_timestamp() where reservation_id=p_id;
  end if;
  return jsonb_build_object('reservationId',p_id,'requested',p_start);
end $request$;
revoke all on function public.convay_recording_request(uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.convay_recording_request(uuid,text,boolean) to authenticated;

-- Bounded service-only work feed. Every command is independently reauthorized
-- by the existing controller. Never dispatch another start after an issued
-- reservation; unresolved provider ACK stays pending for exact reconciliation.
create function public.convay_recording_pending(p_limit integer)
returns jsonb language plpgsql security definer set search_path='' as $pending$
declare result jsonb;
begin
  if p_limit is null or p_limit not between 1 and 32 then raise exception 'Invalid recording batch size' using errcode='22023';end if;
  with candidates as (
    select j.reservation_id,j.room_name,j.session_id,j.prepared_at,j.dispatch_after,
      case when r.reservation_id is null then 'start'
        when not j.enabled or j.stop_requested_at is not null or j.expires_at<=clock_timestamp() or p.revoked_at is not null or p.entitlement_until<=clock_timestamp() then 'stop'
        else 'reconcile' end action,
      case when r.reservation_id is null then 1 else 0 end priority
    from convay_private.recording_capture_jobs j
    join convay_private.recording_capture_policies p on p.policy_id=j.policy_id
    left join convay_private.live_recording_reservations r on r.reservation_id=j.reservation_id
    where j.dispatch_after<=clock_timestamp() and
      ((r.reservation_id is not null and r.state not in ('ready','failed'))
      or (r.reservation_id is null and j.enabled and j.stop_requested_at is null and j.expires_at>clock_timestamp()
          and p.revoked_at is null and p.valid_from<=clock_timestamp() and p.entitlement_until>clock_timestamp()))
    order by j.dispatch_after,priority,j.prepared_at,j.reservation_id
    limit p_limit for update of j skip locked
  ), scheduled as (
    update convay_private.recording_capture_jobs j set dispatch_after=clock_timestamp()+interval '2 seconds'
      from candidates x where j.reservation_id=x.reservation_id
      returning x.reservation_id,x.room_name,x.session_id,x.prepared_at,x.dispatch_after,x.action,x.priority
  )
  select coalesce(jsonb_agg(jsonb_build_object('action',x.action,'reservationId',x.reservation_id,'roomName',x.room_name,'sessionId',x.session_id) order by x.dispatch_after,x.priority,x.prepared_at,x.reservation_id),'[]'::jsonb)
  into result from scheduled x;
  return result;
end $pending$;
revoke all on function public.convay_recording_pending(integer) from public,anon,authenticated,service_role;
grant execute on function public.convay_recording_pending(integer) to service_role;
commit;
