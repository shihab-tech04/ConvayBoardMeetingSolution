DO $$
DECLARE a uuid:='00000000-0000-0000-0000-000000000101'; b uuid:='00000000-0000-0000-0000-000000000102';
 r jsonb; r2 jsonb; cur jsonb;
BEGIN
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
 IF jsonb_array_length(public.convay_workflow_history_scopes())<>2 THEN RAISE EXCEPTION 'Incorrect scopes'; END IF;
 r:=public.convay_workflow_history_query(a);
 IF jsonb_array_length(r->'events')<>5 THEN RAISE EXCEPTION 'Incorrect scoped events: %',r; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r->'events') e WHERE e->>'action'='Rejected'
   AND e->>'reason'='Review reason' AND e->>'step'='checker') THEN RAISE EXCEPTION 'Missing decision details'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(r->'events') e WHERE e->>'entity_id' IN ('WF-B','UNATTRIBUTED','RESTRICTED','DOC-A'))
  THEN RAISE EXCEPTION 'Foreign or unrecorded event leaked'; END IF;
 r:=public.convay_workflow_history_query(a,'Rejected','2026-12-21','2026-12-21');
 IF jsonb_array_length(r->'events')<>1 THEN RAISE EXCEPTION 'Search or date filter mismatch: %',r; END IF;
 r:=public.convay_workflow_history_query(a,NULL,NULL,NULL,NULL,NULL,2);
 cur:=r->'next_cursor';
 IF cur IS NULL OR cur='null'::jsonb OR jsonb_array_length(r->'events')<>2 THEN RAISE EXCEPTION 'Missing cursor'; END IF;
 r2:=public.convay_workflow_history_query(a,NULL,NULL,NULL,(cur->>'occurred_at')::timestamptz,cur->>'event_id',2);
 IF jsonb_array_length(r2->'events')<>2 OR (r->'events'->1->>'event_id')=(r2->'events'->0->>'event_id')
  THEN RAISE EXCEPTION 'Invalid pagination'; END IF;
 IF jsonb_array_length(public.convay_workflow_history_query(NULL)->'events')<>1 THEN RAISE EXCEPTION 'Legacy scope mismatch'; END IF;
 BEGIN PERFORM public.convay_workflow_history_query(b); RAISE EXCEPTION 'Foreign workspace allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_workflow_history_query(a,NULL,NULL,NULL,now(),NULL); RAISE EXCEPTION 'Invalid cursor allowed';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.convay_workflow_history_query(a,NULL,'2026-12-22','2026-12-21'); RAISE EXCEPTION 'Invalid dates allowed';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
 r:=public.convay_workflow_history_query(a);
 IF jsonb_array_length(r->'events')<>1 OR r->'events'->0->>'entity_id'<>'WF-A'
  THEN RAISE EXCEPTION 'Per-source access was not enforced: %',r; END IF;
 BEGIN PERFORM public.convay_workflow_history_query(NULL); RAISE EXCEPTION 'Legacy access allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000003',true);
 BEGIN PERFORM public.convay_workflow_history_scopes(); RAISE EXCEPTION 'Unprivileged scopes allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_workflow_history_query(b); RAISE EXCEPTION 'Unprivileged query allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('anon','public.convay_workflow_history_query(uuid,text,date,date,timestamptz,text,integer)','EXECUTE')
  OR has_table_privilege('authenticated','convay_private.studio_events','UPDATE')
  OR has_table_privilege('authenticated','convay_private.entity_changes','DELETE')
  THEN RAISE EXCEPTION 'Read-only privileges violated'; END IF;
END $$;
