-- Run only in the disposable fixture database, after the MT-26 migration.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','44444444-4444-4444-8444-444444444444',true);
do $test$
declare
  input constant jsonb := '{"meeting_title":" Next Board ","committee":"Board","meeting_type":"Regular","meeting_date":"2027-01-20","start_time":"10:00","end_time":"12:00","time_zone":"Asia/Dhaka (GMT+6)","mode":"Physical"}';
  ack jsonb; retry jsonb; other jsonb; new_id text;
  original jsonb; next_row public.convay_entity_records%rowtype;
begin
  select payload into original from public.convay_entity_records where entity_key='bms.meetings' and record_id='MTG-LEGACY';
  ack:=public.convay_create_next_meeting('MTG-LEGACY',1,'request-1',input);
  if ack->>'outcome'<>'created' or ack->>'source_meeting_id'<>'MTG-LEGACY' then raise exception 'bad create acknowledgement'; end if;
  new_id:=ack->>'new_meeting_id';
  if new_id is null or new_id='MTG-LEGACY' then raise exception 'identity not independent'; end if;
  select * into strict next_row from public.convay_entity_records where entity_key='bms.meetings' and record_id=new_id;
  if next_row.tenant_id is not null
    or next_row.payload->>'approval_status'<>'Draft' or next_row.payload->>'status'<>'Draft'
    or next_row.payload->>'id'<>new_id or next_row.payload->>'meeting_id'<>new_id
    or next_row.payload->>'source_meeting_id'<>'MTG-LEGACY'
    or next_row.payload->>'meeting_title'<>'Next Board'
    or next_row.payload ?| array['secret_note','participants','votes','documents','approval_history']
  then raise exception 'new draft or copy boundary invalid'; end if;
  if (select payload from public.convay_entity_records where entity_key='bms.meetings' and record_id='MTG-LEGACY') is distinct from original
    or (select revision from public.convay_entity_records where entity_key='bms.meetings' and record_id='MTG-LEGACY')<>1
  then raise exception 'source changed'; end if;

  retry:=public.convay_create_next_meeting('MTG-LEGACY',1,'request-1',input);
  if retry->>'outcome'<>'already_created' or retry->>'new_meeting_id'<>new_id then raise exception 'retry not idempotent'; end if;
  other:=public.convay_create_next_meeting('MTG-LEGACY',1,'request-2',input);
  if other->>'outcome'<>'created' or other->>'new_meeting_id'=new_id then raise exception 'new request not independent'; end if;
  begin
    perform public.convay_create_next_meeting('MTG-LEGACY',1,'request-1',input||'{"meeting_title":"Changed"}');
    raise exception 'changed retry accepted';
  exception when unique_violation then null; end;
  begin
    perform public.convay_create_next_meeting('MTG-LEGACY',2,'request-stale',input);
    raise exception 'stale revision accepted';
  exception when serialization_failure then null; end;
  begin
    perform public.convay_create_next_meeting('MTG-LEGACY-DRAFT',3,'request-draft',input);
    raise exception 'unfinished source accepted';
  exception when check_violation then null; end;
  begin
    perform public.convay_create_next_meeting('MTG-OTHER',1,'request-foreign',input);
    raise exception 'wrong tenant accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.convay_create_next_meeting('MTG-LEGACY',1,'request-extra',input||'{"approval_status":"Approved"}');
    raise exception 'unapproved field accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.convay_create_next_meeting('MTG-LEGACY',1,'request-date',input||'{"meeting_date":"2027-02-30"}');
    raise exception 'invalid date accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.convay_create_next_meeting('MTG-LEGACY',1,'request-time',input||'{"end_time":"09:00"}');
    raise exception 'invalid time accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.convay_create_next_meeting('MTG-LEGACY',1,'request-zone',input||'{"time_zone":"Unapproved/Zone"}');
    raise exception 'invalid zone accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.convay_create_next_meeting('MTG-LEGACY',1,'request-mode',input||'{"mode":"Imaginary"}');
    raise exception 'invalid mode accepted';
  exception when invalid_parameter_value then null; end;

  begin
    update public.convay_entity_records set payload=payload||'{"source_meeting_id":"OTHER"}'
      where entity_key='bms.meetings' and record_id=new_id;
    raise exception 'provenance update accepted';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload)
      values('bms.meetings','FORGED',null,
        '{"id":"FORGED","meeting_id":"FORGED","source_meeting_id":"MTG-LEGACY"}');
    raise exception 'forged provenance accepted';
  exception when insufficient_privilege then null; end;
  if has_table_privilege('authenticated','convay_private.next_meeting_receipts','SELECT')
    or has_table_privilege('authenticated','convay_private.next_meeting_receipts','INSERT')
    or has_function_privilege('anon','public.convay_create_next_meeting(text,bigint,text,jsonb)','EXECUTE')
    or not has_function_privilege('authenticated','public.convay_create_next_meeting(text,bigint,text,jsonb)','EXECUTE')
  then raise exception 'function or receipt grants incorrect'; end if;
end $test$;

select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
do $denied$
begin
  begin
    perform public.convay_create_next_meeting('MTG-DONE',7,'no-create',
      '{"meeting_title":"N","committee":"Board","meeting_type":"Regular","meeting_date":"2027-01-20","start_time":"10:00","end_time":"12:00","time_zone":"UTC","mode":"Physical"}');
    raise exception 'missing create permission accepted';
  exception when insufficient_privilege then null; end;
end $denied$;

select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $company_guard$
begin
  begin
    perform public.convay_create_next_meeting('MTG-DONE',7,'company-guard',
      '{"meeting_title":"N","committee":"Board","meeting_type":"Regular","meeting_date":"2027-01-20","start_time":"10:00","end_time":"12:00","time_zone":"UTC","mode":"Physical"}');
    raise exception 'company tenant guard was bypassed';
  exception when insufficient_privilege then null; end;
end $company_guard$;
reset role;
do $no_ghost$
begin
  if exists(select 1 from convay_private.next_meeting_receipts where request_id='company-guard') then
    raise exception 'rejected tenant creation left a receipt';
  end if;
  update convay_private.test_members set active=false
    where actor_id='44444444-4444-4444-8444-444444444444';
end $no_ghost$;
set local role authenticated;
select set_config('request.jwt.claim.sub','44444444-4444-4444-8444-444444444444',true);
do $revoked$
begin
  begin
    perform public.convay_create_next_meeting('MTG-LEGACY',1,'request-1',
      '{"meeting_title":" Next Board ","committee":"Board","meeting_type":"Regular","meeting_date":"2027-01-20","start_time":"10:00","end_time":"12:00","time_zone":"Asia/Dhaka (GMT+6)","mode":"Physical"}');
    raise exception 'revoked actor replay accepted';
  exception when insufficient_privilege then null; end;
end $revoked$;
rollback;

do $clean$
begin
  if exists(select 1 from convay_private.next_meeting_receipts)
    or exists(select 1 from public.convay_entity_records where record_id like 'MTG-%' and record_id not in ('MTG-DONE','MTG-DRAFT','MTG-OTHER','MTG-LEGACY','MTG-LEGACY-DRAFT'))
  then raise exception 'test rollback left data'; end if;
end $clean$;
