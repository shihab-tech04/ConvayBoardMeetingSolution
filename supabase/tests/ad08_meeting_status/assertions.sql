-- Disposable fixture only.
SELECT set_config('request.jwt.claim.sub','44444444-4444-4444-8444-444444444444',false);
DO $$
DECLARE a jsonb; b jsonb;
BEGIN
  IF jsonb_array_length(public.convay_meeting_status_admin_read(NULL)->'statuses')<>20
    OR public.convay_meeting_status_presentations(NULL)->'statuses'<>'[]'::jsonb
    THEN RAISE EXCEPTION 'unexpected defaults'; END IF;
  a:=public.convay_meeting_status_configure(NULL,'pending approval',0,
    '20000000-0000-4000-8000-000000000001',true,'Awaiting approval','অনুমোদনের অপেক্ষায়','warning');
  b:=public.convay_meeting_status_configure(NULL,'pending approval',0,
    '20000000-0000-4000-8000-000000000001',true,'Awaiting approval','অনুমোদনের অপেক্ষায়','warning');
  IF a IS DISTINCT FROM b OR a->>'revision'<>'1' THEN RAISE EXCEPTION 'retry failed'; END IF;
  IF public.convay_meeting_status_presentations(NULL)->'statuses'->0->>'status_key'<>'pending approval'
    THEN RAISE EXCEPTION 'machine key changed'; END IF;
  BEGIN
    PERFORM public.convay_meeting_status_configure(NULL,'pending approval',0,
      '20000000-0000-4000-8000-000000000002',true,'Changed',NULL,'success');
    RAISE EXCEPTION 'stale revision accepted';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  BEGIN
    PERFORM public.convay_meeting_status_configure(NULL,'invented state',0,
      '20000000-0000-4000-8000-000000000003',true,'Changed',NULL,'success');
    RAISE EXCEPTION 'unknown machine state accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  PERFORM public.convay_meeting_status_configure(NULL,'pending approval',1,
    '20000000-0000-4000-8000-000000000004',false,NULL,NULL,NULL);
  IF public.convay_meeting_status_presentations(NULL)->'statuses'<>'[]'::jsonb
    THEN RAISE EXCEPTION 'reset failed'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);
DO $$ BEGIN
  BEGIN PERFORM public.convay_meeting_status_admin_read(NULL);
    RAISE EXCEPTION 'non-root admin read accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.convay_meeting_status_configure(NULL,'draft',0,
    '20000000-0000-4000-8000-000000000005',true,'Changed',NULL,'success');
    RAISE EXCEPTION 'non-root write accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF has_function_privilege('anon','public.convay_meeting_status_presentations(uuid)','EXECUTE')
    OR has_table_privilege('authenticated','convay_private.meeting_status_presentations','UPDATE')
    THEN RAISE EXCEPTION 'direct access allowed'; END IF;
END $$;
