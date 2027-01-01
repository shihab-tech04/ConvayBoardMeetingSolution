do $test$
declare j convay_private.recording_capture_jobs%rowtype; key text; got jsonb; id uuid;
begin
 if has_function_privilege('authenticated','public.convay_recording_expired_objects(integer)','EXECUTE')
   or has_function_privilege('anon','public.convay_recording_confirm_absent(uuid,text,text,text,boolean)','EXECUTE')
   or not has_function_privilege('service_role','public.convay_recording_expired_objects(integer)','EXECUTE')
   or not has_function_privilege('service_role','public.convay_recording_confirm_absent(uuid,text,text,text,boolean)','EXECUTE')
 then raise exception 'Erasure ACL mismatch';end if;
 select * into strict j from convay_private.recording_capture_jobs where meeting_id='MTG-PROVISION-1';
 id:=j.reservation_id;
 key:='tenant/'||j.tenant_id::text||'/'||j.room_name||'/'||id::text||'.mp4';
 if public.convay_recording_expired_objects(4)<>'[]'::jsonb then raise exception 'Unexpired object offered for erasure';end if;
 begin perform public.convay_recording_confirm_absent(id,j.room_name,j.session_id,key,true);raise exception 'Early erasure receipt accepted';exception when insufficient_privilege then null;end;
 -- Fixture-only time travel. The production expiry comes from configured policy.
 update convay_private.recording_capture_jobs set expires_at=clock_timestamp()-interval '2 seconds',retention_until=clock_timestamp()-interval '1 second' where reservation_id=id;
 got:=public.convay_recording_expired_objects(4);
 if not exists(select 1 from jsonb_array_elements(got) x where x->>'reservationId'=id::text and x->>'objectKey'=key) then raise exception 'Exact expired terminal object not offered';end if;
 if public.convay_recording_expired_objects(4)<>'[]'::jsonb then raise exception 'Duplicate erasure lease';end if;
 begin perform public.convay_recording_confirm_absent(id,j.room_name,j.session_id,key||'wrong',true);raise exception 'Foreign object receipt accepted';exception when insufficient_privilege then null;end;
 begin perform public.convay_recording_confirm_absent(id,j.room_name,j.session_id,key,false);raise exception 'Unverified deletion receipt accepted';exception when insufficient_privilege then null;end;
 got:=public.convay_recording_confirm_absent(id,j.room_name,j.session_id,key,true);
 if got->>'absent'<>'true' or not exists(select 1 from convay_private.recording_capture_jobs where reservation_id=id and object_absent_at is not null) then raise exception 'Absence receipt missing';end if;
 perform public.convay_recording_confirm_absent(id,j.room_name,j.session_id,key,true);
 if public.convay_recording_expired_objects(4)<>'[]'::jsonb then raise exception 'Confirmed absence offered again';end if;
 if not exists(select 1 from convay_private.recording_consent_events where reservation_id=id) then raise exception 'Decision evidence lost during erasure';end if;
 raise notice 'RECORDING_RETENTION_SQL_PASS: expiry, exact terminal scoped object, limited erasure lease, service-only verified receipt, idempotent absence and consent evidence preserved';
end $test$;
