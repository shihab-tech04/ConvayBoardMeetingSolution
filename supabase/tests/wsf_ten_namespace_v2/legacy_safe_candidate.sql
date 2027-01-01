-- TEN-03: disposable namespace migration rehearsal, not hosted activation.
-- Production has intentionally unscoped legacy records. Do not assign them a
-- tenant or delete them. The generated namespace has distinct legacy and
-- tenant UUID representations, so no chosen tenant can collide with legacy.
-- Before promoting, qualify every registry consumer by authoritative scope,
-- migrate document/storage and dependent identities, review PostgREST/Edge
-- callers, and prove native recovery plus signed two-company/legacy journeys.
-- Run inside an explicit disposable transaction and rollback.
do $pre$
declare unique_names text[];
begin
 if to_regclass('public.convay_entity_records') is null or
    (select pg_get_constraintdef(oid) from pg_constraint
      where conrelid='public.convay_entity_records'::regclass and contype='p')
      is distinct from 'PRIMARY KEY (entity_key, record_id)' then
    raise exception 'TEN-03 unexpected registry primary key';
 end if;
 if not exists(select 1 from information_schema.columns
      where table_schema='public' and table_name='convay_entity_records'
      and column_name='tenant_id' and data_type='uuid' and is_nullable='YES') then
    raise exception 'TEN-03 expected nullable authoritative tenant_id';
 end if;
 if exists(select 1 from pg_constraint where contype='f'
      and confrelid='public.convay_entity_records'::regclass) then
    raise exception 'TEN-03 incoming foreign key requires explicit migration';
 end if;
 select array_agg(c.relname::text order by c.relname::text) into unique_names
 from pg_index i join pg_class c on c.oid=i.indexrelid
 where i.indrelid='public.convay_entity_records'::regclass and i.indisunique
   and i.indisvalid and i.indisready;
 if unique_names is distinct from array[
  'convay_document_ack_user_unique',
  'convay_documents_external_id_unique',
  'convay_entity_records_pkey',
  'convay_governance_body_name_type_unique_ci',
  'convay_unique_ballot_voter_session',
  'convay_vote_unique_meeting_ballot'
 ]::text[] then raise exception 'TEN-03 unexpected global uniqueness inventory: %',unique_names; end if;
 if exists(select 1 from pg_index i where i.indrelid='public.convay_entity_records'::regclass
   and i.indisunique and (not i.indisvalid or not i.indisready)) then
   raise exception 'TEN-03 invalid global unique index';
 end if;
end $pre$;

alter table public.convay_entity_records
  add column registry_namespace text generated always as
   (case when tenant_id is null then 'legacy' else 'tenant:'||tenant_id::text end) stored not null;

alter table public.convay_entity_records drop constraint convay_entity_records_pkey;
alter table public.convay_entity_records add constraint convay_entity_records_pkey
  primary key(registry_namespace,entity_key,record_id);

drop index public.convay_document_ack_user_unique;
create unique index convay_document_ack_user_unique on public.convay_entity_records
  (registry_namespace,(payload->>'document_id'),(payload->>'acknowledged_user_id'),coalesce(payload->>'version_id',''))
  where entity_key='bms.doc.acknowledgements';

drop index public.convay_documents_external_id_unique;
create unique index convay_documents_external_id_unique on public.convay_entity_records
  (registry_namespace,(payload->>'doc_id'))
  where entity_key='bms.documents' and nullif(btrim(payload->>'doc_id'),'') is not null;

drop index public.convay_governance_body_name_type_unique_ci;
create unique index convay_governance_body_name_type_unique_ci on public.convay_entity_records
  (registry_namespace,lower(btrim(payload->>'body_name')),lower(btrim(payload->>'body_type')))
  where entity_key='bms.govbodies' and nullif(btrim(payload->>'body_name'),'') is not null
     and nullif(btrim(payload->>'body_type'),'') is not null;

drop index public.convay_unique_ballot_voter_session;
create unique index convay_unique_ballot_voter_session on public.convay_entity_records
  (registry_namespace,(payload->>'meeting_id'),(payload->>'ballot_session_id'),(payload->>'voter_id'))
  where entity_key='bms.votes' and nullif(btrim(payload->>'voter_id'),'') is not null
     and nullif(btrim(payload->>'ballot_session_id'),'') is not null;

drop index public.convay_vote_unique_meeting_ballot;
create unique index convay_vote_unique_meeting_ballot on public.convay_entity_records
  (registry_namespace,(payload->>'meeting_id'),(payload->>'vote_id'))
  where entity_key='bms.votes' and nullif(btrim(payload->>'meeting_id'),'') is not null
     and nullif(btrim(payload->>'vote_id'),'') is not null;
