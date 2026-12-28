-- QM-01 disposable PostgreSQL 17 lifecycle acceptance.
-- Runs after both the base and the deployed lifecycle migration. Synthetic
-- bootstrap only: this proves transaction behavior, not real Auth or media.
-- Never run against hosted production.
begin;
set local role service_role;
do $qm$
declare
  u uuid := '11111111-1111-4111-8111-111111111111';
  wrong_owner uuid := '22222222-2222-4222-8222-222222222222';
  m uuid;
  expired_m uuid;
  old_link uuid;
  new_link uuid;
  v_row public.convay_quick_meeting_attendance;
  returning_guest text := 'qg-' || repeat('a',48);
  new_guest text := 'qg-' || repeat('b',48);
  new_link_guest text := 'qg-' || repeat('c',48);
  host_identity text := 'qh-' || repeat('d',48);
  changed integer;
  room text := 'qmr-' || gen_random_uuid();
begin
  m := public.convay_create_quick_meeting(u,room,repeat('1',64),clock_timestamp()+interval '2 hours',4,'QM-01 lifecycle');
  select id into strict old_link from public.convay_quick_meeting_links where meeting_id=m and revoked_at is null;
  v_row := public.convay_record_quick_attendance(m,host_identity,'host',u,'Host',null);
  if v_row.join_count <> 1 then raise exception 'Host attendance failed'; end if;
  v_row := public.convay_record_quick_attendance(m,returning_guest,'guest',null,'Returning guest',old_link);
  if v_row.join_count <> 1 then raise exception 'Initial guest attendance failed'; end if;

  -- The Edge conditional PATCH's predicates are represented by the same SQL
  -- WHERE clause; actual role grants and PostgreSQL behavior are exercised.
  update public.convay_quick_meetings set admission_locked=true
    where id=m and owner_id=u and status='active' and expires_at>clock_timestamp();
  get diagnostics changed=row_count;
  if changed<>1 then raise exception 'Pause must affect exactly one active owned meeting'; end if;
  begin
    perform public.convay_record_quick_attendance(m,new_guest,'guest',null,'New guest',old_link);
    raise exception 'New guest admitted while paused';
  exception when insufficient_privilege then
    if sqlerrm <> 'New guest admission is paused' then raise; end if;
  end;
  if exists(select 1 from public.convay_quick_meeting_attendance where meeting_id=m and livekit_identity=new_guest) then
    raise exception 'Denied guest left attendance';
  end if;
  v_row := public.convay_record_quick_attendance(m,returning_guest,'guest',null,'Returning guest',old_link);
  if v_row.join_count <> 1 then raise exception 'Paused returning guest replay inflated count'; end if;
  perform public.convay_mark_quick_attendance_left(m,returning_guest);
  v_row := public.convay_record_quick_attendance(m,returning_guest,'guest',null,'Returning guest',old_link);
  if v_row.join_count <> 2 or v_row.left_at is not null then raise exception 'Returning guest rejoin not retained'; end if;

  update public.convay_quick_meetings set admission_locked=false
    where id=m and owner_id=wrong_owner and status='active' and expires_at>clock_timestamp();
  get diagnostics changed=row_count;
  if changed<>0 or (select admission_locked from public.convay_quick_meetings where id=m) is distinct from true then
    raise exception 'Wrong owner changed admission';
  end if;
  update public.convay_quick_meetings set admission_locked=false
    where id=m and owner_id=u and status='active' and expires_at>clock_timestamp();
  get diagnostics changed=row_count;
  if changed<>1 then raise exception 'Resume must affect one active owned meeting'; end if;
  v_row := public.convay_record_quick_attendance(m,new_guest,'guest',null,'New guest',old_link);
  if v_row.join_count<>1 then raise exception 'New guest denied after resume'; end if;

  insert into public.convay_quick_meeting_removed_guests(meeting_id,livekit_identity,removed_by) values(m,new_guest,u);
  begin
    perform public.convay_record_quick_attendance(m,new_guest,'guest',null,'New guest',old_link);
    raise exception 'Removed guest unexpectedly rejoined';
  exception when insufficient_privilege then
    if sqlerrm <> 'Guest admission revoked' then raise; end if;
  end;
  if public.convay_rotate_quick_meeting_link(m,u,repeat('2',64)) is distinct from old_link then
    raise exception 'Rotation did not retire original link';
  end if;
  select id into strict new_link from public.convay_quick_meeting_links where meeting_id=m and revoked_at is null;
  if old_link=new_link then raise exception 'Rotation reused old link'; end if;
  begin
    perform public.convay_record_quick_attendance(m,returning_guest,'guest',null,'Returning guest',old_link);
    raise exception 'Rotated link accepted';
  exception when raise_exception then
    if sqlerrm <> 'Quick meeting link is unavailable' then raise; end if;
  end;
  v_row := public.convay_record_quick_attendance(m,new_link_guest,'guest',null,'New link guest',new_link);
  if v_row.join_count<>1 then raise exception 'New link guest denied'; end if;
  if public.convay_revoke_quick_meeting_link(m,u) is distinct from new_link then raise exception 'Revoke failed'; end if;
  if public.convay_revoke_quick_meeting_link(m,u) is not null then raise exception 'Repeated revoke not idempotent'; end if;
  begin
    perform public.convay_record_quick_attendance(m,new_link_guest,'guest',null,'New link guest',new_link);
    raise exception 'Revoked link accepted';
  exception when raise_exception then
    if sqlerrm <> 'Quick meeting link is unavailable' then raise; end if;
  end;

  -- Ending is durable and cannot be undone by a stale pending resume.
  if public.convay_end_quick_meeting(m,u) is distinct from room then raise exception 'End failed'; end if;
  update public.convay_quick_meetings set admission_locked=false
    where id=m and owner_id=u and status='active' and expires_at>clock_timestamp();
  get diagnostics changed=row_count;
  if changed<>0 or not exists(select 1 from public.convay_quick_meetings where id=m and status='ended' and admission_locked and ended_at is not null)
     or not exists(select 1 from public.convay_quick_meeting_sessions where meeting_id=m and session_status='ended')
     or exists(select 1 from public.convay_quick_meeting_links where meeting_id=m and revoked_at is null) then
    raise exception 'Stale resume corrupted ended lifecycle';
  end if;
  if public.convay_end_quick_meeting(m,u) is distinct from room then raise exception 'Repeated end not idempotent'; end if;
  begin
    perform public.convay_record_quick_attendance(m,host_identity,'host',u,'Host',null);
    raise exception 'Ended meeting accepted attendance';
  exception when raise_exception then
    if sqlerrm <> 'Quick meeting is unavailable' then raise; end if;
  end;

  expired_m := public.convay_create_quick_meeting(u,'qmr-'||gen_random_uuid(),repeat('3',64),clock_timestamp()+interval '2 hours',4,'Expired QM');
  -- Synthetic expired fixture; not a real production time mutation.
  update public.convay_quick_meetings set expires_at=clock_timestamp()-interval '1 second' where id=expired_m;
  update public.convay_quick_meetings set admission_locked=true
    where id=expired_m and owner_id=u and status='active' and expires_at>clock_timestamp();
  get diagnostics changed=row_count;
  if changed<>0 or (select admission_locked from public.convay_quick_meetings where id=expired_m) is distinct from false then
    raise exception 'Expired meeting accepted admission mutation';
  end if;
  begin
    perform public.convay_record_quick_attendance(expired_m,host_identity,'host',u,'Host',null);
    raise exception 'Expired meeting accepted attendance';
  exception when raise_exception then
    if sqlerrm <> 'Quick meeting is unavailable' then raise; end if;
  end;
  if has_table_privilege('authenticated','public.convay_quick_meetings','UPDATE')
     or has_table_privilege('anon','public.convay_quick_meetings','UPDATE')
     or has_function_privilege('authenticated','public.convay_revoke_quick_meeting_link(uuid,uuid)','EXECUTE')
     or has_function_privilege('anon','public.convay_revoke_quick_meeting_link(uuid,uuid)','EXECUTE') then
    raise exception 'Browser roles unexpectedly gained lifecycle mutation';
  end if;
  raise notice 'QM-01 lifecycle acceptance PASS: pause/resume, owner denial, returning guest, remove, rotation/revoke, end, expiry, role grants';
end
$qm$;
rollback;
