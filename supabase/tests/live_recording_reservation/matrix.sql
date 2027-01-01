-- Disposable PostgreSQL test data; no provider, recording, or production data.
do $$
declare a uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; b uuid:='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  ua uuid:='11111111-1111-4111-8111-111111111111'; ub uuid:='22222222-2222-4222-8222-222222222222';
  i uuid:='10000000-0000-4000-8000-000000000001'; j uuid:='10000000-0000-4000-8000-000000000002'; k uuid:='10000000-0000-4000-8000-000000000003';
  ra text:='cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:tenant:'||a::text||':record-A','UTF8')),'hex'),1,40);
  rb text:='cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:tenant:'||b::text||':record-B','UTF8')),'hex'),1,40);
  rr text:='cv-room-'||substr(encode(sha256(convert_to('convay-livekit-v1:room:tenant:'||a::text||':record-A:SES-A-R2','UTF8')),'hex'),1,40);
  object_key text:='tenant/'||a::text||'/'||ra||'/'||i::text||'.mp4'; got jsonb; role_name text;
begin
  -- Independent SHA-256 reference values for the TypeScript room derivation.
  if ra <> 'cv-room-9d2991320dbe76da870eba2bfe03a16f5f61bffe' or rb <> 'cv-room-1b50c87ef8479e1673f69e4a614464c898849301' or rr <> 'cv-room-76ca739ea7129313035ee917b08f202825a4c778' then raise exception 'Room derivation drift';end if;
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(role_name,'convay_private.live_recording_reservations','SELECT,INSERT,UPDATE,DELETE')
      or has_function_privilege(role_name,'convay_private.claim_live_recording_start(uuid,uuid,text,text,text,uuid)','EXECUTE')
      or has_function_privilege(role_name,'convay_private.bind_live_recording_provider(uuid,text,text)','EXECUTE')
      or has_function_privilege(role_name,'convay_private.observe_live_recording_provider(uuid,text,text,integer,boolean,text,text,bigint,boolean)','EXECUTE') then
      raise exception 'Private staged recording access exposed to %',role_name;
    end if;
  end loop;
  if not (select relrowsecurity from pg_class where oid='convay_private.live_recording_reservations'::regclass) then raise exception 'Missing RLS';end if;
  raise notice 'PASS RLS and all three role denials';
  insert into public.user_profiles values(ua,'Actor A','active','member'),(ub,'Actor B','active','member');
  insert into convay_private.tenants values(a,'active'),(b,'active');
  insert into convay_private.tenant_memberships(tenant_id,user_id,membership_state) values(a,ua,'active'),(b,ub,'active');
  insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by) values
    ('bms.meetings','record-A',a,'{"id":"record-A","meeting_id":"MTG-SHARED","mode":"Virtual","approval_status":"In Progress"}',ua),
    ('bms.meetings','record-B',b,'{"id":"record-B","meeting_id":"MTG-SHARED","mode":"Virtual","approval_status":"In Progress"}',ub),
    ('bms.liveSessions','SES-A',a,'{"id":"SES-A","meeting_id":"MTG-SHARED","session_status":"active"}',ua),
    ('bms.liveSessions','SES-B',b,'{"id":"SES-B","meeting_id":"MTG-SHARED","session_status":"active"}',ub),
    ('bms.meetingParticipantLinks','link-A',a,jsonb_build_object('meeting_id','MTG-SHARED','user_id',ua::text),ua),
    ('bms.meetingParticipantLinks','link-B',b,jsonb_build_object('meeting_id','MTG-SHARED','user_id',ub::text),ub);
  perform set_config('request.jwt.claim.sub',ua::text,true);
  begin perform convay_private.claim_live_recording_start(i,a,'MTG-SHARED','SES-A',rb,ua);
    raise exception 'Wrong room accepted';exception when insufficient_privilege then null;end;
  begin perform convay_private.claim_live_recording_start(i,b,'MTG-SHARED','SES-B',rb,ua);
    raise exception 'Foreign tenant accepted';exception when insufficient_privilege then null;end;
  begin perform convay_private.claim_live_recording_start(i,a,'MTG-SHARED','SES-A',ra,ub);
    raise exception 'Spoofed actor accepted';exception when insufficient_privilege then null;end;
  got:=convay_private.claim_live_recording_start(i,a,'MTG-SHARED','SES-A',ra,ua);
  if got->>'dispatchAllowed'<>'true' or got->>'state'<>'issued' or got->>'providerId' is not null then raise exception 'Initial claim invalid';end if;
  got:=convay_private.claim_live_recording_start(i,a,'MTG-SHARED','SES-A',ra,ua);
  if got->>'dispatchAllowed'<>'false' then raise exception 'Replay issued another start';end if;
  begin perform convay_private.claim_live_recording_start(j,a,'MTG-SHARED','SES-A',ra,ua);
    raise exception 'Ambiguous start permits second reservation';exception when unique_violation then null;end;
  raise notice 'PASS exact scope, denied actor/tenant/room, duplicate start and ambiguous retry';
  perform set_config('request.jwt.claim.sub',ub::text,true);
  begin perform convay_private.claim_live_recording_start(i,b,'MTG-SHARED','SES-B',rb,ub);
    raise exception 'Reused reservation ID across tenants';exception when insufficient_privilege then null;end;
  got:=convay_private.claim_live_recording_start(k,b,'MTG-SHARED','SES-B',rb,ub);
  if got->>'dispatchAllowed'<>'true' then raise exception 'Distinct tenant room collided';end if;
  raise notice 'PASS same business meeting ID isolated by tenant/room';
  if convay_private.bind_live_recording_provider(i,ra,'EG_first')<>'starting' then raise exception 'ACK not starting';end if;
  if convay_private.bind_live_recording_provider(i,ra,'EG_first')<>'starting' then raise exception 'ACK replay changed state';end if;
  begin perform convay_private.bind_live_recording_provider(i,ra,'EG_replaced');
    raise exception 'Provider ID replacement accepted';exception when insufficient_privilege then null;end;
  begin perform convay_private.bind_live_recording_provider(k,rb,'EG_first');
    raise exception 'Provider job reused across reservations';exception when unique_violation then null;end;
  begin perform convay_private.observe_live_recording_provider(i,rb,'EG_first',1,false,null,null,null,null);
    raise exception 'Foreign room observation accepted';exception when insufficient_privilege then null;end;
  if convay_private.observe_live_recording_provider(i,ra,'EG_first',99,false,null,null,null,null)<>'unknown' then raise exception 'Unknown provider projected as active';end if;
  if convay_private.observe_live_recording_provider(i,ra,'EG_first',1,false,null,null,null,null)<>'recording' then raise exception 'Exact readback not recording';end if;
  if convay_private.observe_live_recording_provider(i,ra,'EG_first',3,false,object_key,'video/mp4',64,false)<>'processing' then raise exception 'Public storage projected as ready';end if;
  if convay_private.observe_live_recording_provider(i,ra,'EG_first',3,false,object_key||'-foreign','video/mp4',64,true)<>'processing' then raise exception 'Wrong object projected as ready';end if;
  if convay_private.observe_live_recording_provider(i,ra,'EG_first',1,false,null,null,null,null)<>'unknown' then raise exception 'Delayed readback regressed state';end if;
  if convay_private.observe_live_recording_provider(i,ra,'EG_first',3,false,object_key,'video/mp4',64,true)<>'ready' then raise exception 'Private object readback not ready';end if;
  if convay_private.observe_live_recording_provider(i,ra,'EG_first',1,false,null,null,null,null)<>'ready' then raise exception 'Terminal state regressed';end if;
  raise notice 'PASS independent exact job evidence, idempotent binding, private object and stale readback';
  perform set_config('request.jwt.claim.sub',ua::text,true);
  update public.convay_entity_records set payload=payload||'{"session_status":"ended"}' where entity_key='bms.liveSessions' and record_id='SES-A';
  insert into public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by) values
    ('bms.liveSessions','SES-A-R2',a,'{"id":"SES-A-R2","meeting_id":"MTG-SHARED","session_status":"active","reopen_started_at":"2026-12-31T00:00:00Z"}',ua);
  begin perform convay_private.claim_live_recording_start(j,a,'MTG-SHARED','SES-A-R2',ra,ua);
    raise exception 'Reopened session reused old room';exception when insufficient_privilege then null;end;
  got:=convay_private.claim_live_recording_start(j,a,'MTG-SHARED','SES-A-R2',rr,ua);
  if got->>'dispatchAllowed'<>'true' then raise exception 'New session not isolated';end if;
  update convay_private.tenant_memberships set membership_state='revoked',revoked_at=now() where tenant_id=a and user_id=ua;
  begin perform convay_private.claim_live_recording_start(j,a,'MTG-SHARED','SES-A-R2',rr,ua);
    raise exception 'Revoked membership accepted';exception when insufficient_privilege then null;end;
  raise notice 'PASS reopen room isolation and revoked membership denial';
end $$;
