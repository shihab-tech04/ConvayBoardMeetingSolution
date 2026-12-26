INSERT INTO public.user_profiles VALUES
 ('10000000-0000-0000-0000-000000000001','Root','super_admin','active'),
 ('10000000-0000-0000-0000-000000000002','Viewer','user','active'),
 ('10000000-0000-0000-0000-000000000003','Other','user','active');
INSERT INTO convay_private.tenants VALUES
 ('20000000-0000-0000-0000-000000000001','A','active'),('20000000-0000-0000-0000-000000000002','B','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','active',NULL,'tenant_admin',1),
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','active',NULL,'member',1),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000003','active',NULL,'member',1);
INSERT INTO convay_private.fixture_permissions VALUES
 ('10000000-0000-0000-0000-000000000002','admin_notifications'),
 ('10000000-0000-0000-0000-000000000003','admin_notifications');
DO $test$
DECLARE t uuid:='20000000-0000-0000-0000-000000000001'; other uuid:='20000000-0000-0000-0000-000000000002';
 r jsonb; s jsonb; v_id uuid; outid uuid; req uuid:=gen_random_uuid(); payload jsonb;
BEGIN
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);
 payload:=jsonb_build_object('surface','templates','request_id',req,'name','Board invitation',
  'channel','Email','trigger_event','Meeting Scheduled','language','English',
  'subject','Invitation to {{meeting_title}}','body','Hello {{recipient_name}}, on {{meeting_date}}');
 r:=public.convay_communication_template_manage('create',t,payload); v_id:=(r->>'id')::uuid;
 IF public.convay_communication_template_manage('create',t,payload)<>r THEN RAISE EXCEPTION 'Create retry duplicated'; END IF;
 BEGIN PERFORM public.convay_communication_template_manage('create',t,payload||'{"name":"Changed"}');
  RAISE EXCEPTION 'Changed intent accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN PERFORM public.convay_communication_template_manage('revise',t,
  jsonb_build_object('surface','templates','id',v_id,'request_id',gen_random_uuid(),'expected_revision',1,
  'name','Unsafe','subject','{{secret}}','body','Text')); RAISE EXCEPTION 'Secret token accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 s:=public.convay_communication_template_manage('preview',t,jsonb_build_object('surface','templates','id',v_id,
  'values',jsonb_build_object('meeting_title','Board','meeting_date','Tomorrow','recipient_name','Root')));
 IF s->>'subject'<>'Invitation to Board' OR s->>'body'<>'Hello Root, on Tomorrow' THEN RAISE EXCEPTION 'Bad preview'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(public.convay_communication_template_scopes('templates')) x WHERE x->>'tenant_id'=t::text)
  THEN RAISE EXCEPTION 'Authorized scope absent'; END IF;
 BEGIN PERFORM public.convay_communication_template_manage('preview',t,jsonb_build_object('surface','templates','id',v_id,
  'values',jsonb_build_object('meeting_title',E'Board\nInjected','meeting_date','Tomorrow','recipient_name','Root')));
  RAISE EXCEPTION 'Control characters accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.convay_communication_template_manage('preview',t,
  jsonb_build_object('surface','templates','id',v_id,'values','{"meeting_title":"Board"}'));
  RAISE EXCEPTION 'Missing values accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 PERFORM public.convay_communication_template_manage('activate',t,jsonb_build_object('surface','templates','id',v_id,
  'request_id',gen_random_uuid(),'expected_revision',1,'expected_active_revision',NULL));
 INSERT INTO convay_private.meeting_invitation_outbox(tenant_id,message_kind,user_id)
  VALUES(t,'invitation','10000000-0000-0000-0000-000000000002') RETURNING id INTO outid;
 IF NOT EXISTS(SELECT 1 FROM convay_private.meeting_communication_pins WHERE outbox_id=outid AND template_id=v_id AND revision=1)
  THEN RAISE EXCEPTION 'Invitation not pinned'; END IF;
 s:=public.convay_premeeting_delivery_worker('claim','fixture','{}'::jsonb);
 IF s->>'message_subject'<>'Invitation to Board meeting' OR s->>'message_body'<>'Hello Viewer, on 2026-12-22'
  THEN RAISE EXCEPTION 'Pinned delivery rendering failed: %',s; END IF;
 PERFORM public.convay_communication_template_manage('revise',t,jsonb_build_object('surface','templates','id',v_id,
  'request_id',gen_random_uuid(),'expected_revision',1,'expected_active_revision',1,'name','New name','subject','New subject','body','New body'));
 s:=public.convay_communication_template_manage('read',t,jsonb_build_object('surface','templates','id',v_id,'revision',1));
 IF s->>'subject'<>'Invitation to {{meeting_title}}' OR s->>'active_revision'<>'1' THEN RAISE EXCEPTION 'History changed'; END IF;
 s:=public.convay_communication_template_manage('history',t,jsonb_build_object('surface','templates','id',v_id));
 IF jsonb_array_length(s->'versions')<>2 OR s->'versions'->0->>'revision'<>'2' THEN RAISE EXCEPTION 'History incomplete'; END IF;
 BEGIN PERFORM public.convay_communication_template_manage('activate',t,jsonb_build_object('surface','templates','id',v_id,
  'request_id',gen_random_uuid(),'expected_revision',1,'expected_active_revision',NULL)); RAISE EXCEPTION 'Stale write accepted'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 r:=public.convay_communication_template_manage('create',t,jsonb_build_object('surface','notifications','request_id',gen_random_uuid(),
  'name','In-app notice','channel','System Notification','trigger_event','Approval Requested','language','Both',
  'subject','Test for {{recipient_name}}','body','Meeting {{meeting_title}}'));
 req:=gen_random_uuid();
 s:=public.convay_communication_template_manage('test',t,jsonb_build_object('surface','notifications','id',r->>'id',
  'request_id',req,'expected_revision',1,'expected_active_revision',NULL,'values','{"recipient_name":"Root","meeting_title":"Board"}'::jsonb));
 IF NOT EXISTS(SELECT 1 FROM public.convay_user_notifications WHERE id=(s->>'notification_id')::uuid
  AND recipient_user_id=auth.uid() AND title='Test for Root') THEN RAISE EXCEPTION 'Self test not delivered'; END IF;
 IF public.convay_communication_template_manage('test',t,jsonb_build_object('surface','notifications','id',r->>'id',
  'request_id',req,'expected_revision',1,'expected_active_revision',NULL,'values','{"recipient_name":"Root","meeting_title":"Board"}'::jsonb))<>s
  THEN RAISE EXCEPTION 'Test retry duplicated'; END IF;
 PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',true);
 PERFORM public.convay_communication_template_manage('list',t,'{"surface":"notifications"}');
 BEGIN PERFORM public.convay_communication_template_manage('list',other,'{"surface":"notifications"}');
  RAISE EXCEPTION 'Foreign scope allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_communication_template_manage('archive',t,jsonb_build_object('surface','notifications',
  'id',v_id,'request_id',gen_random_uuid(),'expected_revision',2,'expected_active_revision',1)); RAISE EXCEPTION 'Non-root write allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_communication_template_manage('list',t,'{}'); RAISE EXCEPTION 'Missing surface allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 DELETE FROM convay_private.tenant_memberships WHERE user_id=auth.uid();
 BEGIN PERFORM public.convay_communication_template_manage('list',t,'{"surface":"notifications"}');
  RAISE EXCEPTION 'Revoked membership allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('authenticated','public.convay_premeeting_delivery_worker(text,text,jsonb)','execute')
   OR has_function_privilege('anon','public.convay_communication_template_manage(text,uuid,jsonb)','execute')
   THEN RAISE EXCEPTION 'Unexpected function grant'; END IF;
END $test$;
