DO $test$ BEGIN
 PERFORM set_config('role','service_role',true);
 INSERT INTO public.convay_provider_connections(provider_id,status,verified_at)
 VALUES('smtp-email','Connected',now()-interval '1 hour'),('zoom','Pending Setup',NULL);
 INSERT INTO public.convay_provider_connections(provider_id,status)
 SELECT id,'Pending Setup' FROM unnest(ARRAY['ms-teams','ms-calendar','google-workspace','active-directory',
  'document-storage','sms-gateway','audit-siem','erp-connector']) id;
 BEGIN INSERT INTO public.convay_provider_connections VALUES('unknown','Connected',now());
  RAISE EXCEPTION 'Unknown provider accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN INSERT INTO public.convay_provider_connections VALUES('ms-teams','Connected',NULL);
  RAISE EXCEPTION 'Unverified connection accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN INSERT INTO public.convay_provider_connections VALUES('ms-calendar','Connected',now()+interval '1 day');
  RAISE EXCEPTION 'Future verification accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM set_config('role','authenticated',true);
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
 IF (SELECT count(*) FROM public.convay_provider_connections)<>10 THEN RAISE EXCEPTION 'Root read denied'; END IF;
 BEGIN INSERT INTO public.convay_provider_connections VALUES('ms-teams','Pending Setup',NULL);
  RAISE EXCEPTION 'Browser write accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
 IF (SELECT count(*) FROM public.convay_provider_connections)<>0 THEN RAISE EXCEPTION 'Non-root read leaked'; END IF;
 PERFORM set_config('role','none',true);
 IF has_table_privilege('anon','public.convay_provider_connections','SELECT')
  OR has_table_privilege('authenticated','public.convay_provider_connections','INSERT') THEN
  RAISE EXCEPTION 'Unexpected provider registry grants'; END IF;
END $test$;
