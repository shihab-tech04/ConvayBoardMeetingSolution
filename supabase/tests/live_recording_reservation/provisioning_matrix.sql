-- Synthetic policy facts only; test real SQL ACL and authorization, no provider.
do $matrix$
declare a uuid:='ccccdddd-cccc-4ccc-8ccc-cccccccccccc'; b uuid:='ddddcccc-dddd-4ddd-8ddd-dddddddddddd';
 ua uuid:='36363636-3636-4363-8363-363636363636'; ub uuid:='46464646-4646-4464-8464-464646464646'; uc uuid:='56565656-5656-4565-8565-565656565656';
 pol uuid:='60000000-0000-4000-8000-000000000001'; id uuid; id2 uuid; room text; got jsonb;
 leader text:='cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||ua::text,'UTF8')),'hex'),1,40);
 attendee text:='cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||ub::text,'UTF8')),'hex'),1,40);
 role_name text;
begin
 foreach role_name in array array['anon','authenticated','service_role'] loop
   if has_table_privilege(role_name,'convay_private.recording_capture_policies','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege(role_name,'convay_private.recording_capture_jobs','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege(role_name,'convay_private.recording_consent_events','SELECT,INSERT,UPDATE,DELETE')
   then raise exception 'Recording facts exposed';end if;
 end loop;
 if not has_function_privilege('authenticated','public.convay_recording_context(uuid,text,text)','EXECUTE')
  or not has_function_privilege('authenticated','public.convay_recording_prepare(uuid,text,text,text)','EXECUTE')
  or not has_function_privilege('authenticated','public.convay_recording_request(uuid,text,boolean)','EXECUTE')
  or has_function_privilege('anon','public.convay_recording_context(uuid,text,text)','EXECUTE')
  or has_function_privilege('service_role','public.convay_recording_prepare(uuid,text,text,text)','EXECUTE')
  or has_function_privilege('authenticated','public.convay_recording_pending(integer)','EXECUTE')
  or not has_function_privilege('service_role','public.convay_recording_pending(integer)','EXECUTE') then raise exception 'Provisioning ACL mismatch';end if;
 insert into public.user_profiles values(ua,'Provision leader','active','member'),(ub,'Provision attendee','active','member'),(uc,'Foreign','active','member');
 insert into convay_private.tenants values(a,'active'),(b,'active');
 insert into convay_private.tenant_memberships values(a,ua,'active',null),(a,ub,'active',null),(b,uc,'active',null);
 insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by) values
 ('bms.meetings','record-provision-1',a,'{"id":"record-provision-1","meeting_id":"MTG-PROVISION-1","mode":"Virtual","approval_status":"In Progress"}',ua),
 ('bms.meetings','record-provision-2',a,'{"id":"record-provision-2","meeting_id":"MTG-PROVISION-2","mode":"Virtual","approval_status":"In Progress"}',ua),
 ('bms.liveSessions','SES-PROVISION-1',a,'{"id":"SES-PROVISION-1","meeting_id":"MTG-PROVISION-1","session_status":"active"}',ua),
 ('bms.liveSessions','SES-PROVISION-2',a,'{"id":"SES-PROVISION-2","meeting_id":"MTG-PROVISION-2","session_status":"active"}',ua),
 ('bms.meetingParticipantLinks','provision-link1',a,jsonb_build_object('meeting_id','MTG-PROVISION-1','user_id',ua::text),ua),
 ('bms.meetingParticipantLinks','provision-link2',a,jsonb_build_object('meeting_id','MTG-PROVISION-1','user_id',ub::text),ua),
 ('bms.meetingParticipantLinks','provision-link3',a,jsonb_build_object('meeting_id','MTG-PROVISION-2','user_id',ua::text),ua);
 perform set_config('request.jwt.claim.sub',ua::text,true);
 got:=public.convay_recording_context(a,'MTG-PROVISION-1','SES-PROVISION-1');
 if got is distinct from '{"available":false}'::jsonb then raise exception 'Unconfigured policy invented';end if;
 begin perform public.convay_recording_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','fiction');raise exception 'Unentitled prepare';exception when insufficient_privilege then null;end;
 insert into convay_private.recording_capture_policies(policy_id,tenant_id,policy_revision,consent_notice,entitlement_reference,valid_from,entitlement_until,max_capture_seconds,retention_seconds,max_open_jobs)
 values(pol,a,'synthetic-v1','Actual fixture notice','private-fixture-reference',now()-interval '1 minute',now()+interval '30 minutes',600,3600,1);
 begin update convay_private.recording_capture_policies set consent_notice='Different notice' where policy_id=pol;raise exception 'Policy was rewritten';exception when insufficient_privilege then null;end;
 got:=public.convay_recording_context(a,'MTG-PROVISION-1','SES-PROVISION-1');
 if got->>'available'<>'true' or got->>'consentNotice'<>'Actual fixture notice' or got->>'canManage'<>'true' or got ? 'entitlementReference' or got->>'reservationId' is not null then raise exception 'Policy context incorrect';end if;
 perform set_config('request.jwt.claim.sub',uc::text,true);
 begin perform public.convay_recording_context(a,'MTG-PROVISION-1','SES-PROVISION-1');raise exception 'Foreign policy leaked';exception when insufficient_privilege then null;end;
 insert into convay_private.tenant_memberships values(a,uc,'active',null);
 begin perform public.convay_recording_context(a,'MTG-PROVISION-1','SES-PROVISION-1');raise exception 'Uninvited policy leaked';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub',ub::text,true);
 begin perform public.convay_recording_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','synthetic-v1');raise exception 'Observer prepared';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub',ua::text,true);
 begin perform public.convay_recording_prepare(a,'MTG-PROVISION-1','SES-PROVISION-2','synthetic-v1');raise exception 'Wrong session accepted';exception when serialization_failure then null;end;
 begin perform public.convay_recording_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','stale');raise exception 'Stale revision accepted';exception when insufficient_privilege then null;end;
 got:=public.convay_recording_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','synthetic-v1');id:=(got->>'reservationId')::uuid;
 if id is null or got->>'requested'<>'false' then raise exception 'Prepare should not start';end if;
 select room_name into room from convay_private.recording_capture_jobs where reservation_id=id;
 if room is distinct from 'cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:tenant:'||a::text||':record-provision-1','UTF8')),'hex'),1,40)
   then raise exception 'Room not derived from exact scoped row';end if;
 got:=public.convay_recording_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','synthetic-v1');
 if got->>'reservationId'<>id::text then raise exception 'Prepare retry minted duplicate';end if;
 begin perform public.convay_recording_prepare(a,'MTG-PROVISION-2','SES-PROVISION-2','synthetic-v1');raise exception 'Quota exceeded';exception when insufficient_privilege then null;end;
 if exists(select 1 from jsonb_array_elements(public.convay_recording_pending(32)) e where e->>'reservationId'=id::text) then raise exception 'Prepared job dispatched';end if;
 perform set_config('request.jwt.claim.sub',ub::text,true);
 got:=public.convay_recording_context(a,'MTG-PROVISION-1','SES-PROVISION-1');
 if got->>'reservationId'<>id::text or got->>'canManage'<>'false' or got->>'consented'<>'false' then raise exception 'Participant context failed';end if;
 begin perform public.convay_recording_request(id,'synthetic-v1',true);raise exception 'Observer started';exception when insufficient_privilege then null;end;
 perform public.convay_set_recording_consent(id,'synthetic-v1',true);
 perform set_config('request.jwt.claim.sub',ua::text,true);
 got:=public.convay_recording_context(a,'MTG-PROVISION-1','SES-PROVISION-1');
 if got->>'consented'<>'false' then raise exception 'Other participant consent leaked';end if;
 perform public.convay_recording_request(id,'synthetic-v1',true);
 if not exists(select 1 from jsonb_array_elements(public.convay_recording_pending(32)) e where e->>'reservationId'=id::text and e->>'action'='start') then raise exception 'Requested job not dispatchable';end if;
 if exists(select 1 from jsonb_array_elements(public.convay_recording_pending(32)) e where e->>'reservationId'=id::text) then raise exception 'Repeated polling duplicated scheduled command';end if;
 begin perform public.convay_recording_authorize(id,room,'SES-PROVISION-1','start',array[leader,attendee]);raise exception 'Request substituted for consent';exception when insufficient_privilege then null;end;
 perform public.convay_set_recording_consent(id,'synthetic-v1',true);
 got:=public.convay_recording_authorize(id,room,'SES-PROVISION-1','start',array[leader,attendee]);
 if got->>'dispatchAllowed'<>'true' then raise exception 'Valid consent start not reserved';end if;
 update convay_private.recording_capture_jobs set dispatch_after=clock_timestamp()-interval '1 second' where reservation_id=id;
 if not exists(select 1 from jsonb_array_elements(public.convay_recording_pending(32)) e where e->>'reservationId'=id::text and e->>'action'='reconcile') then raise exception 'Issued reservation retried blindly';end if;
 perform public.convay_recording_request(id,'synthetic-v1',false);
 if not exists(select 1 from jsonb_array_elements(public.convay_recording_pending(32)) e where e->>'reservationId'=id::text and e->>'action'='stop') then raise exception 'Unresolved start cleanup forgotten';end if;
 begin perform public.convay_recording_request(id,'synthetic-v1',true);raise exception 'Stopped job restarted';exception when insufficient_privilege then null;end;
 begin perform public.convay_recording_prepare(a,'MTG-PROVISION-2','SES-PROVISION-2','synthetic-v1');raise exception 'Unresolved start released quota';exception when insufficient_privilege then null;end;
 perform public.convay_recording_bind(id,room,'SES-PROVISION-1','EG_provision');
 perform public.convay_recording_observe(id,room,'SES-PROVISION-1','EG_provision',4,false,null,null,null,null);
 got:=public.convay_recording_prepare(a,'MTG-PROVISION-2','SES-PROVISION-2','synthetic-v1');id2:=(got->>'reservationId')::uuid;
 if id2 is null or id2=id then raise exception 'Terminal provider receipt did not release capacity';end if;
 perform public.convay_set_recording_consent(id2,'synthetic-v1',true);
 perform public.convay_recording_request(id2,'synthetic-v1',true);
 update convay_private.recording_capture_policies set revoked_at=clock_timestamp() where policy_id=pol;
 got:=public.convay_recording_context(a,'MTG-PROVISION-2','SES-PROVISION-2');
 if got is distinct from '{"available":false}'::jsonb then raise exception 'Revoked policy remained available';end if;
 begin perform public.convay_recording_request(id2,'synthetic-v1',true);raise exception 'Revoked policy started';exception when insufficient_privilege then null;end;
 if exists(select 1 from jsonb_array_elements(public.convay_recording_pending(32)) e where e->>'reservationId'=id2::text and e->>'action'='start') then raise exception 'Revoked policy queued start';end if;
 begin update convay_private.recording_capture_policies set revoked_at=null where policy_id=pol;raise exception 'Revoked policy reused';exception when insufficient_privilege then null;end;
 perform public.convay_set_recording_consent(id2,null,false);
 perform public.convay_set_recording_consent(id2,null,false);
 if (select count(*) from convay_private.recording_consent_events where reservation_id=id2 and participant_id=ua)<>2
    or not exists(select 1 from convay_private.recording_consent_events where reservation_id=id2 and participant_id=ua and consented)
    or not exists(select 1 from convay_private.recording_consent_events where reservation_id=id2 and participant_id=ua and not consented)
    then raise exception 'Historical consent and withdrawal not preserved exactly';end if;
 raise notice 'RECORDING_PROVISIONING_SQL_PASS: immutable owner policy, exact leader/session/room, own context/consent, authorization/entitlement, quota, idempotency, durable pending commands, terminal release and revocation';
end $matrix$;
