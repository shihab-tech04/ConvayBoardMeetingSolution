DO $test$
DECLARE t uuid:='00000000-0000-0000-0000-000000000101'; other_t uuid:='00000000-0000-0000-0000-000000000102';
 a uuid:='00000000-0000-0000-0000-000000000001'; reader uuid:='00000000-0000-0000-0000-000000000002';
 req uuid:=gen_random_uuid(); id uuid; duplicate_id uuid; r jsonb; cfg jsonb; body text; rid uuid;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.meetings','meeting-record',t,'{"meeting_id":"meeting","meeting_title":"Board meeting","meeting_date":"2030-01-01","committee":"Board"}');
 cfg:=jsonb_build_object('name','Board minutes','category','Minutes','language','English','file_format','Text',
  'description','Standard','body','Minutes for {{meeting_title}} on {{meeting_date}}');
 r:=public.convay_content_template_command(t,'minutes','create',NULL,0,req,cfg);
 id:=(r->>'templateId')::uuid;
 IF (public.convay_content_template_command(t,'minutes','create',NULL,0,req,cfg)->>'replayed')<>'true'
 THEN RAISE EXCEPTION 'Create retry failed'; END IF;
 BEGIN
  PERFORM public.convay_content_template_command(t,'minutes','create',NULL,0,req,cfg||'{"name":"Changed"}');
  RAISE EXCEPTION 'Conflicting request accepted'; EXCEPTION WHEN unique_violation THEN NULL;
 END;
 BEGIN
  PERFORM public.convay_content_template_command(t,'minutes','render',id,1,NULL,'{"meeting_id":"meeting-record"}');
  RAISE EXCEPTION 'Draft template rendered'; EXCEPTION WHEN serialization_failure THEN NULL;
 END;
 PERFORM public.convay_content_template_command(t,'minutes','activate',id,1,gen_random_uuid(),'{}');
 r:=public.convay_content_template_command(t,'minutes','available',NULL,NULL,NULL,'{"meeting_id":"meeting-record"}');
 IF jsonb_array_length(r->'templates')<>1 THEN RAISE EXCEPTION 'Active template missing'; END IF;
 r:=public.convay_content_template_command(t,'minutes','render',id,1,NULL,'{"meeting_id":"meeting-record"}');
 body:=r->>'body';
 IF body<>'Minutes for Board meeting on 2030-01-01' THEN RAISE EXCEPTION 'Render mismatch'; END IF;
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload,created_by)
 VALUES('bms.minutes','minutes-draft',t,jsonb_build_object('meeting_id','meeting','approval_status','Draft','discussion_summary',body),a);
 rid:=gen_random_uuid();
 r:=public.convay_content_template_command(t,'minutes','bind',id,1,rid,'{"meeting_id":"meeting-record","target_id":"minutes-draft"}');
 IF r->>'targetId'<>'minutes-draft' THEN RAISE EXCEPTION 'Binding failed'; END IF;
 UPDATE public.convay_entity_records SET payload=payload||'{"discussion_summary":"Edited draft"}' WHERE record_id='minutes-draft';
 IF (public.convay_content_template_command(t,'minutes','bind',id,1,rid,'{"meeting_id":"meeting-record","target_id":"minutes-draft"}')->>'replayed')<>'true'
  THEN RAISE EXCEPTION 'Binding retry failed'; END IF;
 r:=public.convay_content_template_command(t,'minutes','revise',id,1,gen_random_uuid(),
  cfg||'{"body":"Updated {{meeting_title}}"}');
 IF (r->>'revision')<>'2' THEN RAISE EXCEPTION 'Revision missing'; END IF;
 IF (public.convay_content_template_command(t,'minutes','render',id,1,NULL,'{"meeting_id":"meeting-record"}')->>'body')<>body
 THEN RAISE EXCEPTION 'Unpublished revision changed active output'; END IF;
 PERFORM public.convay_content_template_command(t,'minutes','activate',id,2,gen_random_uuid(),'{}');
 BEGIN
  PERFORM public.convay_content_template_command(t,'minutes','render',id,1,NULL,'{"meeting_id":"meeting-record"}');
  RAISE EXCEPTION 'Stale active version accepted'; EXCEPTION WHEN serialization_failure THEN NULL;
 END;
 IF (SELECT rendered_body FROM convay_private.content_template_bindings WHERE target_id='minutes-draft')<>body
  THEN RAISE EXCEPTION 'Existing binding changed'; END IF;
 r:=public.convay_content_template_command(t,'minutes','duplicate',id,2,gen_random_uuid(),'{"name":"Copy"}');
 duplicate_id:=(r->>'templateId')::uuid;
 IF duplicate_id=id THEN RAISE EXCEPTION 'Duplicate reused identity'; END IF;
 PERFORM public.convay_content_template_command(t,'minutes','archive',id,2,gen_random_uuid(),'{}');
 BEGIN
  PERFORM public.convay_content_template_command(t,'minutes','render',id,2,NULL,'{"meeting_id":"meeting-record"}');
  RAISE EXCEPTION 'Archived template rendered'; EXCEPTION WHEN serialization_failure THEN NULL;
 END;
 BEGIN
  PERFORM public.convay_content_template_command(t,'document','create',NULL,0,gen_random_uuid(),cfg||'{"body":"{{secret}}"}');
  RAISE EXCEPTION 'Unsupported variable accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL;
 END;
 BEGIN UPDATE convay_private.content_template_versions SET body='forged' WHERE template_id=id;
  RAISE EXCEPTION 'Version mutation accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN DELETE FROM convay_private.content_template_bindings WHERE target_id='minutes-draft';
  RAISE EXCEPTION 'Binding deletion accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',reader::text,true);
 BEGIN PERFORM public.convay_content_template_command(t,'minutes','create',NULL,0,gen_random_uuid(),cfg);
  RAISE EXCEPTION 'Non-root template management accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.convay_content_template_command(other_t,'minutes','available',NULL,NULL,NULL,'{"meeting_id":"meeting-record"}');
  RAISE EXCEPTION 'Foreign tenant accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_function_privilege('anon','public.convay_content_template_command(uuid,text,text,uuid,integer,uuid,jsonb)','execute')
  OR has_table_privilege('authenticated','convay_private.content_template_versions','select') THEN
  RAISE EXCEPTION 'Template authority exposed'; END IF;
END $test$;
