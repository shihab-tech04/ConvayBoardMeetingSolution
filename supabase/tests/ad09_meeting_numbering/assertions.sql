-- Isolated fixture only. Never run against a hosted project.
SELECT set_config('request.jwt.claim.sub','44444444-4444-4444-8444-444444444444',false);
DO $$
DECLARE r jsonb; r2 jsonb;
BEGIN
  IF (public.convay_meeting_numbering_read(NULL)->>'configured')::boolean THEN RAISE EXCEPTION 'unexpected default'; END IF;
  IF jsonb_array_length(public.convay_meeting_numbering_scopes())<>2 THEN RAISE EXCEPTION 'scope list'; END IF;
  r:=public.convay_meeting_numbering_configure(NULL,0,'10000000-0000-4000-8000-000000000001','MTG-',4,7);
  r2:=public.convay_meeting_numbering_configure(NULL,0,'10000000-0000-4000-8000-000000000001','MTG-',4,7);
  IF r IS DISTINCT FROM r2 OR r->>'revision'<>'1' THEN RAISE EXCEPTION 'retry mismatch'; END IF;
  BEGIN
    PERFORM public.convay_meeting_numbering_configure(NULL,0,'10000000-0000-4000-8000-000000000001','OTHER-',4,7);
    RAISE EXCEPTION 'changed retry accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM public.convay_meeting_numbering_configure(NULL,0,'10000000-0000-4000-8000-000000000002','MTG-',4,8);
    RAISE EXCEPTION 'stale revision accepted';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
END $$;
INSERT INTO public.convay_entity_records(entity_key,record_id,payload)
  VALUES ('bms.meetings','new-a','{"id":"new-a","meeting_id":"new-a"}'),
         ('bms.meetings','new-b','{"id":"new-b","meeting_id":"new-b"}');
DO $$
BEGIN
  IF (SELECT payload->>'meeting_reference' FROM public.convay_entity_records WHERE record_id='new-a')<>'MTG-0007'
    OR (SELECT payload->>'meeting_reference' FROM public.convay_entity_records WHERE record_id='new-b')<>'MTG-0008'
    OR public.convay_meeting_numbering_read(NULL)->>'next_value'<>'9' THEN RAISE EXCEPTION 'number allocation'; END IF;
  BEGIN
    INSERT INTO public.convay_entity_records(entity_key,record_id,payload)
      VALUES ('bms.meetings','new-a','{"id":"new-a"}') ON CONFLICT DO NOTHING;
    RAISE EXCEPTION 'duplicate insert accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF public.convay_meeting_numbering_read(NULL)->>'next_value'<>'9'
    THEN RAISE EXCEPTION 'duplicate consumed a number'; END IF;
  BEGIN
    UPDATE public.convay_entity_records SET payload=payload||'{"meeting_reference":"forged"}' WHERE record_id='new-a';
    RAISE EXCEPTION 'reference rewrite accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.convay_entity_records(entity_key,record_id,payload)
      VALUES ('bms.meetings','forged','{"id":"forged","meeting_reference":"forged"}');
    RAISE EXCEPTION 'caller supplied reference accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM public.convay_meeting_numbering_configure(NULL,1,'10000000-0000-4000-8000-000000000003','MTG-',4,8);
    RAISE EXCEPTION 'sequence rewind accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM public.convay_meeting_numbering_configure(NULL,1,'10000000-0000-4000-8000-000000000004','ALT-',2,1);
  BEGIN
    PERFORM public.convay_meeting_numbering_configure(NULL,2,'10000000-0000-4000-8000-000000000005','MTG-',4,8);
    RAISE EXCEPTION 'retired prefix reuse accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM public.convay_meeting_numbering_configure(NULL,2,'10000000-0000-4000-8000-000000000006','MTG-',4,9);
  PERFORM public.convay_meeting_numbering_configure('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',0,
    '10000000-0000-4000-8000-000000000007','A-',2,1);
  BEGIN
    PERFORM public.convay_meeting_numbering_read('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    RAISE EXCEPTION 'foreign scope accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',false);
DO $$ BEGIN
  BEGIN
    PERFORM public.convay_meeting_numbering_read(NULL);
    RAISE EXCEPTION 'non-root read accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.convay_meeting_numbering_configure(NULL,3,'10000000-0000-4000-8000-000000000008','X-',2,1);
    RAISE EXCEPTION 'non-root write accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF has_function_privilege('anon','public.convay_meeting_numbering_read(uuid)','EXECUTE')
    OR has_table_privilege('authenticated','convay_private.meeting_numbering_receipts','SELECT')
  THEN RAISE EXCEPTION 'direct access allowed'; END IF;
END $$;
