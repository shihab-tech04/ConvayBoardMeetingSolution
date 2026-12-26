-- Transactional integration test. All synthetic users, records and storage
-- metadata are rolled back. The private render bridge is simulated only here.
BEGIN;
DO $test$
DECLARE
 t uuid:=gen_random_uuid(); foreign_t uuid:=gen_random_uuid();
 maker uuid:=gen_random_uuid(); checker uuid:=gen_random_uuid(); cc uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
 mr uuid:=gen_random_uuid(); cr uuid:=gen_random_uuid();
 original_role text:=current_user; actor uuid; step text:='seed'; decision text;
 d jsonb; result jsonb; req jsonb; args jsonb; meta jsonb; root_id text; child_id text;
 rev text; sha text; artifact bytea; artifact_sha text; artifact_path text; storage_ver text;
BEGIN
 INSERT INTO auth.users(id,email) SELECT u, 'convay-flow-'||u::text||'@example.invalid'
 FROM unnest(ARRAY[maker,checker,cc,outsider]) u;
 INSERT INTO public.user_profiles(user_id,username,display_name,account_role,account_status,email)
 SELECT u,'qa-'||u::text,'QA '||left(u::text,8),'user','active','convay-flow-'||u::text||'@example.invalid'
 FROM unnest(ARRAY[maker,checker,cc,outsider]) u;
 INSERT INTO convay_private.tenants(id,display_name,lifecycle_state) VALUES
 (t,'Convay flow QA '||t::text,'active'),(foreign_t,'Convay foreign QA '||foreign_t::text,'active');
 INSERT INTO convay_private.tenant_memberships(tenant_id,user_id,membership_role,membership_state) VALUES
 (t,maker,'member','active'),(t,checker,'member','active'),(t,cc,'member','active'),(foreign_t,outsider,'member','active');
 INSERT INTO public.convay_roles(id,name,description,level,status,is_system_role) VALUES
 (mr,'QA maker '||mr::text,'Transactional QA','Custom','Active',false),
 (cr,'QA checker '||cr::text,'Transactional QA','Custom','Active',false);
 INSERT INTO public.convay_role_permissions(role_id,permission_id) VALUES
 (mr,'agd_view'),(mr,'agd_submit'),(cr,'agd_view'),(cr,'agd_approve'),(cr,'agd_review');
 INSERT INTO public.convay_user_roles(user_id,role_id) VALUES
 (maker,mr),(checker,cr),(cc,cr),(outsider,mr);
 INSERT INTO convay_private.studio_tenant_activation(tenant_id,enabled) VALUES(t,true);
 -- Each decision starts from a new agenda with no governance body or duration.
 FOREACH decision IN ARRAY ARRAY['approved','rejected','revision_requested'] LOOP
  step:='create '||decision;
  PERFORM set_config('request.jwt.claim.sub',maker::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',maker,'role','authenticated')::text,true);
  PERFORM set_config('role','authenticated',true);
  req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id',t,'root_id',NULL,'version_no',NULL,'expected_revision',NULL,
   'args',jsonb_build_object('title','QA direct template '||decision,'to_user_ids',jsonb_build_array(checker),
    'cc_user_ids',jsonb_build_array(cc),'fields','{}'::jsonb));
  d:=public.convay_agenda_studio('setup_create',req);
  IF d->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Create failed: %',d; END IF;
  root_id:=d->>'root_id';rev:=d->>'revision';
  step:='add item';
  req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id',t,'root_id',root_id,'version_no',1,'expected_revision',rev,
   'args',jsonb_build_object('action','add','title','QA topic','target_parent_id',root_id,'target_order',1,'revisions',d->'data'->'revisions'));
  d:=public.convay_agenda_studio('item_mutate',req);
  IF d->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Add failed: %',d; END IF;
  child_id:=d->'data'->'created_ids'->>0;rev:=d->>'revision';
  IF child_id IS NULL THEN RAISE EXCEPTION 'Missing created item'; END IF;
  step:='save item and cover';
  req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id',t,'root_id',root_id,'version_no',1,'expected_revision',rev,
   'args',jsonb_build_object('items',jsonb_build_array(jsonb_build_object('item_id',child_id,
    'expected_revision',d->'data'->'revisions'->>child_id,'field_patch',jsonb_build_object('description','<p>QA topic description</p>'))),
    'cover',jsonb_build_object('subject','QA cover','message','QA message')));
  d:=public.convay_agenda_studio('draft_save_batch',req);
  IF d->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Save failed: %',d; END IF;
  rev:=d->>'revision';
  PERFORM set_config('role',original_role,true);
  step:='confirm template without root governance';
  d:=convay_private.studio_read_draft(t,root_id,1);
  meta:=(d->'root'->'agenda_studio')||jsonb_build_object('template_key','modern_corporate','template_revision',1);
  sha:=convay_private.studio_content_hash(d->'root',d->'items',meta,d->'links',d->'staged_attachments');
  PERFORM set_config('role','authenticated',true);
  req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id',t,'root_id',root_id,'version_no',1,'expected_revision',rev,
   'args',jsonb_build_object('template_key','modern_corporate','template_revision',1,'content_sha256',sha));
  result:=public.convay_agenda_studio('template_confirm',req);
  IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Confirm failed: %',result; END IF;
  rev:=result->>'revision';
  PERFORM set_config('role',original_role,true);
  step:='submit trusted test artifact';
  artifact:=convert_to(E'%PDF-1.4\nQA fixture\n%%EOF','UTF8');
  artifact_sha:=encode(sha256(artifact),'hex');storage_ver:=gen_random_uuid()::text;
  artifact_path:=t::text||'/'||encode(convert_to(root_id,'UTF8'),'hex')||'/1/'||artifact_sha||'/print.pdf';
  INSERT INTO storage.objects(bucket_id,name,version,metadata) VALUES
   ('agenda-artifacts',artifact_path,storage_ver,jsonb_build_object('size',octet_length(artifact),'mimetype','application/pdf'));
  args:=jsonb_build_object('to_user_ids',jsonb_build_array(checker),'cc_user_ids',jsonb_build_array(cc),
   'subject','QA cover','message','QA message','template_key','modern_corporate','template_revision',1,
   'content_sha256',sha,'self_approve',false);
  result:=convay_private.studio_submit_review(t,root_id,1,gen_random_uuid(),to_jsonb(rev),args,
   jsonb_build_object('content_sha256',sha,'artifact_sha256',artifact_sha,'locale','en','renderer_revision','qa',
    'organization','{}'::jsonb,'assets','{}'::jsonb),artifact_path,storage_ver,artifact);
  IF result->>'status' IS DISTINCT FROM 'Pending Approval' THEN RAISE EXCEPTION 'Submit failed: %',result; END IF;
  rev:=result->>'revision';
  step:='outsider cannot read frozen version';
  PERFORM set_config('request.jwt.claim.sub',outsider::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',outsider,'role','authenticated')::text,true);
  IF convay_private.studio_frozen_capacity(t,root_id,1,outsider) IS NOT NULL THEN RAISE EXCEPTION 'Foreign access granted'; END IF;
  step:='CC cannot approve even with approval grant';
  PERFORM set_config('request.jwt.claim.sub',cc::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',cc,'role','authenticated')::text,true);
  BEGIN
   PERFORM convay_private.studio_plan_round_decision(t,root_id,1,'approved');
   RAISE EXCEPTION 'CC approved unexpectedly';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  step:='CC comments';
  PERFORM set_config('role','authenticated',true);
  req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id',t,'root_id',root_id,'version_no',1,'expected_revision',rev,
   'args',jsonb_build_object('round_version',1,'item_id',child_id,'body','QA comment'));
  result:=public.convay_agenda_studio('comment_post',req);
  IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Comment failed: %',result; END IF;
  rev:=result->>'revision';
  step:='checker decision '||decision;
  PERFORM set_config('request.jwt.claim.sub',checker::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',checker,'role','authenticated')::text,true);
  req:=jsonb_build_object('request_id',gen_random_uuid(),'tenant_id',t,'root_id',root_id,'version_no',1,'expected_revision',rev,
   'args',jsonb_build_object('round_version',1,'decision',decision,'reason',CASE WHEN decision='approved' THEN NULL ELSE 'QA reason' END));
  result:=public.convay_agenda_studio('review_decision',req);
  IF result->>'ok' IS DISTINCT FROM 'true' OR COALESCE(result->>'review_status',result->>'status') IS DISTINCT FROM
   (CASE decision WHEN 'approved' THEN 'Approved' WHEN 'rejected' THEN 'Rejected' ELSE 'Revision Requested' END)
   THEN RAISE EXCEPTION 'Decision failed: %',result; END IF;
  PERFORM set_config('role',original_role,true);
 END LOOP;
 PERFORM set_config('convay.direct_flow_test','passed: create, save, template, submit, CC, approval, rejection, revision, foreign denial',true);
EXCEPTION WHEN OTHERS THEN
 RAISE EXCEPTION 'Direct template flow failed at % [%] %',step,SQLSTATE,SQLERRM;
END $test$;
SELECT current_setting('convay.direct_flow_test',true) AS result;
ROLLBACK;
