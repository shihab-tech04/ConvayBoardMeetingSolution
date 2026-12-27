DO $test$
DECLARE t uuid:='00000000-0000-0000-0000-000000000101';
 maker uuid:='00000000-0000-0000-0000-000000000001';
 reviewer uuid:='00000000-0000-0000-0000-000000000002';
 owner_id uuid:='00000000-0000-0000-0000-000000000003';
 r jsonb; q jsonb; did text; aid text; v bigint; req uuid:=gen_random_uuid();
 cfg jsonb;
BEGIN
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
 VALUES('bms.meetings','record-meeting',t,'{"id":"record-meeting","meeting_id":"meeting","approval_status":"In Progress"}');
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.agenda','agenda',t,'{"id":"agenda","agenda_id":"agenda"}'),
 ('bms.meetingAgendaLinks','link',t,'{"meeting_id":"meeting","agenda_id":"agenda"}'),
 ('bms.documents','permitted-document',t,'{"doc_id":"permitted-document"}');
 PERFORM set_config('request.jwt.claim.sub',maker::text,true);
 cfg:=jsonb_build_object('title','Decision title','type','Operational','agenda_id','agenda',
  'owner_id',owner_id,'reviewer_id',reviewer,'effective_date','2030-01-02','deadline','2030-02-01');
 r:=public.convay_outcome_command(t,'record-meeting','decision','create',NULL,0,req,cfg);
 did:=r->>'recordId'; v:=(r->>'revision')::bigint;
 IF r->>'status'<>'Pending' OR (public.convay_outcome_command(t,'record-meeting','decision','create',NULL,0,req,cfg)->>'replayed')<>'true'
 THEN RAISE EXCEPTION 'Decision create/retry failed'; END IF;
 BEGIN PERFORM public.convay_outcome_command(t,'record-meeting','decision','create',NULL,0,req,cfg||'{"title":"Changed"}');
 RAISE EXCEPTION 'Conflicting retry accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN PERFORM public.convay_outcome_command(t,'record-meeting','decision','approve',did,v,gen_random_uuid(),'{}');
 RAISE EXCEPTION 'Recorder approved'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE public.convay_entity_records SET payload=payload||'{"decision_title":"Forged"}' WHERE record_id=did;
 RAISE EXCEPTION 'Direct edit accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 r:=public.convay_outcome_command(t,'record-meeting','decision','edit',did,v,gen_random_uuid(),'{"title":"Revised"}');
 v:=(r->>'revision')::bigint;
 PERFORM set_config('request.jwt.claim.sub',reviewer::text,true);
 r:=public.convay_outcome_command(t,'record-meeting','decision','approve',did,v,gen_random_uuid(),'{}');
 IF r->>'status'<>'Approved' THEN RAISE EXCEPTION 'Decision approval failed'; END IF;
 PERFORM set_config('request.jwt.claim.sub',maker::text,true);
 r:=public.convay_outcome_command(t,'record-meeting','action','create',NULL,0,gen_random_uuid(),
  jsonb_build_object('title','Follow up','decision_id',did,'owner_id',owner_id,'priority','High','due_date','2030-03-01'));
 aid:=r->>'recordId';v:=(r->>'revision')::bigint;
 IF (SELECT count(*) FROM public.convay_user_notifications)<>1 THEN RAISE EXCEPTION 'Assignment notification missing'; END IF;
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 r:=public.convay_outcome_command(t,'record-meeting','action','progress',aid,v,gen_random_uuid(),'{"percent":20,"note":"Started"}');
 v:=(r->>'revision')::bigint;
 r:=public.convay_outcome_command(t,'record-meeting','action','request_extension',aid,v,gen_random_uuid(),'{"due_date":"2030-04-01","reason":"Additional review"}');
 v:=(r->>'revision')::bigint;
 IF (SELECT payload->>'due_date' FROM public.convay_entity_records WHERE record_id=aid)<>'2030-03-01'
 THEN RAISE EXCEPTION 'Unapproved extension changed due date'; END IF;
 BEGIN PERFORM public.convay_outcome_command(t,'record-meeting','action','review_extension',aid,v,gen_random_uuid(),'{"accept":true,"reason":"Self"}');
 RAISE EXCEPTION 'Owner reviewed extension'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 r:=public.convay_outcome_command(t,'record-meeting','action','progress',aid,v,gen_random_uuid(),'{"percent":100,"note":"Complete","document_ids":["permitted-document"]}');
 v:=(r->>'revision')::bigint;
 BEGIN PERFORM public.convay_outcome_command(t,'record-meeting','action','close',aid,v,gen_random_uuid(),'{}');
 RAISE EXCEPTION 'Owner closed action'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',reviewer::text,true);
 r:=public.convay_outcome_command(t,'record-meeting','action','review_extension',aid,v,gen_random_uuid(),'{"accept":true,"reason":"Approved"}');
 v:=(r->>'revision')::bigint;
 r:=public.convay_outcome_command(t,'record-meeting','action','review_completion',aid,v,gen_random_uuid(),'{"accept":true,"reason":"Evidence checked"}');
 v:=(r->>'revision')::bigint;
 r:=public.convay_outcome_command(t,'record-meeting','action','close',aid,v,gen_random_uuid(),'{}');
 IF r->>'status'<>'Completed' THEN RAISE EXCEPTION 'Action did not close'; END IF;
 q:=public.convay_outcome_register(t,'action',aid);
 IF jsonb_array_length(q->'history')<>7 OR jsonb_array_length(q->'updates')<>4
  OR q#>>'{rows,0,due_date}'<>'2030-04-01' OR q#>>'{rows,0,completion_date}' IS NULL THEN
  RAISE EXCEPTION 'Action history mismatch: %',q; END IF;
 BEGIN PERFORM public.convay_outcome_command(t,'record-meeting','resolution','create',NULL,0,gen_random_uuid(),
  jsonb_build_object('title','Resolution','type','Ordinary','text','Text','round_id',gen_random_uuid(),'effective_date','2030-01-01'));
 RAISE EXCEPTION 'Unverified vote accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',maker::text,true);
 BEGIN PERFORM public.convay_outcome_register('00000000-0000-0000-0000-000000000102','action',aid);
 RAISE EXCEPTION 'Foreign register accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('anon','public.convay_outcome_command(uuid,text,text,text,text,bigint,uuid,jsonb)','execute')
  OR has_table_privilege('authenticated','convay_private.outcome_events','select') THEN RAISE EXCEPTION 'Outcome authority exposed'; END IF;
