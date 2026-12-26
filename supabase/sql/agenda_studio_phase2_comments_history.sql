-- C09/C11/C14 private candidate: scoped comment mutation, exact historical read,
-- and transactional notification enqueue. No public RPC or provider activation.
-- Extend only the three exact Phase 1 constraints, preserving their prior rules.
DO $$
DECLARE r record; n int;
BEGIN
 FOR r IN SELECT c.conname,c.conrelid::regclass AS rel,pg_get_constraintdef(c.oid) AS def
 FROM pg_constraint c WHERE c.contype='c' AND c.conrelid IN ('convay_private.studio_requests'::regclass,'convay_private.studio_events'::regclass)
 AND pg_get_constraintdef(c.oid) LIKE '%setup_create%' AND pg_get_constraintdef(c.oid) LIKE '%template_confirm%' LOOP
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',r.rel,r.conname);
 END LOOP;
 ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_operation_phase2 CHECK(operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post'));
 ALTER TABLE convay_private.studio_events ADD CONSTRAINT studio_events_action_phase2 CHECK(action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post'));
 n:=0;
 FOR r IN SELECT conname FROM pg_constraint WHERE contype='c' AND conrelid='convay_private.studio_requests'::regclass AND pg_get_constraintdef(oid) LIKE '%definitive_noncommit%' AND pg_get_constraintdef(oid) LIKE '%Draft%' LOOP
  EXECUTE format('ALTER TABLE convay_private.studio_requests DROP CONSTRAINT %I',r.conname);n:=n+1;
 END LOOP;
 IF n<>1 THEN RAISE EXCEPTION 'Unexpected Phase 1 receipt outcome constraint'; END IF;
 ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_outcome_phase2 CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND
  CASE WHEN operation='comment_post' THEN result->>'status' IN ('Pending Approval','Partially Approved') ELSE result->>'status'='Draft' END
 ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE);
END $$;

-- Current scope is checked independently for each principal; revocation of
-- the original maker must not implicitly authorize or deny unrelated recipients.
CREATE FUNCTION convay_private.studio_frozen_capacity(p_tenant uuid,p_root text,p_version int,p_user uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; s convay_private.studio_snapshots; k text; body_id text; conf text;
BEGIN
 IF p_user IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,p_user,'agd_view') THEN RETURN NULL; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND OR v.state='Draft' THEN RETURN NULL; END IF;
 SELECT * INTO s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND THEN RETURN NULL; END IF;
 body_id:=NULLIF(s.content->'root'->>'governance_body_id','');conf:=s.content->'root'->>'confidentiality';
 -- No classification grant mapping has been certified; deny the whole projection
 -- if any frozen item exceeds the supported Public/Internal boundary.
 IF body_id IS NULL OR conf IS NULL OR conf NOT IN ('Public','Internal') OR EXISTS(
  SELECT 1 FROM jsonb_array_elements(s.content->'items') i WHERE COALESCE(i->>'confidentiality',conf) NOT IN ('Public','Internal'))
 OR NOT convay_private.studio_recipient_eligible(p_tenant,p_user,p_user,body_id,conf,'cc') THEN RETURN NULL; END IF;
 IF v.created_by=p_user AND convay_private.studio_user_has_grant(p_tenant,p_user,'agd_submit') THEN RETURN 'maker'; END IF;
 SELECT kind INTO k FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=p_user;
 RETURN k;
END $$;

CREATE FUNCTION convay_private.studio_read_frozen_version(p_tenant uuid,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); k text; v convay_private.studio_versions; s convay_private.studio_snapshots; recipients jsonb; decisions jsonb;
BEGIN
 k:=convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a);
 IF k IS NULL THEN RAISE EXCEPTION 'Exact authorized frozen version required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id',r.user_id,'kind',r.kind,'metadata',r.metadata) ORDER BY r.kind,r.user_id),'[]') INTO recipients
 FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id',d.user_id,'decision',d.decision,'reason',d.reason,'note',d.note,'decided_at',d.decided_at,'capacity',d.capacity) ORDER BY d.decided_at,d.user_id),'[]') INTO decisions
 FROM convay_private.studio_decisions d WHERE d.tenant_id=p_tenant AND d.root_id=p_root AND d.version_no=p_version;
 RETURN jsonb_build_object('root_id',p_root,'version_no',p_version,'revision',v.revision::text,'status',v.state,'archived_at',v.archived_at,
 'base_version_no',v.base_version,'frozen_at',s.frozen_at,'content',s.content,'content_sha256',s.content_sha256,'artifact_sha256',s.artifact_sha256,
 'template_key',s.template_key,'template_revision',s.template_revision,'presentation',s.presentation,'recipients',recipients,'decisions',decisions,'capacity',k,
 'comments_writable',v.archived_at IS NULL AND v.state IN ('Pending Approval','Partially Approved'));
END $$;

