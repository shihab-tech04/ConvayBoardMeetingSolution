-- Verify review and draft readback, exact authorization, and private function grants.
DO $test$
DECLARE r jsonb; t uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
BEGIN
 PERFORM set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
 r:=convay_private.studio_project_frozen_tree(t,'root',3);
 IF (SELECT jsonb_agg(x->'version_number') FROM jsonb_array_elements(r#>'{root,agenda_studio,snapshots}') x)
      IS DISTINCT FROM '[1,3]'::jsonb
 OR (SELECT jsonb_agg(x->'round_version') FROM jsonb_array_elements(r#>'{root,agenda_studio,comments}') x)
      IS DISTINCT FROM '[1,3]'::jsonb
 OR (SELECT jsonb_agg(x->'version_number') FROM jsonb_array_elements(r#>'{root,agenda_studio,timeline}') x)
      IS DISTINCT FROM '[1,3]'::jsonb THEN RAISE EXCEPTION 'Authorized review history incomplete or duplicated'; END IF;
 r:=convay_private.studio_read_draft(t,'root',4);
 IF (SELECT jsonb_agg(x->'version_number') FROM jsonb_array_elements(r#>'{root,agenda_studio,snapshots}') x)
      IS DISTINCT FROM '[1,3]'::jsonb THEN RAISE EXCEPTION 'Draft history incomplete or duplicated'; END IF;
 PERFORM set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
 r:=convay_private.studio_project_frozen_tree(t,'root',3);
 IF (SELECT jsonb_agg(x->'version_number') FROM jsonb_array_elements(r#>'{root,agenda_studio,snapshots}') x)
      IS DISTINCT FROM '[3]'::jsonb THEN RAISE EXCEPTION 'Unauthorized history disclosed'; END IF;
 BEGIN
  PERFORM convay_private.studio_project_frozen_tree(t,'root',2);
  RAISE EXCEPTION 'Unauthorized current version accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
 IF has_function_privilege('anon','convay_private.studio_project_frozen_tree(uuid,text,integer)','EXECUTE')
 OR has_function_privilege('authenticated','convay_private.studio_project_frozen_tree_current(uuid,text,integer)','EXECUTE')
 OR has_function_privilege('authenticated','convay_private.studio_read_draft(uuid,text,integer)','EXECUTE')
 THEN RAISE EXCEPTION 'Private projector exposed'; END IF;
END
$test$;
ROLLBACK;
