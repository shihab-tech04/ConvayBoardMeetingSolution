-- Isolated synthetic identities, not actual provider evidence.
create or replace function convay_private.has_permission(permission_code text) returns boolean language sql stable as
$$select exists(select 1 from public.user_profiles where user_id=auth.uid() and account_status='active') and permission_code in ('mtg_view','mtg_join','mtg_attendance','mtg_start')$$;
do $matrix$
declare a uuid:='cccccccc-cccc-4ccc-8ccc-cccccccccccc'; b uuid:='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  ua uuid:='33333333-3333-4333-8333-333333333333'; ub uuid:='44444444-4444-4444-8444-444444444444'; uc uuid:='55555555-5555-4555-8555-555555555555';
  i uuid:='30000000-0000-4000-8000-000000000001'; pol uuid:='30000000-0000-4000-8000-000000000002';
  room text:='cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:tenant:'||a::text||':record-C','UTF8')),'hex'),1,40);
  leader text:='cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||ua::text,'UTF8')),'hex'),1,40);
  attendee text:='cv-user-'||substr(encode(sha256(convert_to('convay-livekit-v1:user:'||ub::text,'UTF8')),'hex'),1,40);
  object_key text:='tenant/'||a::text||'/'||room||'/'||i::text||'.mp4';
  got jsonb; role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(role_name,'convay_private.recording_capture_jobs','SELECT,INSERT,UPDATE,DELETE')
      or has_table_privilege(role_name,'convay_private.recording_capture_consents','SELECT,INSERT,UPDATE,DELETE') then raise exception 'Capture table exposed';end if;
  end loop;
  if has_function_privilege('anon','public.convay_set_recording_consent(uuid,text,boolean)','EXECUTE')
    or has_function_privilege('service_role','public.convay_set_recording_consent(uuid,text,boolean)','EXECUTE')
    or not has_function_privilege('authenticated','public.convay_set_recording_consent(uuid,text,boolean)','EXECUTE')
    or has_function_privilege('authenticated','public.convay_recording_authorize(uuid,text,text,text,text[])','EXECUTE')
    or has_function_privilege('anon','public.convay_recording_bind(uuid,text,text,text)','EXECUTE')
    or has_function_privilege('authenticated','public.convay_recording_observe(uuid,text,text,text,integer,boolean,text,text,bigint,boolean)','EXECUTE')
    or not has_function_privilege('service_role','public.convay_recording_authorize(uuid,text,text,text,text[])','EXECUTE')
    or not has_function_privilege('service_role','public.convay_recording_bind(uuid,text,text,text)','EXECUTE')
    or not has_function_privilege('service_role','public.convay_recording_observe(uuid,text,text,text,integer,boolean,text,text,bigint,boolean)','EXECUTE')
    then raise exception 'Control ACL invalid';end if;
  insert into public.user_profiles values(ua,'Leader C','active','member'),(ub,'Attendee C','active','member'),(uc,'Foreign D','active','member');
  insert into convay_private.tenants values(a,'active'),(b,'active');
  insert into convay_private.tenant_memberships(tenant_id,user_id,membership_state) values(a,ua,'active'),(a,ub,'active'),(b,uc,'active');
  insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by) values
    ('bms.meetings','record-C',a,'{"id":"record-C","meeting_id":"MTG-SHARED","mode":"Virtual","approval_status":"In Progress"}',ua),
    ('bms.liveSessions','SES-C',a,'{"id":"SES-C","meeting_id":"MTG-SHARED","session_status":"active"}',ua),
    ('bms.meetingParticipantLinks','link-C1',a,jsonb_build_object('meeting_id','MTG-SHARED','user_id',ua::text),ua),
    ('bms.meetingParticipantLinks','link-C2',a,jsonb_build_object('meeting_id','MTG-SHARED','user_id',ub::text),ua);
  insert into convay_private.recording_capture_policies(policy_id,tenant_id,policy_revision,consent_notice,entitlement_reference,valid_from,entitlement_until,max_capture_seconds,retention_seconds,max_open_jobs)
    values(pol,a,'policy-test-v1','Synthetic only','fixture entitlement',now()-interval '1 hour',now()+interval '10 minutes',300,86400,2);
  insert into convay_private.recording_capture_jobs(reservation_id,policy_id,tenant_id,meeting_id,session_id,room_name,leader_id,policy_revision,entitlement_until,expires_at,retention_until,prepared_at)
    values(i,pol,a,'MTG-SHARED','SES-C',room,ua,'policy-test-v1',now()+interval '10 minutes',now()+interval '5 minutes',now()+interval '1 day',now());
  begin perform public.convay_recording_authorize(i,room,'SES-C','start',array[leader,attendee]);raise exception 'Disabled job started';exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claim.sub',uc::text,true);
  begin perform public.convay_set_recording_consent(i,'policy-test-v1',true);raise exception 'Foreign consent';exception when insufficient_privilege then null;end;
  insert into convay_private.tenant_memberships(tenant_id,user_id,membership_state) values(a,uc,'active');
  begin perform public.convay_set_recording_consent(i,'policy-test-v1',true);raise exception 'Uninvited consent';exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claim.sub',ua::text,true);
  begin perform public.convay_set_recording_consent(i,'wrong-policy',true);raise exception 'Wrong policy consent';exception when insufficient_privilege then null;end;
  got:=public.convay_set_recording_consent(i,'policy-test-v1',true);
  if got->>'consented'<>'true' then raise exception 'Own consent not saved';end if;
  update convay_private.recording_capture_jobs set enabled=true where reservation_id=i;
  begin perform public.convay_recording_authorize(i,room,'SES-C','start',array[leader,attendee]);raise exception 'Missing consent started';exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claim.sub',ub::text,true);
  perform public.convay_set_recording_consent(i,'policy-test-v1',true);
  begin perform public.convay_recording_authorize(i,room,'WRONG','start',array[leader,attendee]);raise exception 'Wrong session started';exception when insufficient_privilege then null;end;
  begin perform public.convay_recording_authorize(i,room,'SES-C','start',array[attendee]);raise exception 'Missing leader started';exception when insufficient_privilege then null;end;
  begin perform public.convay_recording_authorize(i,room,'SES-C','start',array[leader,attendee,'guest']);raise exception 'Unknown provider identity started';exception when insufficient_privilege then null;end;
  got:=public.convay_recording_authorize(i,room,'SES-C','start',array[leader,attendee]);
  if got->>'dispatchAllowed'<>'true' or got->>'captureAllowed'<>'true' or got->>'state'<>'issued' or (got->>'leaseSeconds')::float8 not between 0.001 and 5 then raise exception 'Valid start lease missing';end if;
  got:=public.convay_recording_authorize(i,room,'SES-C','start',array[leader,attendee]);
  if got->>'dispatchAllowed'<>'false' then raise exception 'Replay issued';end if;
  got:=public.convay_recording_bind(i,room,'SES-C','EG_control');
  if got->>'state'<>'starting' or got->>'providerId'<>'EG_control' then raise exception 'Bind not verified';end if;
  begin perform public.convay_recording_bind(i,room,'SES-C','EG_wrong');raise exception 'Changed provider bound';exception when insufficient_privilege then null;end;
  got:=public.convay_recording_observe(i,room,'SES-C','EG_control',1,false,null,null,null,null);
  if got->>'state'<>'recording' then raise exception 'Actual provider state not recorded';end if;
  perform set_config('request.jwt.claim.sub',ub::text,true);
  update convay_private.tenant_memberships set membership_state='revoked',revoked_at=now() where tenant_id=a and user_id=ub;
  got:=public.convay_set_recording_consent(i,null,false);
  if got->>'consented'<>'false' then raise exception 'Former member withdrawal failed';end if;
  got:=public.convay_recording_authorize(i,room,'SES-C','reconcile',array[leader,attendee]);
  if got->>'captureAllowed'<>'false' or got->>'providerId'<>'EG_control' then raise exception 'Revocation did not request exact stop';end if;
  got:=public.convay_recording_authorize(i,room,'SES-C','stop',array[]::text[]);
  if got->>'dispatchAllowed'<>'false' or got->>'providerId'<>'EG_control' then raise exception 'Exact stop reservation missing';end if;
  got:=public.convay_recording_observe(i,room,'SES-C','EG_control',3,false,object_key,'video/mp4',100,false);
  if got->>'state'<>'processing' then raise exception 'Public object marked ready';end if;
  got:=public.convay_recording_observe(i,room,'SES-C','EG_control',3,false,object_key,'video/mp4',100,true);
  if got->>'state'<>'ready' then raise exception 'Private terminal proof missing';end if;
  raise notice 'RECORDING_CONTROL_SQL_PASS: service ACL, individual consent and withdrawal, tenant/invite/session/roster/leader denial, durable single start, exact bind and revocation cleanup, private storage receipt';
end $matrix$;
