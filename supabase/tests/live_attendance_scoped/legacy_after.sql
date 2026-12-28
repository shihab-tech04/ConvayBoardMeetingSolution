-- Disposable fixture: the old receipt must replay and the live session continue.
do $test$
declare before_receipt jsonb; replay_receipt jsonb; next_receipt jsonb; old_read jsonb; new_read jsonb;
begin
 select receipt into strict before_receipt from public.fixture_legacy_receipt;
 select receipt into strict old_read from public.fixture_legacy_readback;
 new_read:=public.convay_read_live_attendance('44444444-4444-4444-8444-444444444444','MTG-BEFORE','44444444-4444-4444-8444-444444444444');
 if new_read-'tenantId'-'sessionId'-'attendanceMode'-'releaseEnabled' is distinct from old_read then
   raise exception 'Historical attendance or quorum readback changed';end if;
 replay_receipt:=public.convay_commit_live_attendance('44444444-4444-4444-8444-444444444444','MTG-BEFORE',
   '44444444-4444-4444-8444-444444444444','Present',0,'legacy_before_request_01',true,'Online');
 if replay_receipt is distinct from before_receipt then raise exception 'Legacy retry receipt changed'; end if;
 next_receipt:=public.convay_commit_live_attendance('44444444-4444-4444-8444-444444444444','MTG-BEFORE',
   '44444444-4444-4444-8444-444444444444','Left',(before_receipt->>'attendanceRevision')::bigint,
   'legacy_after_request_001',true,'Online');
 if next_receipt->>'status'<>'Left' or (next_receipt->>'attendanceRevision')::bigint <= (before_receipt->>'attendanceRevision')::bigint then
   raise exception 'Legacy session could not continue after staged SQL'; end if;
 if not exists(select 1 from public.convay_entity_records where entity_key='bms.liveSessions' and record_id='SES-BEFORE' and payload->>'session_status'='active') then
   raise exception 'Legacy session was modified'; end if;
 if not exists(select 1 from public.convay_entity_records where entity_key='bms.quorum' and payload->>'meeting_id'='MTG-BEFORE' and payload->>'event_type'='Quorum Lost') then
   raise exception 'Legacy quorum loss event was not preserved';end if;
 raise notice 'LEGACY_BEFORE_AFTER_RPC_REPLAY_PASS';
end $test$;
