-- Do not return or log any credential.
DO $$
DECLARE renderer text; worker text; tick jsonb;
BEGIN
 IF has_function_privilege('anon','public.convay_agenda_renderer_token_v1()','EXECUTE')
 OR has_function_privilege('authenticated','public.convay_agenda_renderer_token_v1()','EXECUTE')
 OR has_function_privilege('anon','public.convay_agenda_worker_authorized_v1(text)','EXECUTE')
 OR has_function_privilege('authenticated','public.convay_agenda_worker_authorized_v1(text)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.convay_agenda_renderer_token_v1()','EXECUTE')
 OR NOT has_function_privilege('service_role','public.convay_agenda_worker_authorized_v1(text)','EXECUTE')
 THEN RAISE EXCEPTION 'Scoped runtime privileges are incorrect'; END IF;
 SELECT public.convay_agenda_renderer_token_v1() INTO renderer;
 SELECT decrypted_secret INTO worker FROM vault.decrypted_secrets
  WHERE name='convay_agenda_scoped_worker_token_v1';
 IF renderer !~ '^[a-f0-9]{64}$' OR worker !~ '^[a-f0-9]{64}$'
 OR renderer=worker OR public.convay_agenda_worker_authorized_v1(worker) IS NOT TRUE
 OR public.convay_agenda_worker_authorized_v1(renderer) IS NOT FALSE
 OR public.convay_agenda_worker_authorized_v1('invalid') IS NOT FALSE
 THEN RAISE EXCEPTION 'Scoped credential verification failed'; END IF;
 SELECT convay_private.studio_schedule_delivery_tick() INTO tick;
 IF tick->>'state'<>'disabled' THEN RAISE EXCEPTION 'Disabled scheduler failed'; END IF;
 UPDATE convay_private.studio_runtime_contract SET phase2_workflow_enabled=true,
  phase2_publication_enabled=true,phase2_notification_delivery_enabled=true;
 SELECT convay_private.studio_schedule_delivery_tick() INTO tick;
 IF tick->>'state'<>'idle' THEN RAISE EXCEPTION 'Idle scheduler failed'; END IF;
END $$;