END $test$;

-- Synthetic source rows exercise the resolution join without enabling voting.
CREATE TABLE convay_private.vote_motions(tenant_id uuid,motion_id uuid,agenda_id text,proposer uuid,seconder uuid,wording text);
CREATE TABLE convay_private.vote_rounds(tenant_id uuid,motion_id uuid,round_id uuid,meeting_id text,
 state text,outcome text,for_count integer,against_count integer,abstain_count integer);
DO $test$
DECLARE t uuid:='00000000-0000-0000-0000-000000000101'; m uuid:=gen_random_uuid(); round_id uuid:=gen_random_uuid();
 creator uuid:='00000000-0000-0000-0000-000000000001'; reviewer uuid:='00000000-0000-0000-0000-000000000002';
 r jsonb; id text; v bigint;
BEGIN
 INSERT INTO convay_private.vote_motions VALUES(t,m,'agenda',creator,reviewer,'Motion wording');
 INSERT INTO convay_private.vote_rounds VALUES(t,m,round_id,'meeting','Closed','Passed',2,0,0);
 PERFORM set_config('request.jwt.claim.sub',creator::text,true);
 r:=public.convay_outcome_command(t,'record-meeting','resolution','create',NULL,0,gen_random_uuid(),
  jsonb_build_object('title','Resolution','type','Ordinary','text','Motion wording',
   'round_id',round_id,'effective_date','2030-01-01'));
 id:=r->>'recordId'; v:=(r->>'revision')::bigint;
 PERFORM set_config('request.jwt.claim.sub',reviewer::text,true);
 r:=public.convay_outcome_command(t,'record-meeting','resolution','adopt',id,v,gen_random_uuid(),'{}');
 IF r->>'status'<>'Adopted' OR public.convay_outcome_register(t,'resolution',id)#>>'{rows,0,source_vote}'<>round_id::text
 THEN RAISE EXCEPTION 'Resolution source or adoption failed'; END IF;
END $test$;
