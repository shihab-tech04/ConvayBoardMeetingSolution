-- Disposable database only. All data changes roll back.
begin;
do $test$
declare
  owner_id uuid := '11111111-1111-4111-8111-111111111111';
  v_meeting_id uuid;
  v_link_id uuid;
  guest text := 'qg-' || repeat('b',48);
  newcomer text := 'qg-' || repeat('c',48);
  host text := 'qh-' || repeat('a',48);
  scheduler_key text;
begin
  select decrypted_secret into strict scheduler_key from vault.decrypted_secrets where name='convay_quick_cleanup_key';
  if not public.convay_quick_cleanup_authorized(scheduler_key)
     or public.convay_quick_cleanup_authorized(null)
     or public.convay_quick_cleanup_authorized(repeat('x',72)) then raise exception 'Scheduler authorization failed'; end if;
  if has_function_privilege('anon','public.convay_quick_cleanup_authorized(text)','EXECUTE')
     or has_function_privilege('authenticated','public.convay_reserve_quick_admission(uuid,text,text,uuid,uuid)','EXECUTE')
     or has_table_privilege('authenticated','public.convay_quick_meeting_admissions','SELECT') then
    raise exception 'Browser role has access to private cleanup data';
  end if;
  if not exists(select 1 from cron.jobs where name='convay-quick-meeting-cleanup' and schedule='* * * * *') then
    raise exception 'Cleanup job not scheduled';
  end if;
  v_meeting_id := public.convay_create_quick_meeting(owner_id,'qmr-'||gen_random_uuid(),
    repeat('a',64),clock_timestamp()+interval '2 hours',4,'Quick test');
  select id into strict v_link_id from public.convay_quick_meeting_links l where l.meeting_id=v_meeting_id;
  perform public.convay_reserve_quick_admission(v_meeting_id,host,'host',owner_id,null);
  perform public.convay_reserve_quick_admission(v_meeting_id,guest,'guest',null,v_link_id);
  perform public.convay_reserve_quick_admission(v_meeting_id,guest,'guest',null,v_link_id);
  if (select count(*) from public.convay_quick_meeting_admissions a where a.meeting_id=v_meeting_id) <> 2 then
    raise exception 'Reservation is not idempotent';
  end if;
  perform public.convay_record_quick_attendance(v_meeting_id,guest,'guest',null,'Guest One',v_link_id);
  update public.convay_quick_meetings m set admission_locked=true where m.id=v_meeting_id;
  begin
    perform public.convay_reserve_quick_admission(v_meeting_id,newcomer,'guest',null,v_link_id);
    raise exception 'Paused admission accepted';
  exception when raise_exception then if sqlerrm <> 'New guest admission is paused' then raise; end if; end;
  perform public.convay_reserve_quick_admission(v_meeting_id,guest,'guest',null,v_link_id);
  insert into public.convay_quick_meeting_removed_guests values(v_meeting_id,guest,owner_id,now());
  begin
    perform public.convay_reserve_quick_admission(v_meeting_id,guest,'guest',null,v_link_id);
    raise exception 'Removed guest reserved admission';
  exception when raise_exception then if sqlerrm <> 'Guest admission revoked' then raise; end if; end;
  perform public.convay_revoke_quick_meeting_link(v_meeting_id,owner_id);
  begin
    perform public.convay_reserve_quick_admission(v_meeting_id,newcomer,'guest',null,v_link_id);
    raise exception 'Revoked link reserved admission';
  exception when raise_exception then if sqlerrm <> 'Guest admission revoked' then raise; end if; end;
  perform convay_private.quick_meeting_cleanup_tick();
  if exists(select 1 from net.requests) then raise exception 'Unconfigured origin sent a request'; end if;
  perform vault.create_secret('https://invalid.example','convay_quick_cleanup_origin');
  perform convay_private.quick_meeting_cleanup_tick();
  if exists(select 1 from net.requests) then raise exception 'Invalid origin sent a request'; end if;
  update vault.decrypted_secrets set decrypted_secret='https://cnrueblhgvdonplirlhv.supabase.co' where name='convay_quick_cleanup_origin';
  perform convay_private.quick_meeting_cleanup_tick();
  if not exists(select 1 from net.requests where url='https://cnrueblhgvdonplirlhv.supabase.co/functions/v1/convay-quick-meeting'
    and headers->>'x-convay-quick-cleanup-key'=scheduler_key and body->>'action'='cleanup-tick') then
    raise exception 'Cleanup dispatch failed';
  end if;
  perform public.convay_end_quick_meeting(v_meeting_id,owner_id);
  if not exists(select 1 from public.convay_quick_meetings m where m.id=v_meeting_id and m.provider_cleanup_pending
    and m.provider_checked_at is null) then raise exception 'End did not mark cleanup pending'; end if;
  begin
    perform public.convay_reserve_quick_admission(v_meeting_id,host,'host',owner_id,null);
    raise exception 'Ended room accepted admission';
  exception when raise_exception then if sqlerrm <> 'Quick meeting is unavailable' then raise; end if; end;
end $test$;
rollback;
