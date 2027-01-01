-- Staged expiry enforcement for exact, terminal reservation objects.
-- No storage table writes, bulk prefix deletion, policy defaults or live erasure.
begin;
alter table convay_private.recording_capture_jobs
  add column purge_after timestamptz not null default '-infinity',
  add column object_absent_at timestamptz;
-- The policy expiry is fixed at preparation. Keep the signed decision and
-- capture/job evidence; only its exact terminal private media may be removed.
create function public.convay_recording_expired_objects(p_limit integer)
returns jsonb language plpgsql security definer set search_path='' as $purge$
declare result jsonb;
begin
 if p_limit is null or p_limit not between 1 and 4 then raise exception 'Invalid erasure batch' using errcode='22023';end if;
 with eligible as (
  select j.reservation_id,j.tenant_id,j.room_name,j.session_id,j.retention_until
  from convay_private.recording_capture_jobs j
  join convay_private.live_recording_reservations r using(reservation_id)
  where j.object_absent_at is null and j.purge_after<=clock_timestamp() and j.retention_until<=clock_timestamp()
   and r.state in ('ready','failed') and r.provider_id is not null and r.observed_at is not null
   and r.tenant_id is not distinct from j.tenant_id and r.meeting_id=j.meeting_id and r.session_id=j.session_id and r.room_name=j.room_name
  order by j.retention_until,j.reservation_id limit p_limit for update of j skip locked
 ), scheduled as (
  update convay_private.recording_capture_jobs j set purge_after=clock_timestamp()+interval '30 seconds'
  from eligible e where j.reservation_id=e.reservation_id returning e.*
 )
 select coalesce(jsonb_agg(jsonb_build_object('reservationId',e.reservation_id,'tenantId',e.tenant_id,'roomName',e.room_name,'sessionId',e.session_id,
  'objectKey',(case when e.tenant_id is null then 'legacy' else 'tenant/'||e.tenant_id::text end)||'/'||e.room_name||'/'||e.reservation_id::text||'.mp4')
  order by e.retention_until,e.reservation_id),'[]'::jsonb) into result from scheduled e;
 return result;
end $purge$;
revoke all on function public.convay_recording_expired_objects(integer) from public,anon,authenticated,service_role;
grant execute on function public.convay_recording_expired_objects(integer) to service_role;

create function public.convay_recording_confirm_absent(p_id uuid,p_room text,p_session text,p_object_key text,p_absent boolean)
returns jsonb language plpgsql security definer set search_path='' as $receipt$
declare j convay_private.recording_capture_jobs%rowtype; r convay_private.live_recording_reservations%rowtype; key text;
begin
 select * into strict j from convay_private.recording_capture_jobs where reservation_id=p_id for update;
 select * into strict r from convay_private.live_recording_reservations where reservation_id=p_id for share;
 key:=(case when j.tenant_id is null then 'legacy' else 'tenant/'||j.tenant_id::text end)||'/'||j.room_name||'/'||j.reservation_id::text||'.mp4';
 if p_absent is distinct from true or p_room is distinct from j.room_name or p_session is distinct from j.session_id or p_object_key is distinct from key
  or j.retention_until>clock_timestamp() or j.purge_after='-infinity' or r.state not in ('ready','failed') or r.provider_id is null or r.observed_at is null
  or r.tenant_id is distinct from j.tenant_id or r.meeting_id is distinct from j.meeting_id or r.session_id is distinct from j.session_id or r.room_name is distinct from j.room_name
 then raise exception 'Unverified expired recording object' using errcode='42501';end if;
 if j.object_absent_at is null then update convay_private.recording_capture_jobs set object_absent_at=clock_timestamp() where reservation_id=p_id returning * into j;end if;
 return jsonb_build_object('reservationId',p_id,'roomName',p_room,'sessionId',p_session,'objectKey',key,'absent',true);
end $receipt$;
revoke all on function public.convay_recording_confirm_absent(uuid,text,text,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.convay_recording_confirm_absent(uuid,text,text,text,boolean) to service_role;
commit;
