-- Run only against the disposable fixture, never on the hosted project.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $test$
declare
 v jsonb:='{"meeting_title":"Next Board","committee":"Board","meeting_type":"Regular","meeting_date":"2027-01-20","start_time":"10:00","end_time":"12:00","time_zone":"UTC","mode":"Physical"}';
 r jsonb; replay jsonb; id text;
begin
 r:=public.convay_create_next_meeting('MTG-DONE',7,'company-request',v);
 id:=r->>'new_meeting_id';
 if r->>'outcome'<>'created' or id is null then raise exception 'Company draft not created'; end if;
 if not exists(select 1 from public.convay_entity_records where record_id=id
  and tenant_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  and payload->>'source_meeting_id'='MTG-DONE' and payload->>'approval_status'='Draft')
 then raise exception 'Company draft readback failed'; end if;
 replay:=public.convay_create_next_meeting('MTG-DONE',7,'company-request',v);
 if replay->>'outcome'<>'already_created' or replay->>'new_meeting_id'<>id
 then raise exception 'Retry failed'; end if;
 begin perform public.convay_create_next_meeting('MTG-DONE',7,'company-request',v||'{"meeting_title":"Changed"}');
  raise exception 'Changed retry accepted'; exception when unique_violation then null; end;
 begin perform public.convay_create_next_meeting('MTG-DONE',6,'stale-request',v);
  raise exception 'Stale revision accepted'; exception when serialization_failure then null; end;
 begin perform public.convay_create_next_meeting('MTG-OTHER',1,'foreign-request',v);
  raise exception 'Foreign source accepted'; exception when insufficient_privilege then null; end;
 begin perform public.convay_create_next_meeting('MTG-DRAFT',3,'draft-request',v);
  raise exception 'Draft source accepted'; exception when check_violation then null; end;
 begin
  insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload)
   values('bms.meetings','forged','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    '{"id":"forged","meeting_id":"forged","approval_status":"Draft"}');
  raise exception 'Direct company insert accepted';
 exception when insufficient_privilege then null; end;
end $test$;
rollback;
