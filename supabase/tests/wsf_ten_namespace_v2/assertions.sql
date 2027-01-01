do $test$
declare scope uuid; candidate record; item record; attempted int:=0; denied int:=0;
begin
 if (select count(*) from public.convay_entity_records)<>7 or
    (select count(*) from public.convay_entity_records where tenant_id is null and registry_namespace='legacy')<>5 then
   raise exception 'Existing legacy and company ownership changed';
 end if;
 if exists(select 1 from snapshot_legacy_namespace o where not exists(
   select 1 from public.convay_entity_records r where r.entity_key=o.entity_key and r.record_id=o.record_id
   and r.tenant_id is not distinct from o.tenant_id and r.payload=o.payload and r.revision=o.revision
   and r.created_by is not distinct from o.created_by and r.created_at=o.created_at
   and r.updated_by is not distinct from o.updated_by and r.updated_at=o.updated_at
 )) then raise exception 'Existing record data/lineage was changed'; end if;
 -- Both tenants can have the exact legacy keys and business values.
 foreach scope in array array['55555555-5555-4555-8555-555555555555'::uuid,'66666666-6666-4666-8666-666666666666'::uuid] loop
   insert into public.convay_entity_records(entity_key,record_id,payload,tenant_id)
     select entity_key,record_id,payload,scope from snapshot_legacy_namespace where tenant_id is null;
 end loop;
 if (select count(*) from public.convay_entity_records)<>17 or exists(
    select entity_key,record_id from public.convay_entity_records
    where record_id in ('fixture-meeting-1','shared-doc','shared-ack','shared-vote','shared-body')
    group by entity_key,record_id having count(*)<>3 or count(distinct registry_namespace)<>3
 ) then raise exception 'Legacy and two independent company record identities did not coexist';end if;
 raise notice 'PASS: identical business record IDs in legacy and two company namespaces; original rows preserved';

 foreach scope in array array[null::uuid,'55555555-5555-4555-8555-555555555555'::uuid,'66666666-6666-4666-8666-666666666666'::uuid] loop
  for candidate in select * from (
   values
   ('bms.meetings','fixture-meeting-1','{"id":"fixture-meeting-1"}'::jsonb),
   ('bms.documents','duplicate-doc','{"id":"duplicate-doc","doc_id":"DOC-1"}'::jsonb),
   ('bms.doc.acknowledgements','duplicate-ack','{"id":"duplicate-ack","document_id":"DOC-1","acknowledged_user_id":"USER-1","version_id":"V1"}'::jsonb),
   ('bms.votes','duplicate-voter','{"id":"duplicate-voter","meeting_id":"MTG-1","ballot_session_id":"SESSION-1","voter_id":"VOTER-1","vote_id":"NEW-VOTE"}'::jsonb),
   ('bms.votes','duplicate-ballot','{"id":"duplicate-ballot","meeting_id":"MTG-1","ballot_session_id":"NEW-SESSION","voter_id":"OTHER","vote_id":"VOTE-1"}'::jsonb),
   ('bms.govbodies','duplicate-body','{"id":"duplicate-body","body_name":"board a","body_type":" BOARD "}'::jsonb)
  ) as x(entity_key,record_id,payload) loop
   attempted:=attempted+1;
   begin
    insert into public.convay_entity_records(entity_key,record_id,payload,tenant_id)
    values(candidate.entity_key,candidate.record_id,candidate.payload,scope);
   exception when unique_violation then denied:=denied+1; end;
  end loop;
 end loop;
 if attempted<>18 or denied<>attempted then raise exception 'Namespace uniqueness weakened: %/%',denied,attempted; end if;
 -- Different governance body type with the same normalized name remains valid.
 insert into public.convay_entity_records(entity_key,record_id,payload,tenant_id)
 values ('bms.govbodies','same-name-different-type','{"id":"same-name-different-type","body_name":"Board A","body_type":"Committee"}',null);
 if (select count(*) from public.convay_entity_records)<>18 then raise exception 'Governance name/type semantics changed'; end if;
 raise notice 'PASS: 18/18 same-namespace duplicate checks across all six key protections; legitimate alternate body type preserved';
 -- The internal namespace cannot be manually forged.
 begin
  insert into public.convay_entity_records(entity_key,record_id,payload,tenant_id,registry_namespace)
  values ('bms.meetings','forge','{"id":"forge"}',null,'tenant:55555555-5555-4555-8555-555555555555');
  raise exception 'Manual namespace accepted';
 exception when generated_always then null; end;
 if (select count(*) from public.convay_entity_records where record_id='forge')<>0 then raise exception 'Forged row persisted'; end if;
 raise notice 'PASS: generated namespace refuses an explicitly spoofed value';
end $test$;
