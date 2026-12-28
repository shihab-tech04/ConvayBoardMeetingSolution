-- Disposable fixture: create a real legacy receipt before the staged SQL is applied.
insert into public.user_profiles values ('44444444-4444-4444-8444-444444444444','Legacy Before','active','user');
insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by) values
 ('bms.meetings','MTG-BEFORE',null,'{"id":"MTG-BEFORE","meeting_id":"MTG-BEFORE","mode":"Virtual","approval_status":"In Progress"}','44444444-4444-4444-8444-444444444444');
insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload) values
 ('bms.liveSessions','SES-BEFORE',null,jsonb_build_object('id','SES-BEFORE','meeting_id','MTG-BEFORE','session_status','active','started_at',clock_timestamp())),
 ('bms.meetingParticipantLinks','link-before',null,'{"meeting_id":"MTG-BEFORE","user_id":"44444444-4444-4444-8444-444444444444","participant_type":"Member","quorum_eligible":true}'),
 ('bms.quorumrules','rule-before',null,'{"meeting_id":"MTG-BEFORE","status":"Active","minimum_members_count":"1"}');
update convay_private.live_attendance_release_gate set enabled=true where singleton=true;
create table public.fixture_legacy_receipt(receipt jsonb not null);
insert into public.fixture_legacy_receipt(receipt)
 select public.convay_commit_live_attendance('44444444-4444-4444-8444-444444444444','MTG-BEFORE',
   '44444444-4444-4444-8444-444444444444','Present',0,'legacy_before_request_01',true,'Online');

create table public.fixture_legacy_readback(receipt jsonb not null);
insert into public.fixture_legacy_readback select public.convay_read_live_attendance('44444444-4444-4444-8444-444444444444','MTG-BEFORE','44444444-4444-4444-8444-444444444444');
