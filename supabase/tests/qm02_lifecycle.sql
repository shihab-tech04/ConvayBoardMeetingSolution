-- Disposable database only. All fixtures roll back.
begin;
do $test$
declare
  owner_id uuid := '11111111-1111-4111-8111-111111111111';
  v_meeting_id uuid;
  link_id uuid;
  guest text := 'qg-' || repeat('b',48);
  newcomer text := 'qg-' || repeat('c',48);
  row_data public.convay_quick_meeting_attendance;
begin
  v_meeting_id := public.convay_create_quick_meeting(owner_id,'qmr-'||gen_random_uuid(),
    repeat('a',64),clock_timestamp()+interval '2 hours',4,'Quick test');
  select id into strict link_id from public.convay_quick_meeting_links l where l.meeting_id=v_meeting_id;
  row_data := public.convay_record_quick_attendance(v_meeting_id,guest,'guest',null,'Guest One',link_id);
  update public.convay_quick_meetings m set admission_locked=true where m.id=v_meeting_id;
  begin
    perform public.convay_record_quick_attendance(v_meeting_id,newcomer,'guest',null,'Guest Two',link_id);
    raise exception 'Paused meeting accepted new guest';
  exception when insufficient_privilege then null; end;
  perform public.convay_mark_quick_attendance_left(v_meeting_id,guest);
  row_data := public.convay_record_quick_attendance(v_meeting_id,guest,'guest',null,'Guest One',link_id);
  if row_data.join_count <> 2 then raise exception 'Returning guest count incorrect'; end if;
  row_data := public.convay_record_quick_attendance(v_meeting_id,guest,'guest',null,'Guest One',link_id);
  if row_data.join_count <> 2 then raise exception 'Duplicate confirmation counted'; end if;
  insert into public.convay_quick_meeting_removed_guests values (v_meeting_id,guest,owner_id,now());
  begin
    perform public.convay_record_quick_attendance(v_meeting_id,guest,'guest',null,'Guest One',link_id);
    raise exception 'Removed guest accepted';
  exception when insufficient_privilege then null; end;
  update public.convay_quick_meetings m set admission_locked=false where m.id=v_meeting_id;
  perform public.convay_revoke_quick_meeting_link(v_meeting_id,owner_id);
  begin
    perform public.convay_record_quick_attendance(v_meeting_id,newcomer,'guest',null,'Guest Two',link_id);
    raise exception 'Revoked link accepted';
  exception when raise_exception then
    if sqlerrm <> 'Quick meeting link is unavailable' then raise; end if;
  end;
  perform public.convay_rotate_quick_meeting_link(v_meeting_id,owner_id,repeat('d',64));
  select l.id into strict link_id from public.convay_quick_meeting_links l
    where l.meeting_id=v_meeting_id and l.revoked_at is null;
  perform public.convay_record_quick_attendance(v_meeting_id,newcomer,'guest',null,'Guest Two',link_id);
  perform public.convay_end_quick_meeting(v_meeting_id,owner_id);
  begin
    perform public.convay_record_quick_attendance(v_meeting_id,newcomer,'guest',null,'Guest Two',link_id);
    raise exception 'Ended meeting accepted guest';
  exception when raise_exception then
    if sqlerrm <> 'Quick meeting is unavailable' then raise; end if;
  end;
  if has_function_privilege('anon','public.convay_record_quick_attendance(uuid,text,text,uuid,text,uuid)','EXECUTE')
     or has_function_privilege('authenticated','public.convay_revoke_quick_meeting_link(uuid,uuid)','EXECUTE') then
    raise exception 'Browser role can execute service-only functions';
  end if;
end $test$;
rollback;
