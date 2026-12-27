-- Isolated contract checks for resolution and document template bindings.
DO $test$
DECLARE t uuid:='00000000-0000-0000-0000-000000000101'; a uuid:='00000000-0000-0000-0000-000000000001';
 k text; id uuid; body text; req uuid; r jsonb; cfg jsonb;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
 VALUES('bms.meetings','kind-meeting',t,'{"meeting_id":"kind-meeting","meeting_title":"Committee","meeting_date":"2030-02-01"}');
 FOREACH k IN ARRAY ARRAY['resolution','document'] LOOP
  cfg:=jsonb_build_object('name',k||' template','category',k,'language','Bengali','file_format','DOCX',
   'body',CASE WHEN k='resolution' THEN 'Resolution for {{meeting_title}}' ELSE 'Document body' END);
  r:=public.convay_content_template_command(t,k,'create',NULL,0,gen_random_uuid(),cfg);
  id:=(r->>'templateId')::uuid;
  PERFORM public.convay_content_template_command(t,k,'activate',id,1,gen_random_uuid(),'{}');
  r:=public.convay_content_template_command(t,k,'render',id,1,NULL,
    CASE WHEN k='resolution' THEN '{"meeting_id":"kind-meeting"}'::jsonb ELSE '{}'::jsonb END);
  body:=r->>'body';
  IF r->>'fileFormat'<>'DOCX' OR body IS DISTINCT FROM (CASE WHEN k='resolution' THEN 'Resolution for Committee' ELSE 'Document body' END)
   THEN RAISE EXCEPTION 'Wrong % render',k; END IF;
  IF k='resolution' THEN
   INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by)
   VALUES('bms.resolutions','resolution-draft',t,jsonb_build_object('meeting_id','kind-meeting',
    'approval_status','Pending','resolution_text',body),a);
  ELSE
   INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by)
   VALUES('bms.documents','permitted-document',t,jsonb_build_object('approval_status','Draft','content_body',body),a);
  END IF;
  req:=gen_random_uuid();
  r:=public.convay_content_template_command(t,k,'bind',id,1,req,
   CASE WHEN k='resolution' THEN '{"meeting_id":"kind-meeting","target_id":"resolution-draft"}'::jsonb
    ELSE '{"target_id":"permitted-document"}'::jsonb END);
  IF r->>'templateId'<>id::text THEN RAISE EXCEPTION '% binding failed',k; END IF;
  BEGIN
   PERFORM public.convay_content_template_command(t,k,'bind',id,1,gen_random_uuid(),
    CASE WHEN k='resolution' THEN '{"meeting_id":"kind-meeting","target_id":"permitted-document"}'::jsonb
     ELSE '{"target_id":"resolution-draft"}'::jsonb END);
   RAISE EXCEPTION 'Wrong-kind target accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
 END LOOP;
END $test$;
