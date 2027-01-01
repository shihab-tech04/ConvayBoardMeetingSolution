do $matrix$
declare a uuid:='ccccdddd-cccc-4ccc-8ccc-cccccccccccc'; b uuid:='ddddcccc-dddd-4ddd-8ddd-dddddddddddd';
 ua uuid:='36363636-3636-4363-8363-363636363636'; ub uuid:='46464646-4646-4464-8464-464646464646'; uc uuid:='56565656-5656-4565-8565-565656565656';
 pol uuid:='60000000-0000-4000-8000-000000000001'; id uuid; id2 uuid; room text; got jsonb; cmd jsonb;
 leader text:='cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||ua::text,'UTF8')),'hex'),1,40);
 attendee text:='cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||ub::text,'UTF8')),'hex'),1,40);
 role_name text; purged integer;
begin
 foreach role_name in array array['anon','authenticated','service_role'] loop
   if has_table_privilege(role_name,'convay_private.caption_capture_policies','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege(role_name,'convay_private.caption_capture_jobs','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege(role_name,'convay_private.caption_consent_events','SELECT,INSERT,UPDATE,DELETE')
   then raise exception 'Caption facts exposed';end if;
 end loop;
 if not has_function_privilege('authenticated','public.convay_caption_context(uuid,text,text)','EXECUTE')
  or not has_function_privilege('authenticated','public.convay_caption_prepare(uuid,text,text,text,text)','EXECUTE')
  or not has_function_privilege('authenticated','public.convay_caption_request(uuid,text,boolean)','EXECUTE')
  or has_function_privilege('anon','public.convay_caption_context(uuid,text,text)','EXECUTE')
  or has_function_privilege('service_role','public.convay_caption_prepare(uuid,text,text,text,text)','EXECUTE')
  or has_function_privilege('authenticated','public.convay_caption_pending(integer)','EXECUTE')
  or has_function_privilege('authenticated','public.convay_caption_bind_dispatch(uuid,text,text,text,text)','EXECUTE')
  or has_function_privilege('authenticated','public.convay_caption_purge_expired(integer)','EXECUTE')
  or not has_function_privilege('service_role','public.convay_caption_pending(integer)','EXECUTE')
  or not has_function_privilege('service_role','public.convay_caption_claim_dispatch(uuid,text,text,text,text[])','EXECUTE')
  or not has_function_privilege('service_role','public.convay_caption_close_dispatch(uuid,text,text,text)','EXECUTE')
  then raise exception 'Caption provisioning ACL mismatch';end if;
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
 got:=public.convay_caption_context(a,'MTG-PROVISION-1','SES-PROVISION-1');
 if got is distinct from '{"available":false}'::jsonb then raise exception 'Unconfigured policy invented';end if;
 begin perform public.convay_caption_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','fiction','bn');raise exception 'Unentitled prepare';exception when insufficient_privilege then null;end;
 insert into convay_private.caption_capture_policies(policy_id,tenant_id,policy_revision,consent_notice,entitlement_reference,valid_from,entitlement_until,max_capture_seconds,retention_seconds,max_open_jobs)
 values(pol,a,'synthetic-v1','Actual fixture notice','private-fixture-reference',now()-interval '1 minute',now()+interval '30 minutes',600,3600,1);
 begin update convay_private.caption_capture_policies set consent_notice='Different notice' where policy_id=pol;raise exception 'Policy was rewritten';exception when insufficient_privilege then null;end;
 got:=public.convay_caption_context(a,'MTG-PROVISION-1','SES-PROVISION-1');
 if got->>'available'<>'true' or got->>'consentNotice'<>'Actual fixture notice' or got->>'canManage'<>'true' or got ? 'entitlementReference' or got->>'captureId' is not null then raise exception 'Policy context incorrect';end if;
 perform set_config('request.jwt.claim.sub',uc::text,true);
 begin perform public.convay_caption_context(a,'MTG-PROVISION-1','SES-PROVISION-1');raise exception 'Foreign policy leaked';exception when insufficient_privilege then null;end;
 insert into convay_private.tenant_memberships values(a,uc,'active',null);
 begin perform public.convay_caption_context(a,'MTG-PROVISION-1','SES-PROVISION-1');raise exception 'Uninvited policy leaked';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub',ub::text,true);
 begin perform public.convay_caption_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','synthetic-v1','bn');raise exception 'Observer prepared';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub',ua::text,true);
 begin perform public.convay_caption_prepare(a,'MTG-PROVISION-1','SES-PROVISION-2','synthetic-v1','bn');raise exception 'Wrong session accepted';exception when serialization_failure then null;end;
 begin perform public.convay_caption_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','stale','bn');raise exception 'Stale revision accepted';exception when insufficient_privilege then null;end;
 begin perform public.convay_caption_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','synthetic-v1','xx');raise exception 'Unknown language accepted';exception when invalid_parameter_value then null;end;
 got:=public.convay_caption_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','synthetic-v1','bn');id:=(got->>'captureId')::uuid;
 if id is null or got->>'requested'<>'false' or got->>'language'<>'bn' then raise exception 'Prepare should not start';end if;
 select room_name into room from convay_private.caption_capture_jobs where capture_id=id;
 if room is distinct from 'cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:tenant:'||a::text||':record-provision-1','UTF8')),'hex'),1,40)
   then raise exception 'Room not derived from exact scoped row';end if;
 got:=public.convay_caption_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','synthetic-v1','bn');
 if got->>'captureId'<>id::text then raise exception 'Prepare retry minted duplicate';end if;
 begin perform public.convay_caption_prepare(a,'MTG-PROVISION-1','SES-PROVISION-1','synthetic-v1','en');raise exception 'Changed language accepted';exception when insufficient_privilege then null;end;
 begin perform public.convay_caption_prepare(a,'MTG-PROVISION-2','SES-PROVISION-2','synthetic-v1','bn');raise exception 'Quota exceeded';exception when insufficient_privilege then null;end;
 if exists(select 1 from jsonb_array_elements(public.convay_caption_pending(32)) e where e->>'captureId'=id::text) then raise exception 'Prepared job dispatched';end if;
 perform set_config('request.jwt.claim.sub',ub::text,true);
 got:=public.convay_caption_context(a,'MTG-PROVISION-1','SES-PROVISION-1');
 if got->>'captureId'<>id::text or got->>'canManage'<>'false' or got->>'consented'<>'false' then raise exception 'Participant context failed';end if;
 begin perform public.convay_caption_request(id,'synthetic-v1',true);raise exception 'Observer started';exception when insufficient_privilege then null;end;
 perform public.convay_set_caption_consent(id,'synthetic-v1',true,false);
 perform set_config('request.jwt.claim.sub',ua::text,true);
 got:=public.convay_caption_context(a,'MTG-PROVISION-1','SES-PROVISION-1');
 if got->>'consented'<>'false' then raise exception 'Other participant consent leaked';end if;
 perform public.convay_caption_request(id,'synthetic-v1',true);
 if not exists(select 1 from jsonb_array_elements(public.convay_caption_pending(32)) e where e->>'captureId'=id::text and e->>'action'='dispatch') then raise exception 'Requested job not dispatchable';end if;
 if exists(select 1 from jsonb_array_elements(public.convay_caption_pending(32)) e where e->>'captureId'=id::text) then raise exception 'Repeated polling duplicated command';end if;
 begin perform public.convay_caption_claim_dispatch(id,room,'SES-PROVISION-1','bn',array[leader,attendee]);raise exception 'Request substituted for consent';exception when no_data_found then null;end;
 perform public.convay_set_caption_consent(id,'synthetic-v1',true,true);
 got:=public.convay_caption_claim_dispatch(id,room,'SES-PROVISION-1','bn',array[leader,attendee]);
 if got->>'dispatchAllowed'<>'true' or got->>'jobId' is not null then raise exception 'Provider ID invented or claim not granted';end if;
 got:=public.convay_caption_claim_dispatch(id,room,'SES-PROVISION-1','bn',array[leader,attendee]);
 if got->>'dispatchAllowed'<>'false' then raise exception 'Provider dispatch retried blindly';end if;
 cmd:=jsonb_build_object('action','authorize','captureId',id,'roomName',room,'sessionId','SES-PROVISION-1','language','bn','jobId','actual-job-1');
 begin perform public.convay_caption_control(cmd,array[leader,attendee],false);raise exception 'Unbound job processed';exception when insufficient_privilege then null;end;
 begin perform public.convay_caption_bind_dispatch(id,room,'WRONG','actual-dispatch-1','actual-job-1');raise exception 'Wrong provider scope bound';exception when insufficient_privilege then null;end;
 got:=public.convay_caption_bind_dispatch(id,room,'SES-PROVISION-1','actual-dispatch-1',null);
 if got->>'jobId' is not null then raise exception 'Dispatch ACK treated as assigned job';end if;
 perform public.convay_caption_bind_dispatch(id,room,'SES-PROVISION-1','actual-dispatch-1','actual-job-1');
 begin perform public.convay_caption_bind_dispatch(id,room,'SES-PROVISION-1','wrong-dispatch','actual-job-1');raise exception 'Foreign dispatch bound';exception when insufficient_privilege then null;end;
 begin perform public.convay_caption_bind_dispatch(id,room,'SES-PROVISION-1','actual-dispatch-1','other-job');raise exception 'Changed provider job bound';exception when insufficient_privilege then null;end;
 got:=public.convay_caption_control(cmd,array[leader,attendee],false);
 if got->>'allowed'<>'true' or (got->>'leaseSeconds')::float8 not between 0.001 and 5 then raise exception 'Exact provider job not authorized';end if;
 perform public.convay_caption_request(id,'synthetic-v1',false);
 if not exists(select 1 from jsonb_array_elements(public.convay_caption_pending(32)) e where e->>'captureId'=id::text and e->>'action'='stop') then raise exception 'Unresolved dispatch cleanup forgotten';end if;
 begin perform public.convay_caption_request(id,'synthetic-v1',true);raise exception 'Stopped job restarted';exception when insufficient_privilege then null;end;
 begin perform public.convay_caption_prepare(a,'MTG-PROVISION-2','SES-PROVISION-2','synthetic-v1','bn');raise exception 'Unresolved dispatch released quota';exception when insufficient_privilege then null;end;
 begin perform public.convay_caption_close_dispatch(id,room,'SES-PROVISION-1','wrong-dispatch');raise exception 'Wrong provider closed';exception when insufficient_privilege then null;end;
 got:=public.convay_caption_close_dispatch(id,room,'SES-PROVISION-1','actual-dispatch-1');
 if got->>'closed'<>'true' then raise exception 'Exact close receipt absent';end if;
 got:=public.convay_caption_prepare(a,'MTG-PROVISION-2','SES-PROVISION-2','synthetic-v1','en');id2:=(got->>'captureId')::uuid;
 if id2 is null or id2=id then raise exception 'Terminal provider receipt did not release capacity';end if;
 perform public.convay_set_caption_consent(id2,'synthetic-v1',true,true);
 perform public.convay_caption_request(id2,'synthetic-v1',true);
 update convay_private.caption_capture_policies set revoked_at=clock_timestamp() where policy_id=pol;
 got:=public.convay_caption_context(a,'MTG-PROVISION-2','SES-PROVISION-2');
 if got is distinct from '{"available":false}'::jsonb then raise exception 'Revoked policy remained available';end if;
 begin perform public.convay_caption_request(id2,'synthetic-v1',true);raise exception 'Revoked policy started';exception when insufficient_privilege then null;end;
 if exists(select 1 from jsonb_array_elements(public.convay_caption_pending(32)) e where e->>'captureId'=id2::text and e->>'action'='dispatch') then raise exception 'Revoked policy queued dispatch';end if;
 begin update convay_private.caption_capture_policies set revoked_at=null where policy_id=pol;raise exception 'Revoked policy reused';exception when insufficient_privilege then null;end;
 perform public.convay_set_caption_consent(id2,null,false,false);
 perform public.convay_set_caption_consent(id2,null,false,false);
 if (select count(*) from convay_private.caption_consent_events where capture_id=id2 and participant_id=ua)<>2
    or not exists(select 1 from convay_private.caption_consent_events where capture_id=id2 and participant_id=ua and consented and can_receive)
    or not exists(select 1 from convay_private.caption_consent_events where capture_id=id2 and participant_id=ua and not consented and not can_receive)
    then raise exception 'Historical consent/receive and withdrawal not preserved';end if;
 insert into convay_private.caption_final_segments(capture_id,segment_id,speaker_identity,track_sid,text_content,retention_until) values
 (id,'90000000-0000-4000-8000-000000000001',leader,'TR_fixture','Expired fixture',clock_timestamp()-interval '1 second'),
 (id,'90000000-0000-4000-8000-000000000002',leader,'TR_fixture','Held fixture',clock_timestamp()+interval '1 day');
 purged:=public.convay_caption_purge_expired(1);
 if purged<>1 or exists(select 1 from convay_private.caption_final_segments where capture_id=id and segment_id='90000000-0000-4000-8000-000000000001')
   or not exists(select 1 from convay_private.caption_final_segments where capture_id=id and segment_id='90000000-0000-4000-8000-000000000002')
   then raise exception 'Bounded retention purge mismatched';end if;
 raise notice 'CAPTION_PROVISIONING_SQL_PASS: immutable policy, exact leader/session/room/language, consent audit, durable provider dispatch and job binding, quota, cleanup, retention';
end $matrix$;
