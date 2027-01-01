do $rollback$
declare key_name text;
begin
 if exists(select 1 from information_schema.columns where table_schema='public' and table_name='convay_entity_records'
   and column_name in ('registry_namespace','tenant_id')) or
    (select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.convay_entity_records'::regclass and contype='p')
    is distinct from 'PRIMARY KEY (entity_key, record_id)' then raise exception 'Original registry key not restored'; end if;
 if (select count(*) from public.convay_entity_records)<>1 or
   (select payload->>'status' from public.convay_entity_records where record_id='fixture-meeting-1') is distinct from 'Draft'
 then raise exception 'Original baseline row not restored'; end if;
 foreach key_name in array array['convay_document_ack_user_unique','convay_documents_external_id_unique','convay_governance_body_name_type_unique_ci','convay_unique_ballot_voter_session','convay_vote_unique_meeting_ballot'] loop
   if not exists(select 1 from pg_indexes where schemaname='public' and tablename='convay_entity_records'
     and indexname=key_name and indexdef not like '%registry_namespace%') then raise exception 'Original index not restored: %',key_name; end if;
 end loop;
 raise notice 'PASS: rollback restores original primary key, all five global indexes and original row';
end $rollback$;
