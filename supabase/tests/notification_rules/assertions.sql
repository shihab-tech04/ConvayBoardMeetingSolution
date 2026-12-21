DO $$
DECLARE t uuid:='00000000-0000-0000-0000-000000000101'; other uuid:='00000000-0000-0000-0000-000000000102';
 tid uuid:='00000000-0000-0000-0000-000000000201'; rid uuid; run uuid; r jsonb; p jsonb; n integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
 IF jsonb_array_length(public.convay_notification_rule_manage('templates',t))<>1 THEN RAISE EXCEPTION 'Template scope failed'; END IF;
 p:=jsonb_build_object('request_id','00000000-0000-0000-0000-000000000301','name','Meeting notice rule','template_id',tid);
 r:=public.convay_notification_rule_manage('create',t,p); rid:=(r->>'id')::uuid;
 IF public.convay_notification_rule_manage('create',t,p)->>'id'<>rid::text THEN RAISE EXCEPTION 'Create replay failed'; END IF;
 BEGIN PERFORM public.convay_notification_rule_manage('create',t,p||'{"name":"Changed"}'); RAISE EXCEPTION 'Changed replay allowed';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 p:=jsonb_build_object('request_id','00000000-0000-0000-0000-000000000302','id',rid,'expected_revision',1,'expected_active_revision',NULL);
 r:=public.convay_notification_rule_manage('activate',t,p);
 IF r->>'active_revision'<>'1' THEN RAISE EXCEPTION 'Activation failed'; END IF;
 BEGIN PERFORM public.convay_notification_rule_manage('list',other); RAISE EXCEPTION 'Foreign workspace allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 -- No notification is generated before a real scheduled transition.
 INSERT INTO public.convay_entity_records VALUES ('bms.meetings','M-1',
  '{"meeting_id":"M-1","meeting_title":"Board","approval_status":"Approved","fixture_roster":[{"user_id":"00000000-0000-0000-0000-000000000002"}]}',t,1);
 UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{approval_status}','"Scheduled"'),revision=2 WHERE record_id='M-1';
 SELECT count(*) INTO n FROM public.convay_user_notifications;
 IF n<>1 OR NOT EXISTS(SELECT 1 FROM public.convay_user_notifications WHERE
  recipient_user_id='00000000-0000-0000-0000-000000000002' AND title='Meeting Board' AND message='Hello Member')
 THEN RAISE EXCEPTION 'Authorized delivery failed'; END IF;
 UPDATE public.convay_entity_records SET payload=payload||'{"notes":"edit"}',revision=3 WHERE record_id='M-1';
 IF (SELECT count(*) FROM public.convay_user_notifications)<>1 THEN RAISE EXCEPTION 'Duplicate delivery'; END IF;
 -- A recipient lacking meeting permission causes an atomic failure with no inbox writes.
 INSERT INTO public.convay_entity_records VALUES ('bms.meetings','M-2',
  '{"meeting_id":"M-2","meeting_title":"Risk","approval_status":"Approved","fixture_roster":[{"user_id":"00000000-0000-0000-0000-000000000002"},{"user_id":"00000000-0000-0000-0000-000000000003"}]}',t,1);
 UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{approval_status}','"Scheduled"'),revision=2 WHERE record_id='M-2';
 SELECT id INTO run FROM convay_private.notification_rule_runs WHERE meeting_record_id='M-2' AND status='failed';
 IF run IS NULL OR (SELECT count(*) FROM public.convay_user_notifications)<>1 THEN RAISE EXCEPTION 'Unauthorized delivery was not rolled back'; END IF;
 INSERT INTO public.convay_user_roles VALUES ('00000000-0000-0000-0000-000000000003','reader');
 p:=jsonb_build_object('request_id','00000000-0000-0000-0000-000000000303','run_id',run);
 r:=public.convay_notification_rule_manage('retry',t,p);
 IF r->>'status'<>'delivered' OR (SELECT count(*) FROM public.convay_user_notifications)<>3
 THEN RAISE EXCEPTION 'Retry failed: %',r; END IF;
 PERFORM public.convay_notification_rule_manage('retry',t,p);
 IF (SELECT count(*) FROM public.convay_user_notifications)<>3 THEN RAISE EXCEPTION 'Retry duplicated delivery'; END IF;
 -- A changed template cannot silently change a pinned rule.
 UPDATE convay_private.communication_templates SET active_revision=2 WHERE id=tid;
 INSERT INTO public.convay_entity_records VALUES ('bms.meetings','M-3',
  '{"meeting_id":"M-3","meeting_title":"Audit","approval_status":"Approved","fixture_roster":[{"user_id":"00000000-0000-0000-0000-000000000002"}]}',t,1);
 UPDATE public.convay_entity_records SET payload=jsonb_set(payload,'{approval_status}','"Scheduled"'),revision=2 WHERE record_id='M-3';
 IF NOT EXISTS(SELECT 1 FROM convay_private.notification_rule_runs WHERE meeting_record_id='M-3' AND status='failed')
  OR (SELECT count(*) FROM public.convay_user_notifications)<>3 THEN RAISE EXCEPTION 'Stale template delivered'; END IF;
 p:=jsonb_build_object('request_id','00000000-0000-0000-0000-000000000304','id',rid,'expected_revision',1,
  'expected_active_revision',1,'name','Revised rule','template_id',tid);
 r:=public.convay_notification_rule_manage('revise',t,p);
 IF r->>'revision'<>'2' OR r->>'active_revision'<>'1' THEN RAISE EXCEPTION 'Version pin lost'; END IF;
 BEGIN PERFORM public.convay_notification_rule_manage('activate',t,p||'{"request_id":"00000000-0000-0000-0000-000000000305"}');
  RAISE EXCEPTION 'Stale expected version allowed'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 p:=jsonb_build_object('request_id','00000000-0000-0000-0000-000000000306','id',rid,'expected_revision',2,'expected_active_revision',1);
 PERFORM public.convay_notification_rule_manage('activate',t,p);
 r:=public.convay_notification_rule_manage('history',t,jsonb_build_object('id',rid));
 IF jsonb_array_length(r->'versions')<>2 OR jsonb_array_length(r->'runs')<>3 THEN RAISE EXCEPTION 'History mismatch'; END IF;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
 BEGIN PERFORM public.convay_notification_rule_manage('list',t); RAISE EXCEPTION 'Non-root allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('anon','public.convay_notification_rule_manage(text,uuid,jsonb)','EXECUTE')
   OR has_table_privilege('authenticated','convay_private.notification_rule_versions','UPDATE')
 THEN RAISE EXCEPTION 'Write privileges exposed'; END IF;
END $$;
