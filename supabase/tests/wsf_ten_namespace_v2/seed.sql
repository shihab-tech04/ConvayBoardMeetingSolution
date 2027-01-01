-- Run after baseline bootstrap/foundation under the matrix transaction.
insert into convay_private.tenants(id,display_name,lifecycle_state) values
 ('55555555-5555-4555-8555-555555555555','Tenant A','active'),
 ('66666666-6666-4666-8666-666666666666','Tenant B','active');
-- Original meeting fixture intentionally remains legacy, and four more legacy
-- rows represent the actual uniqueness shapes. Do not invent ownership.
insert into public.convay_entity_records(entity_key,record_id,payload,tenant_id) values
 ('bms.documents','shared-doc','{"id":"shared-doc","doc_id":"DOC-1"}',null),
 ('bms.doc.acknowledgements','shared-ack','{"id":"shared-ack","document_id":"DOC-1","acknowledged_user_id":"USER-1","version_id":"V1"}',null),
 ('bms.votes','shared-vote','{"id":"shared-vote","meeting_id":"MTG-1","ballot_session_id":"SESSION-1","voter_id":"VOTER-1","vote_id":"VOTE-1"}',null),
 ('bms.govbodies','shared-body','{"id":"shared-body","body_name":" Board A ","body_type":"Board"}',null),
 ('bms.meetings','owner-a-meeting','{"id":"owner-a-meeting","status":"Draft"}','55555555-5555-4555-8555-555555555555'),
 ('bms.meetings','owner-b-meeting','{"id":"owner-b-meeting","status":"Draft"}','66666666-6666-4666-8666-666666666666');
create temporary table snapshot_legacy_namespace as select * from public.convay_entity_records;
do $pre$
declare denied boolean:=false;
begin
 -- These are currently global and reject a different tenant.
 begin
  insert into public.convay_entity_records(entity_key,record_id,payload,tenant_id)
   values('bms.govbodies','new-body','{"id":"new-body","body_name":"board a","body_type":" BOARD "}','55555555-5555-4555-8555-555555555555');
 exception when unique_violation then denied:=true; end;
 if not denied then raise exception 'Existing global governance unique index not reproduced'; end if;
 denied:=false;
 begin
  insert into public.convay_entity_records(entity_key,record_id,payload,tenant_id)
  values('bms.meetings','fixture-meeting-1','{"id":"fixture-meeting-1"}','55555555-5555-4555-8555-555555555555');
 exception when unique_violation then denied:=true; end;
 if not denied then raise exception 'Existing global primary key collision not reproduced'; end if;
 raise notice 'PRE: collision across namespaces reproduced';
end $pre$;
