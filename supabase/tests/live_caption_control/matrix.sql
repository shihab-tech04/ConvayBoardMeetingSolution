-- Isolated synthetic fixtures only, not provider or signed host acceptance.
create or replace function convay_private.has_permission(permission_code text) returns boolean
language sql stable as $$select exists(select 1 from public.user_profiles where user_id=auth.uid() and account_status='active') and permission_code in ('mtg_view','mtg_join','mtg_attendance','mtg_start')$$;
do $test$
declare a uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; ua uuid:='11111111-1111-4111-8111-111111111111'; ub uuid:='22222222-2222-4222-8222-222222222222';
i uuid:='10000000-0000-4000-8000-000000000001'; seg uuid:='20000000-0000-4000-8000-000000000001';
room text:='cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:tenant:'||a::text||':record-A','UTF8')),'hex'),1,40);
sp text:='cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||ua::text,'UTF8')),'hex'),1,40);
rec text:='cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||ub::text,'UTF8')),'hex'),1,40);
cmd jsonb; result jsonb; role_name text;
begin
foreach role_name in array array['anon','authenticated','service_role'] loop
 if has_table_privilege(role_name,'convay_private.caption_final_segments','SELECT,INSERT,UPDATE,DELETE') then raise exception 'Transcript table exposed';end if;
end loop;
if has_function_privilege('anon','public.convay_caption_control(jsonb,text[],boolean)','EXECUTE') or has_function_privilege('authenticated','public.convay_caption_control(jsonb,text[],boolean)','EXECUTE') or not has_function_privilege('service_role','public.convay_caption_control(jsonb,text[],boolean)','EXECUTE') then raise exception 'Incorrect RPC ACL';end if;
insert into public.user_profiles values(ua,'Test leader','active','member'),(ub,'Test attendee','active','member');
insert into convay_private.tenants values(a,'active');
insert into convay_private.tenant_memberships values(a,ua,'active',null),(a,ub,'active',null);
insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by) values
('bms.meetings','record-A',a,'{"id":"record-A","meeting_id":"MTG-SHARED","mode":"Virtual","approval_status":"In Progress"}',ua),
('bms.liveSessions','SES-A',a,'{"id":"SES-A","meeting_id":"MTG-SHARED","session_status":"active"}',ua),
('bms.meetingParticipantLinks','link-A',a,jsonb_build_object('meeting_id','MTG-SHARED','user_id',ua::text),ua),
('bms.meetingParticipantLinks','link-B',a,jsonb_build_object('meeting_id','MTG-SHARED','user_id',ub::text),ua);
insert into convay_private.caption_capture_jobs(capture_id,tenant_id,meeting_id,session_id,room_name,language,job_id,leader_id,consent_policy_revision,provider_entitlement_until,expires_at,retention_until)
values(i,a,'MTG-SHARED','SES-A',room,'bn','job-1',ua,'test-policy-v1',now()+interval '15 minutes',now()+interval '10 minutes',now()+interval '1 day');
cmd:=jsonb_build_object('action','authorize','captureId',i,'roomName',room,'sessionId','SES-A','language','bn','jobId','job-1');
begin perform public.convay_caption_control(cmd,array[sp,rec],false);raise exception 'Disabled job authorized';exception when insufficient_privilege then null;end;
update convay_private.caption_capture_jobs set enabled=true where capture_id=i;
insert into convay_private.caption_capture_consents values(i,ua,'test-policy-v1',now()-interval '1 minute',now()+interval '10 minutes',null,true);
begin perform public.convay_caption_control(cmd,array[sp,rec],false);raise exception 'Missing affirmative consent accepted';exception when no_data_found then null;end;
insert into convay_private.caption_capture_consents values(i,ub,'test-policy-v1',now()-interval '1 minute',now()+interval '10 minutes',null,false);
result:=public.convay_caption_control(cmd,array[sp,rec],false);
if result->>'allowed'<>'true' or (result->>'leaseSeconds')::float8 not between 0.001 and 5.0 then raise exception 'Lease invalid';end if;
begin perform public.convay_caption_control(cmd||'{"jobId":"wrong"}',array[sp,rec],false);raise exception 'Wrong job accepted';exception when insufficient_privilege then null;end;
begin perform public.convay_caption_control(cmd||'{"sessionId":"old"}',array[sp,rec],false);raise exception 'Wrong session accepted';exception when insufficient_privilege then null;end;
cmd:=cmd||jsonb_build_object('action','append-final','speakerIdentity',sp,'trackSid','TR_TEST','segmentId',seg,'text','পরীক্ষা');
begin perform public.convay_caption_control(cmd,array[sp,rec],false);raise exception 'Unverified track persisted';exception when insufficient_privilege then null;end;
result:=public.convay_caption_control(cmd,array[sp,rec],true);
if result->>'persisted'<>'true' or result->'recipientIdentities' is distinct from jsonb_build_array(sp) then raise exception 'Receipt or recipient incorrect';end if;
perform public.convay_caption_control(cmd,array[sp,rec],true);
if (select count(*) from convay_private.caption_final_segments)<>1 then raise exception 'Duplicate text persisted';end if;
begin perform public.convay_caption_control(cmd||'{"text":"changed"}',array[sp,rec],true);raise exception 'Changed replay accepted';exception when insufficient_privilege then null;end;
update convay_private.caption_capture_consents set revoked_at=now() where capture_id=i and participant_id=ub;
begin perform public.convay_caption_control(cmd,array[sp,rec],true);raise exception 'Consent revocation ignored';exception when insufficient_privilege then null;end;
update convay_private.caption_capture_consents set revoked_at=null where capture_id=i and participant_id=ub;
update convay_private.tenant_memberships set revoked_at=now(),membership_state='revoked' where tenant_id=a and user_id=ub;
begin perform public.convay_caption_control(cmd,array[sp,rec],true);raise exception 'Membership revocation ignored';exception when insufficient_privilege then null;end;
update convay_private.caption_capture_jobs set enabled=false where capture_id=i;
begin perform public.convay_caption_control(cmd,array[sp],true);raise exception 'Stopped capture ignored';exception when insufficient_privilege then null;end;
raise notice 'CAPTION_CONTROL_SQL_PASS: service ACL, exact room/job/session, explicit affirmative consent, provider track proof, private segment, idempotent replay, recipient filtering, revocation and stopped job';
end $test$;
