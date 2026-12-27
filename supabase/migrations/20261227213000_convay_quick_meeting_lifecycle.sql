-- Quick Meeting: serialize attendance and link revocation with lifecycle changes.
-- This governs SQL confirmation. LiveKit admission still requires Edge verification.
CREATE OR REPLACE FUNCTION public.convay_record_quick_attendance(p_meeting_id uuid, p_livekit_identity text, p_participant_kind text, p_user_id uuid, p_display_name text, p_share_link_id uuid)
 RETURNS convay_quick_meeting_attendance
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_row public.convay_quick_meeting_attendance; v_locked boolean;
begin
  -- Serialize confirmation with ending, pausing, link rotation/revocation and removal.
  select admission_locked into v_locked from public.convay_quick_meetings
    where id=p_meeting_id for update;
  if not found then raise exception 'Quick meeting is unavailable'; end if;
  if p_participant_kind is null or p_livekit_identity is null or p_display_name is null then
    raise exception 'Invalid attendance record';
  end if;
  if p_participant_kind not in ('host','guest') or p_livekit_identity !~ '^(qh|qg)-[0-9a-f]{48}$'
     or length(btrim(p_display_name)) not between 2 and 80 then
    raise exception 'Invalid attendance record';
  end if;
  if p_participant_kind = 'host' and (p_user_id is null or p_share_link_id is not null or p_livekit_identity not like 'qh-%') then
    raise exception 'Invalid host attendance';
  end if;
  if p_participant_kind = 'guest' and (p_user_id is not null or p_share_link_id is null or p_livekit_identity not like 'qg-%') then
    raise exception 'Invalid guest attendance';
  end if;
  if not exists(select 1 from public.convay_quick_meetings m
    where m.id = p_meeting_id and m.status = 'active' and m.expires_at > clock_timestamp()
      and (p_participant_kind <> 'host' or m.owner_id = p_user_id)) then
    raise exception 'Quick meeting is unavailable';
  end if;
  if not public.convay_quick_meeting_scope_valid(p_meeting_id) then
    raise exception 'Quick Meeting host scope denied' using errcode='42501';
  end if;
  if p_participant_kind = 'guest' and exists(select 1 from public.convay_quick_meeting_removed_guests g
    where g.meeting_id=p_meeting_id and g.livekit_identity=p_livekit_identity) then
    raise exception 'Guest admission revoked' using errcode='42501';
  end if;
  if p_participant_kind = 'guest' and not exists(select 1 from public.convay_quick_meeting_links l
    where l.id = p_share_link_id and l.meeting_id = p_meeting_id
      and l.revoked_at is null and l.expires_at > clock_timestamp()) then
    raise exception 'Quick meeting link is unavailable';
  end if;
  if p_participant_kind = 'guest' and v_locked and not exists (
    select 1 from public.convay_quick_meeting_attendance a
    where a.meeting_id=p_meeting_id and a.livekit_identity=p_livekit_identity
      and a.participant_kind='guest' and a.share_link_id=p_share_link_id
  ) then
    raise exception 'New guest admission is paused' using errcode='42501';
  end if;
  insert into public.convay_quick_meeting_attendance(
    meeting_id,livekit_identity,participant_kind,user_id,display_name,share_link_id
  ) values (
    p_meeting_id,p_livekit_identity,p_participant_kind,p_user_id,btrim(p_display_name),p_share_link_id
  ) on conflict(meeting_id,livekit_identity) do update set
    participant_kind = excluded.participant_kind,
    user_id = coalesce(excluded.user_id,public.convay_quick_meeting_attendance.user_id),
    display_name = excluded.display_name,
    share_link_id = coalesce(excluded.share_link_id,public.convay_quick_meeting_attendance.share_link_id),
    last_joined_at = now(),
    left_at = null,
    -- Repeated connection confirmation is idempotent; only a recorded
    -- departure followed by a new presence-confirmed join adds a session.
    join_count = public.convay_quick_meeting_attendance.join_count
      + case when public.convay_quick_meeting_attendance.left_at is not null then 1 else 0 end
  returning * into v_row;
  return v_row;
end $function$
;
revoke all on function public.convay_record_quick_attendance(uuid,text,text,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.convay_record_quick_attendance(uuid,text,text,uuid,text,uuid) to service_role;

-- Serialize removal against attendance confirmation on the same meeting row.
create function public.convay_quick_removed_guest_lock()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.convay_quick_meetings where id=new.meeting_id for update;
  if not found then raise exception 'Quick meeting is unavailable'; end if;
  return new;
end $$;
revoke all on function public.convay_quick_removed_guest_lock() from public, anon, authenticated;
grant execute on function public.convay_quick_removed_guest_lock() to service_role;
create trigger convay_quick_removed_guest_lock
before insert or update on public.convay_quick_meeting_removed_guests
for each row execute function public.convay_quick_removed_guest_lock();

-- Match the parent-row lock already used by rotation and ending.
create or replace function public.convay_revoke_quick_meeting_link(p_meeting_id uuid, p_owner_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_link_id uuid;
begin
  perform 1 from public.convay_quick_meetings
    where id=p_meeting_id and owner_id=p_owner_id and status='active' for update;
  if not found then raise exception 'Quick meeting is unavailable'; end if;
  update public.convay_quick_meeting_links set revoked_at=now()
    where meeting_id=p_meeting_id and revoked_at is null returning id into v_link_id;
  return v_link_id;
end $$;
revoke all on function public.convay_revoke_quick_meeting_link(uuid,uuid) from public, anon, authenticated;
grant execute on function public.convay_revoke_quick_meeting_link(uuid,uuid) to service_role;