CREATE FUNCTION convay_private.studio_read_comment_thread(p_tenant uuid,p_root text,p_version int,p_item text,p_after uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); s convay_private.studio_snapshots; cursor_time timestamptz; rows jsonb; total bigint; next_id uuid;
BEGIN
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Exact authorized frozen version required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF p_item IS NULL OR (p_item<>p_root AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.content->'items') x WHERE x->>'id'=p_item)) THEN RAISE EXCEPTION 'Invalid frozen item' USING ERRCODE='22023'; END IF;
 IF p_after IS NOT NULL THEN
  SELECT created_at INTO cursor_time FROM convay_private.studio_comments WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item AND comment_id=p_after;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid thread cursor' USING ERRCODE='22023'; END IF;
 END IF;
 WITH ordered AS (SELECT c.* FROM convay_private.studio_comments c WHERE c.tenant_id=p_tenant AND c.root_id=p_root AND c.version_no=p_version AND c.item_id=p_item
 AND (p_after IS NULL OR (c.created_at,c.comment_id)>(cursor_time,p_after)) ORDER BY c.created_at,c.comment_id LIMIT 51),
 page AS (SELECT * FROM ordered ORDER BY created_at,comment_id LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('comment_id',comment_id,'item_id',item_id,'parent_comment_id',parent_comment_id,'author_id',author_id,'author_capacity',author_capacity,'body',body,'created_at',created_at) ORDER BY created_at,comment_id) FROM page),'[]'),
 CASE WHEN (SELECT count(*) FROM ordered)>50 THEN (SELECT comment_id FROM page ORDER BY created_at DESC,comment_id DESC LIMIT 1) END INTO rows,next_id;
 SELECT count(*) INTO total FROM convay_private.studio_comments WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item;
 RETURN jsonb_build_object('comments',rows,'count',total,'cursor',next_id);
END $$;

CREATE FUNCTION convay_private.studio_post_comment(p_tenant uuid,p_root text,p_version int,p_request_id uuid,p_expected jsonb,p_item text,p_parent uuid,p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); k text; v convay_private.studio_versions; prior convay_private.studio_requests; cm convay_private.studio_comments; normalized text; h text; o jsonb; event uuid; total bigint;
BEGIN
 IF p_request_id IS NULL OR p_item IS NULL OR p_body IS NULL OR length(p_body)>4000 OR NULLIF(convay_private.studio_js_trim(p_body),'') IS NULL THEN RAISE EXCEPTION 'Invalid comment request' USING ERRCODE='22023'; END IF;
 PERFORM convay_private.studio_parse_revision(p_expected);
 normalized:=convay_private.studio_js_trim(p_body);
 h:=encode(sha256(convert_to(jsonb_build_object('root_id',p_root,'version_no',p_version,'expected_revision',p_expected,'item_id',p_item,'parent_comment_id',p_parent,'body',p_body)::text,'UTF8')),'hex');
 k:=convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a);
 IF k IS NULL THEN RAISE EXCEPTION 'Exact authorized frozen version required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':comment_post:'||p_request_id::text,0));
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 k:=convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a);
 IF k IS NULL THEN RAISE EXCEPTION 'Review access revoked' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation='comment_post' AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.root_id IS DISTINCT FROM p_root OR prior.version_no IS DISTINCT FROM p_version OR prior.input_hash<>h THEN RAISE EXCEPTION 'Request identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result;
 END IF;
 IF v.archived_at IS NOT NULL OR v.state NOT IN ('Pending Approval','Partially Approved') THEN RAISE EXCEPTION 'Review round closed' USING ERRCODE='23514'; END IF;
 IF v.revision<>convay_private.studio_parse_revision(p_expected) THEN RAISE EXCEPTION 'Version revision conflict' USING ERRCODE='40001'; END IF;
 -- The existing trigger and composite foreign key enforce exact frozen anchor
 -- and same-version/item reply identity. No vote row or status is modified.
 INSERT INTO convay_private.studio_comments(tenant_id,root_id,version_no,item_id,parent_comment_id,author_id,author_capacity,body)
 VALUES(p_tenant,p_root,p_version,p_item,p_parent,a,k,normalized) RETURNING * INTO cm;
 UPDATE convay_private.studio_versions SET revision=revision+1 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version RETURNING * INTO v;
 SELECT count(*) INTO total FROM convay_private.studio_comments WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status',v.state,'request_id',p_request_id,'operation','comment_post','root_id',p_root,'version_no',p_version,'revision',v.revision::text,'tenant_id',p_tenant,'actor_id',a,'server_time',statement_timestamp(),
 'data',jsonb_build_object('comment_id',cm.comment_id,'item_id',p_item,'parent_comment_id',p_parent,'author_id',a,'author_capacity',k,'body',normalized,'created_at',cm.created_at,'count',total));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,'comment_post',p_request_id,p_root,p_version,h,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,p_root,p_version,a,'comment_post',jsonb_build_object('comment_id',cm.comment_id,'item_id',p_item,'revision',v.revision::text)) RETURNING event_id INTO event;
 INSERT INTO convay_private.studio_notification_outbox(event_id,recipient_id)
 SELECT event,u.user_id FROM (SELECT v.created_by AS user_id UNION SELECT r.user_id FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version) u
 WHERE u.user_id<>a AND convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,u.user_id) IS NOT NULL;
 RETURN o;
END $$;

CREATE FUNCTION convay_private.studio_lookup_comment_receipt(p_tenant uuid,p_root text,p_version int,p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); o jsonb;
BEGIN
 IF p_request_id IS NULL OR convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Exact authorized receipt scope required' USING ERRCODE='42501'; END IF;
 SELECT result INTO o FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation='comment_post' AND request_id=p_request_id AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','UNKNOWN_COMMIT','status','unknown','outcome','unknown','request_id',p_request_id,'operation','comment_post','root_id',p_root,'version_no',p_version,'tenant_id',p_tenant,'actor_id',a,'retryable',true); END IF;
 RETURN o||jsonb_build_object('status','committed','review_status',o->'status');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_frozen_capacity(uuid,text,int,uuid),convay_private.studio_read_frozen_version(uuid,text,int),convay_private.studio_read_comment_thread(uuid,text,int,text,uuid),convay_private.studio_post_comment(uuid,text,int,uuid,jsonb,text,uuid,text),convay_private.studio_lookup_comment_receipt(uuid,text,int,uuid) FROM PUBLIC,anon,authenticated,service_role;
