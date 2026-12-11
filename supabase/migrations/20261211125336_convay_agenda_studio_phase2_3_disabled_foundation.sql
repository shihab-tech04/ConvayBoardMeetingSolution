SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='15s';
DO $check$ BEGIN IF encode(sha256(convert_to($convay_package_check$-- Frozen V2.0 A05-A08 / C07-C09: isolated candidate, no public entry or activation.
-- Mutable registry remains authoritative for drafts; these relations hold frozen review history.
CREATE TABLE convay_private.studio_snapshots (
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 frozen_at timestamptz NOT NULL DEFAULT statement_timestamp(), frozen_by uuid NOT NULL REFERENCES auth.users(id),
 content jsonb NOT NULL, template_key text NOT NULL CHECK(template_key IN ('classic_board','modern_corporate','formal_governance','compact_agenda')),
 template_revision integer NOT NULL CHECK(template_revision>0),
 presentation jsonb NOT NULL CHECK(jsonb_typeof(presentation)='object'),
 artifact_path text NOT NULL CHECK(length(btrim(artifact_path))>0 AND artifact_path NOT LIKE '%://%'),
 artifact_sha256 text NOT NULL CHECK(artifact_sha256 ~ '^[0-9a-f]{64}$'),
 content_sha256 text NOT NULL CHECK(content_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(tenant_id,root_id,version_no),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions ON DELETE RESTRICT,
 CHECK ((jsonb_typeof(content)='object' AND content->'root'->>'id'=root_id AND content->>'version_no'=version_no::text
 AND content->>'tenant_id'=tenant_id::text AND jsonb_typeof(content->'items')='array'
 AND jsonb_typeof(content->'links')='array' AND jsonb_typeof(content->'staged_attachments')='array') IS TRUE)
);
CREATE TABLE convay_private.studio_recipients (
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 user_id uuid NOT NULL REFERENCES auth.users(id), kind text NOT NULL CHECK(kind IN ('to','cc')),
 metadata jsonb NOT NULL CHECK(jsonb_typeof(metadata)='object'),
 PRIMARY KEY(tenant_id,root_id,version_no,user_id),
 UNIQUE(tenant_id,root_id,version_no,user_id,kind),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_snapshots ON DELETE RESTRICT
);
CREATE INDEX studio_recipient_actor_idx ON convay_private.studio_recipients(user_id,tenant_id,root_id,version_no);
CREATE TABLE convay_private.studio_decisions (
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL, user_id uuid NOT NULL,
 recipient_kind text GENERATED ALWAYS AS ('to'::text) STORED,
 decision text NOT NULL CHECK(decision IN ('approved','rejected','revision_requested','closed_unvoted')),
 reason text, note text CHECK(note IS NULL OR length(note)<=4000),
 decided_at timestamptz NOT NULL DEFAULT statement_timestamp(), capacity text NOT NULL CHECK(length(btrim(capacity))>0),
 PRIMARY KEY(tenant_id,root_id,version_no,user_id),
 FOREIGN KEY(tenant_id,root_id,version_no,user_id,recipient_kind)
 REFERENCES convay_private.studio_recipients(tenant_id,root_id,version_no,user_id,kind) ON DELETE RESTRICT,
 CHECK (reason IS NULL OR length(reason)<=4000),
 CHECK (decision NOT IN ('rejected','revision_requested') OR NULLIF(convay_private.studio_js_trim(reason),'') IS NOT NULL)
);
CREATE TABLE convay_private.studio_comments (
 comment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 item_id text NOT NULL CHECK(length(item_id) BETWEEN 1 AND 180), parent_comment_id uuid,
 author_id uuid NOT NULL REFERENCES auth.users(id), author_capacity text NOT NULL CHECK(length(btrim(author_capacity))>0),
 body text NOT NULL CHECK(length(body)<=4000 AND NULLIF(convay_private.studio_js_trim(body),'') IS NOT NULL),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 UNIQUE(tenant_id,root_id,version_no,item_id,comment_id),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_snapshots ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,root_id,version_no,item_id,parent_comment_id)
 REFERENCES convay_private.studio_comments(tenant_id,root_id,version_no,item_id,comment_id) ON DELETE RESTRICT,
 CHECK(parent_comment_id IS DISTINCT FROM comment_id)
);
CREATE INDEX studio_comment_thread_idx ON convay_private.studio_comments(tenant_id,root_id,version_no,item_id,created_at,comment_id);
CREATE TABLE convay_private.studio_publications (
 tenant_id uuid NOT NULL, upload_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 document_id text NOT NULL UNIQUE, document_version_id text NOT NULL UNIQUE,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','processing','registered','retry')),
 attempt integer NOT NULL DEFAULT 0 CHECK(attempt>=0), next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(), registered_at timestamptz, safe_error text,
 PRIMARY KEY(tenant_id,upload_id),
 FOREIGN KEY(tenant_id,upload_id) REFERENCES convay_private.studio_uploads ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_snapshots ON DELETE RESTRICT,
 CHECK((state='registered')=(registered_at IS NOT NULL))
);
CREATE INDEX studio_publication_queue_idx ON convay_private.studio_publications(state,next_attempt_at);
CREATE TABLE convay_private.studio_notification_outbox (
 event_id uuid NOT NULL REFERENCES convay_private.studio_events ON DELETE RESTRICT,
 recipient_id uuid NOT NULL REFERENCES auth.users(id), channel text NOT NULL DEFAULT 'in_app' CHECK(channel='in_app'),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sent','retry')), attempt integer NOT NULL DEFAULT 0 CHECK(attempt>=0),
 next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(), inbox_id uuid,
 PRIMARY KEY(event_id,recipient_id,channel), CHECK((state='sent')=(inbox_id IS NOT NULL))
);
CREATE INDEX studio_notification_queue_idx ON convay_private.studio_notification_outbox(state,next_attempt_at);
DO $$
DECLARE n text;
BEGIN
 FOREACH n IN ARRAY ARRAY['studio_snapshots','studio_recipients','studio_decisions','studio_comments','studio_publications','studio_notification_outbox'] LOOP
  EXECUTE format('ALTER TABLE convay_private.%I ENABLE ROW LEVEL SECURITY',n);
  EXECUTE format('REVOKE ALL ON convay_private.%I FROM PUBLIC,anon,authenticated,service_role',n);
 END LOOP;
END $$;
CREATE FUNCTION convay_private.studio_round_insert_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s text; archived timestamptz; snap jsonb;
BEGIN
 SELECT state,archived_at INTO s,archived FROM convay_private.studio_versions
 WHERE tenant_id=NEW.tenant_id AND root_id=NEW.root_id AND version_no=NEW.version_no FOR UPDATE;
 IF NOT FOUND OR archived IS NOT NULL THEN RAISE EXCEPTION 'Exact active version required' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME IN ('studio_snapshots','studio_recipients') THEN
  IF s<>'Draft' THEN RAISE EXCEPTION 'Frozen review data cannot change' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME IN ('studio_decisions','studio_comments') THEN
  IF s NOT IN ('Pending Approval','Partially Approved') THEN RAISE EXCEPTION 'Active review round required' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='studio_comments' THEN
   SELECT content INTO snap FROM convay_private.studio_snapshots
   WHERE tenant_id=NEW.tenant_id AND root_id=NEW.root_id AND version_no=NEW.version_no;
   IF NOT FOUND OR (NEW.item_id<>snap->'root'->>'id' AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(snap->'items') i WHERE i->>'id'=NEW.item_id)) THEN
    RAISE EXCEPTION 'Exact frozen comment anchor required' USING ERRCODE='23514';
   END IF;
  END IF;
 ELSIF TG_TABLE_NAME='studio_publications' THEN
  IF s<>'Approved' OR NEW.state<>'queued' OR NEW.attempt<>0 OR NOT EXISTS(
   SELECT 1 FROM convay_private.studio_snapshots sn
   JOIN convay_private.studio_uploads u ON u.tenant_id=sn.tenant_id AND u.root_id=sn.root_id
   CROSS JOIN LATERAL jsonb_array_elements(sn.content->'staged_attachments') pin
   WHERE sn.tenant_id=NEW.tenant_id AND sn.root_id=NEW.root_id AND sn.version_no=NEW.version_no
   AND u.upload_id=NEW.upload_id AND u.state='verified' AND pin->>'upload_id'=u.upload_id::text
   AND pin->>'sha256'=u.sha256
  ) THEN RAISE EXCEPTION 'Approved verified staged snapshot pin required' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_round_insert_guard() FROM PUBLIC,anon,authenticated,service_role;
DO $$
DECLARE n text;
BEGIN
 FOREACH n IN ARRAY ARRAY['studio_snapshots','studio_recipients','studio_decisions','studio_comments','studio_publications'] LOOP
  EXECUTE format('CREATE TRIGGER studio_round_insert_guard BEFORE INSERT ON convay_private.%I FOR EACH ROW EXECUTE FUNCTION convay_private.studio_round_insert_guard()',n);
 END LOOP;
 FOREACH n IN ARRAY ARRAY['studio_snapshots','studio_recipients','studio_decisions','studio_comments'] LOOP
  EXECUTE format('CREATE TRIGGER studio_round_immutable BEFORE UPDATE OR DELETE ON convay_private.%I FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event()',n);
 END LOOP;
END $$;

-- C08 internal transaction planner: takes a version lock and returns the exact
-- next state and pending slots. Caller must consume in the same transaction
-- with registry status/readiness, immutable receipts and publication/outbox.
-- Not an executable public vote or a claim of submission/approval completion.
CREATE FUNCTION convay_private.studio_plan_round_decision(p_tenant uuid,p_root text,p_version int,p_decision text,p_reason text DEFAULT NULL,p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 to_count int; approved_count int; already_count int; next_state text; closed jsonb; body_id text; conf text; reason text;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN
  RAISE EXCEPTION 'Current checker authority required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review version unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a AND kind='to') THEN
  RAISE EXCEPTION 'Exact frozen To assignment required' USING ERRCODE='42501';
 END IF;
 body_id:=NULLIF(s.content->'root'->>'governance_body_id',''); conf:=s.content->'root'->>'confidentiality';
 IF body_id IS NULL OR NOT convay_private.studio_recipient_eligible(p_tenant,v.created_by,a,body_id,conf,'to')
 OR (a=v.created_by AND NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_submit')) THEN
  RAISE EXCEPTION 'Current scoped eligibility required' USING ERRCODE='42501';
 END IF;
 IF v.archived_at IS NOT NULL OR v.state NOT IN ('Pending Approval','Partially Approved') THEN RAISE EXCEPTION 'Review round closed' USING ERRCODE='23514'; END IF;
 IF p_decision IS NULL OR p_decision NOT IN ('approved','rejected','revision_requested') OR length(COALESCE(p_note,''))>4000 THEN
  RAISE EXCEPTION 'Invalid decision or note' USING ERRCODE='22023';
 END IF;
 reason:=NULLIF(convay_private.studio_js_trim(p_reason),'');
 IF length(COALESCE(reason,''))>4000 OR (p_decision<>'approved' AND reason IS NULL) THEN RAISE EXCEPTION 'Decision reason required' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a) THEN
  RAISE EXCEPTION 'Checker already decided' USING ERRCODE='23505';
 END IF;
 SELECT count(*) INTO to_count FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND kind='to';
 SELECT count(*),count(*) FILTER(WHERE decision='approved') INTO already_count,approved_count
 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF to_count<1 OR already_count<>approved_count OR approved_count>=to_count OR (v.state='Pending Approval')<>(approved_count=0) THEN
  RAISE EXCEPTION 'Review progress inconsistent' USING ERRCODE='23514';
 END IF;
 next_state:=CASE WHEN p_decision='rejected' THEN 'Rejected' WHEN p_decision='revision_requested' THEN 'Revision Requested'
 WHEN approved_count+1=to_count THEN 'Approved' ELSE 'Partially Approved' END;
 SELECT COALESCE(jsonb_agg(r.user_id ORDER BY r.user_id),'[]') INTO closed
 FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND r.kind='to'
 AND r.user_id<>a AND p_decision<>'approved' AND NOT EXISTS(
 SELECT 1 FROM convay_private.studio_decisions d WHERE d.tenant_id=r.tenant_id AND d.root_id=r.root_id AND d.version_no=r.version_no AND d.user_id=r.user_id);
 RETURN jsonb_build_object('actor_id',a,'root_id',p_root,'version_no',p_version,'decision',p_decision,'reason',reason,'note',p_note,
 'status_from',v.state,'status_to',next_state,'total_to',to_count,'approved_count',approved_count+CASE WHEN p_decision='approved' THEN 1 ELSE 0 END,
 'closed_unvoted',closed,'final_approval',next_state='Approved');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_plan_round_decision(uuid,text,int,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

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

-- C11/C14: frozen history, comparison, timeline and private inbox delivery.
-- No public grants, scheduler, provider call or route activation.
CREATE FUNCTION convay_private.studio_list_frozen_versions(p_tenant uuid,p_root text,p_before int DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); rows jsonb; next_version int;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') THEN RAISE EXCEPTION 'Authorized history required' USING ERRCODE='42501'; END IF;
 -- A cursor must itself be visible to this actor, and must be an exact version of the lineage.
 IF p_before IS NOT NULL AND convay_private.studio_frozen_capacity(p_tenant,p_root,p_before,a) IS NULL THEN RAISE EXCEPTION 'History cursor unavailable' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.tenant_id=p_tenant AND s.root_id=p_root AND convay_private.studio_frozen_capacity(p_tenant,p_root,s.version_no,a) IS NOT NULL) THEN RAISE EXCEPTION 'History unavailable' USING ERRCODE='42501'; END IF;
 WITH allowed AS (
  SELECT v.version_no,v.base_version,v.state,v.archived_at,v.revision,s.frozen_at,s.content_sha256,s.artifact_sha256,s.template_key,s.template_revision
  FROM convay_private.studio_versions v JOIN convay_private.studio_snapshots s USING(tenant_id,root_id,version_no)
  WHERE v.tenant_id=p_tenant AND v.root_id=p_root AND (p_before IS NULL OR v.version_no<p_before)
  AND convay_private.studio_frozen_capacity(p_tenant,p_root,v.version_no,a) IS NOT NULL
  ORDER BY v.version_no DESC LIMIT 51
 ), page AS (SELECT * FROM allowed ORDER BY version_no DESC LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('version_no',version_no,'base_version_no',CASE WHEN base_version IS NOT NULL AND convay_private.studio_frozen_capacity(p_tenant,p_root,base_version,a) IS NOT NULL THEN base_version END,'status',state,'archived_at',archived_at,'revision',revision::text,'frozen_at',frozen_at,'content_sha256',content_sha256,'artifact_sha256',artifact_sha256,'template_key',template_key,'template_revision',template_revision) ORDER BY version_no DESC) FROM page),'[]'),
 CASE WHEN (SELECT count(*) FROM allowed)>50 THEN (SELECT min(version_no) FROM page) END INTO rows,next_version;
 RETURN jsonb_build_object('root_id',p_root,'versions',rows,'cursor',next_version);
END $$;

-- Use only exact authorized frozen projections. Diff stable item IDs rather than
-- titles/indices, and include both source projections for consumer rendering.
CREATE FUNCTION convay_private.studio_compare_frozen_versions(p_tenant uuid,p_root text,p_a int,p_b int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE x jsonb; y jsonb; changes jsonb;
BEGIN
 IF p_a IS NULL OR p_b IS NULL OR p_a=p_b THEN RAISE EXCEPTION 'Two distinct exact versions required' USING ERRCODE='22023'; END IF;
 x:=convay_private.studio_read_frozen_version(p_tenant,p_root,p_a);
 y:=convay_private.studio_read_frozen_version(p_tenant,p_root,p_b);
 WITH before_rows AS (SELECT e->>'id' id,convay_private.studio_hash_row(e) row FROM jsonb_array_elements(x->'content'->'items') e),
 after_rows AS (SELECT e->>'id' id,convay_private.studio_hash_row(e) row FROM jsonb_array_elements(y->'content'->'items') e),
 diff AS (SELECT COALESCE(b.id,a.id) id,CASE WHEN b.id IS NULL THEN 'added' WHEN a.id IS NULL THEN 'removed' ELSE 'changed' END kind,b.row old_row,a.row new_row
 FROM before_rows b FULL JOIN after_rows a USING(id) WHERE b.row IS DISTINCT FROM a.row)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('item_id',id,'kind',kind,'before',old_row,'after',new_row) ORDER BY id),'[]') INTO changes FROM diff;
 RETURN jsonb_build_object('version_a',p_a,'version_b',p_b,'before',x,'after',y,'item_changes',changes,
 'root_changed',convay_private.studio_hash_row(x->'content'->'root') IS DISTINCT FROM convay_private.studio_hash_row(y->'content'->'root'),
 'recipients_changed',x->'recipients' IS DISTINCT FROM y->'recipients','library_pins_changed',x->'content'->'links' IS DISTINCT FROM y->'content'->'links',
 'staged_pins_changed',x->'content'->'staged_attachments' IS DISTINCT FROM y->'content'->'staged_attachments',
 'template_changed',(x->'template_key',x->'template_revision') IS DISTINCT FROM (y->'template_key',y->'template_revision'),
 'cover_changed',(x->'content'->'root'->'agenda_studio'->'subject',x->'content'->'root'->'agenda_studio'->'message') IS DISTINCT FROM (y->'content'->'root'->'agenda_studio'->'subject',y->'content'->'root'->'agenda_studio'->'message'));
END $$;

CREATE FUNCTION convay_private.studio_read_version_timeline(p_tenant uuid,p_root text,p_version int,p_after uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); at_time timestamptz; rows jsonb; next_id uuid;
BEGIN
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Exact authorized timeline required' USING ERRCODE='42501'; END IF;
 IF p_after IS NOT NULL THEN
  SELECT occurred_at INTO at_time FROM convay_private.studio_events WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND event_id=p_after;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid timeline cursor' USING ERRCODE='22023'; END IF;
 END IF;
 WITH ordered AS (SELECT e.* FROM convay_private.studio_events e WHERE e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version
 AND (p_after IS NULL OR (e.occurred_at,e.event_id)>(at_time,p_after)) ORDER BY e.occurred_at,e.event_id LIMIT 51),
 page AS (SELECT * FROM ordered ORDER BY occurred_at,event_id LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('event_id',event_id,'actor_id',actor_id,'action',action,'occurred_at',occurred_at,'data',data) ORDER BY occurred_at,event_id) FROM page),'[]'),
 CASE WHEN (SELECT count(*) FROM ordered)>50 THEN (SELECT event_id FROM page ORDER BY occurred_at DESC,event_id DESC LIMIT 1) END INTO rows,next_id;
 RETURN jsonb_build_object('version_no',p_version,'events',rows,'cursor',next_id);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_list_frozen_versions(uuid,text,int),convay_private.studio_compare_frozen_versions(uuid,text,int,int),convay_private.studio_read_version_timeline(uuid,text,int,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- C14 use existing inbox, deterministic identity and one transaction. Denied or
-- revoked recipients are terminally suppressed, never sent. Frontend exact
-- deep-link consumption is a release condition; this worker stays private.
ALTER TABLE convay_private.studio_notification_outbox ADD COLUMN suppressed_at timestamptz;
ALTER TABLE convay_private.studio_notification_outbox ADD CONSTRAINT studio_outbox_suppression CHECK(suppressed_at IS NULL OR (state='retry' AND inbox_id IS NULL));
CREATE FUNCTION convay_private.studio_deliver_round_notification(p_event uuid,p_recipient uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE q convay_private.studio_notification_outbox; e convay_private.studio_events; deterministic uuid; dest jsonb; event_title text; event_message text; anchor text;
BEGIN
 SELECT * INTO q FROM convay_private.studio_notification_outbox WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Notification queue entry unavailable' USING ERRCODE='22023'; END IF;
 IF q.state='sent' THEN RETURN jsonb_build_object('state','sent','inbox_id',q.inbox_id); END IF;
 IF q.suppressed_at IS NOT NULL THEN RETURN jsonb_build_object('state','suppressed','inbox_id',NULL); END IF;
 IF q.next_attempt_at>statement_timestamp() THEN RETURN jsonb_build_object('state','retry','inbox_id',NULL); END IF;
 SELECT * INTO STRICT e FROM convay_private.studio_events WHERE event_id=p_event;
 IF e.action NOT IN ('comment_post','send_submit','review_decision') OR (e.actor_id=p_recipient AND e.action<>'send_submit') THEN RAISE EXCEPTION 'Unsupported notification event' USING ERRCODE='23514'; END IF;
 -- Lock the membership that authorizes the recipient until this transaction
 -- commits. No client-provided recipient or destination is trusted.
 PERFORM 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=e.tenant_id AND m.user_id=p_recipient FOR SHARE;
 IF convay_private.studio_frozen_capacity(e.tenant_id,e.root_id,e.version_no,p_recipient) IS NULL THEN
  UPDATE convay_private.studio_notification_outbox SET state='retry',suppressed_at=statement_timestamp() WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app';
  RETURN jsonb_build_object('state','suppressed','inbox_id',NULL);
 END IF;
 IF e.action='comment_post' THEN
  IF NULLIF(e.data->>'item_id','') IS NULL OR NULLIF(e.data->>'comment_id','') IS NULL THEN RAISE EXCEPTION 'Event has no exact comment anchor' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM convay_private.studio_comments c WHERE c.tenant_id=e.tenant_id AND c.root_id=e.root_id AND c.version_no=e.version_no AND c.item_id=e.data->>'item_id' AND c.comment_id::text=e.data->>'comment_id' AND c.author_id=e.actor_id) THEN RAISE EXCEPTION 'Event anchor unavailable' USING ERRCODE='23514'; END IF;
  anchor:=e.data->>'item_id'; event_title:='Agenda comment'; event_message:='A new comment is available in your assigned agenda version.';
 ELSIF e.action='send_submit' THEN
  IF e.data->>'status_to' IS DISTINCT FROM 'Pending Approval' OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v JOIN convay_private.studio_snapshots sn USING(tenant_id,root_id,version_no) WHERE v.tenant_id=e.tenant_id AND v.root_id=e.root_id AND v.version_no=e.version_no AND v.created_by=e.actor_id AND sn.content_sha256=e.data->>'content_sha256')
   OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=e.tenant_id AND r.root_id=e.root_id AND r.version_no=e.version_no AND r.user_id=p_recipient) THEN RAISE EXCEPTION 'Submission event anchor unavailable' USING ERRCODE='23514'; END IF;
  anchor:=e.root_id; event_title:='Agenda submitted'; event_message:='An agenda version has been submitted for your review or information.';
 ELSE
  IF COALESCE(e.data->>'status_to','') NOT IN ('Partially Approved','Approved','Rejected','Revision Requested') OR NOT EXISTS(SELECT 1 FROM convay_private.studio_decisions d WHERE d.tenant_id=e.tenant_id AND d.root_id=e.root_id AND d.version_no=e.version_no AND d.user_id=e.actor_id AND d.decision=e.data->>'decision') THEN RAISE EXCEPTION 'Decision event anchor unavailable' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=e.tenant_id AND v.root_id=e.root_id AND v.version_no=e.version_no AND v.created_by=p_recipient)
   AND NOT (e.data->>'status_to' IN ('Approved','Rejected','Revision Requested') AND EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=e.tenant_id AND r.root_id=e.root_id AND r.version_no=e.version_no AND r.user_id=p_recipient)) THEN RAISE EXCEPTION 'Decision recipient unavailable' USING ERRCODE='23514'; END IF;
  anchor:=e.root_id; event_title:='Agenda decision'; event_message:='A review decision is available in your assigned agenda version.';
 END IF;
 deterministic:=md5('convay-agenda-studio-in-app:'||p_event::text||':'||p_recipient::text)::uuid;
 dest:=jsonb_build_object('main','agenda-documents','sub','agenda-management','agenda_id',e.root_id,'version_no',e.version_no,'item_id',anchor);
 BEGIN
  INSERT INTO public.convay_user_notifications(id,recipient_user_id,type,priority,title,message,module,destination)
  VALUES(deterministic,p_recipient,'status','medium',event_title,event_message,'Board Meeting',dest)
  ON CONFLICT(id) DO NOTHING;
  IF NOT EXISTS(SELECT 1 FROM public.convay_user_notifications n WHERE n.id=deterministic AND n.recipient_user_id=p_recipient AND n.destination=dest) THEN RAISE EXCEPTION 'Inbox identity conflict' USING ERRCODE='23514'; END IF;
  UPDATE convay_private.studio_notification_outbox SET state='sent',inbox_id=deterministic,attempt=attempt+1 WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app';
  RETURN jsonb_build_object('state','sent','inbox_id',deterministic);
 EXCEPTION WHEN integrity_constraint_violation OR insufficient_privilege OR undefined_table THEN
  UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,next_attempt_at=statement_timestamp()+make_interval(secs=>least(3600,60*power(2,least(attempt,6))::int))
  WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app';
  RETURN jsonb_build_object('state','retry','inbox_id',NULL);
 END;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_deliver_round_notification(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- Preserve the prior private entry point and its authorization behavior.
CREATE FUNCTION convay_private.studio_deliver_comment_notification(p_event uuid,p_recipient uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_events WHERE event_id=p_event AND action='comment_post') THEN RAISE EXCEPTION 'Unsupported notification event' USING ERRCODE='23514'; END IF;
 RETURN convay_private.studio_deliver_round_notification(p_event,p_recipient);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_deliver_comment_notification(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- C14 exact-version notification navigation. Private until the public
-- review boundary and current-session role checks are integrated.
-- A delivered notification is not authorization: recheck current scope
-- and frozen item identity on every navigation, including after revocation.
CREATE FUNCTION convay_private.studio_resolve_notification_target(
 p_tenant uuid,p_root text,p_version int,p_round int,p_item text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 anchor text:=COALESCE(p_item,p_root); historical boolean;
BEGIN
 IF a IS NULL OR p_tenant IS NULL OR p_root IS NULL OR p_version IS NULL OR p_version<1
 OR p_round IS DISTINCT FROM p_version
 OR convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN
  RAISE EXCEPTION 'Notification target unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF anchor<>p_root AND NOT EXISTS(
  SELECT 1 FROM jsonb_array_elements(s.content->'items') i WHERE i->>'id'=anchor
 ) THEN RAISE EXCEPTION 'Notification target unavailable' USING ERRCODE='42501'; END IF;
 -- Only the recipient's actual delivered event may resolve. An omitted item
 -- means the root; it must never silently select an unrelated anchor.
 IF NOT EXISTS(
  SELECT 1 FROM convay_private.studio_notification_outbox q
  JOIN convay_private.studio_events e USING(event_id)
  JOIN public.convay_user_notifications n ON n.id=q.inbox_id AND n.recipient_user_id=q.recipient_id
  WHERE q.recipient_id=a AND q.channel='in_app' AND q.state='sent'
   AND e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version
   AND e.action IN ('comment_post','send_submit','review_decision')
   AND CASE WHEN e.action='comment_post' THEN e.data->>'item_id' ELSE e.root_id END=anchor
   AND n.destination->>'main'='agenda-documents' AND n.destination->>'sub'='agenda-management'
   AND n.destination->>'agenda_id'=p_root AND n.destination->>'version_no'=p_version::text
   AND n.destination->>'item_id'=anchor
 ) THEN RAISE EXCEPTION 'Notification target unavailable' USING ERRCODE='42501'; END IF;
 historical:=v.archived_at IS NOT NULL OR v.state NOT IN ('Pending Approval','Partially Approved')
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions newer
 WHERE newer.tenant_id=p_tenant AND newer.root_id=p_root AND newer.version_no>p_version);
 RETURN jsonb_build_object('allowed',true,'root_id',p_root,'version_no',p_version,
 'round_no',p_round,'item_id',anchor,'stage','review','is_historical_only',historical);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_notification_target(uuid,text,int,int,text) FROM PUBLIC,anon,authenticated,service_role;

-- C11 consumer projection, matching the current typed version_read_exact
-- contract. Stored snapshots are immutable; approval status and the pending
-- matrix are derived solely from the frozen To set and recorded decisions.
-- Do not use mutable registry data, client hashes or synthetic historical rows.
CREATE FUNCTION convay_private.studio_project_frozen_snapshot(p_tenant uuid,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 meta jsonb; rt jsonb; cc jsonb; votes jsonb; root jsonb; items jsonb; pins jsonb;
 total int; approved int; pending int; rejected int; revised int; closed int;
BEGIN
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN
  RAISE EXCEPTION 'Exact authorized frozen version required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 meta:=s.content->'root'->'agenda_studio';
 IF jsonb_typeof(meta) IS DISTINCT FROM 'object'
 OR meta->>'business_version' IS DISTINCT FROM p_version::text
 OR meta->>'template_key' IS DISTINCT FROM s.template_key
 OR meta->>'template_revision' IS DISTINCT FROM s.template_revision::text
 OR s.presentation->>'content_sha256' IS DISTINCT FROM s.content_sha256
 OR s.presentation->>'artifact_sha256' IS DISTINCT FROM s.artifact_sha256
 OR s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(
  s.content->'root',s.content->'items',meta,s.content->'links',s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Invalid frozen content identity' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(r.metadata||jsonb_build_object('user_id',r.user_id,'kind',r.kind)
 ORDER BY r.user_id) FILTER(WHERE r.kind='to'),'[]'),
 COALESCE(jsonb_agg(r.metadata||jsonb_build_object('user_id',r.user_id,'kind',r.kind)
 ORDER BY r.user_id) FILTER(WHERE r.kind='cc'),'[]') INTO rt,cc
 FROM convay_private.studio_recipients r
 WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version;
 IF (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rt) x)
 IS DISTINCT FROM (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_to') x)
 OR (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(cc) x)
 IS DISTINCT FROM (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_cc') x)
 THEN RAISE EXCEPTION 'Invalid frozen recipients' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('user_id',r.user_id,
  'name',r.metadata->>'name','role',r.metadata->>'role','round_version',p_version,
  'decision',COALESCE(d.decision,'pending'),'reason',d.reason,'note',d.note,
  'decided_at',CASE WHEN d.decision='closed_unvoted' THEN NULL ELSE d.decided_at END,
  'capacity',CASE d.capacity WHEN 'admin_maker' THEN 'admin_self_approval' WHEN 'checker' THEN 'approver' ELSE NULL END
 )) ORDER BY r.user_id),'[]'),count(*),count(*) FILTER(WHERE d.decision='approved'),
 count(*) FILTER(WHERE d.decision IS NULL),count(*) FILTER(WHERE d.decision='rejected'),
 count(*) FILTER(WHERE d.decision='revision_requested'),count(*) FILTER(WHERE d.decision='closed_unvoted')
 INTO votes,total,approved,pending,rejected,revised,closed
 FROM convay_private.studio_recipients r LEFT JOIN convay_private.studio_decisions d
 ON (d.tenant_id,d.root_id,d.version_no,d.user_id)=(r.tenant_id,r.root_id,r.version_no,r.user_id)
 WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND r.kind='to';
 IF total=0 OR NOT COALESCE(CASE v.state
  WHEN 'Pending Approval' THEN pending=total
  WHEN 'Partially Approved' THEN approved>0 AND pending>0 AND approved+pending=total
  WHEN 'Approved' THEN approved=total
  WHEN 'Rejected' THEN rejected=1 AND pending=0 AND revised=0 AND approved+rejected+closed=total
  WHEN 'Revision Requested' THEN revised=1 AND pending=0 AND rejected=0 AND approved+revised+closed=total
  ELSE false END,false) THEN RAISE EXCEPTION 'Invalid frozen decision matrix' USING ERRCODE='23514'; END IF;
 root:=s.content->'root'||jsonb_build_object('approval_status',v.state);
 SELECT COALESCE(jsonb_agg(x.value||jsonb_build_object('approval_status',v.state) ORDER BY x.ord),'[]') INTO items
 FROM jsonb_array_elements(s.content->'items') WITH ORDINALITY x(value,ord);
 pins:=(s.content->'links')||(s.content->'staged_attachments');
 RETURN jsonb_build_object('read_only',true,'snapshot',jsonb_build_object(
 'tenant_id',p_tenant,'version_number',p_version,'version_label','v'||p_version::text,
 'round_version',p_version,'template_key',s.template_key,'template_revision',s.template_revision,
 'frozen_at',s.frozen_at,'frozen_by',s.frozen_by,'approval_status',v.state,
 'subject',meta->>'subject','message',meta->>'message','recipients_to',rt,'recipients_cc',cc,
 'decisions',votes,'root',root,'items',items,'attachment_links',pins,
 'content_sha256',s.content_sha256,'artifact_sha256',s.artifact_sha256));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_frozen_snapshot(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;

-- Current React readback calls draft_read even after a round is frozen.
-- Construct a read-only tree from the exact frozen projection, never the mutable
-- registry. Root revision is the current round revision; child revisions retain
-- their frozen source identities and are not write authorization.
CREATE FUNCTION convay_private.studio_project_frozen_tree(p_tenant uuid,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 snap jsonb; root jsonb; meta jsonb; revs jsonb; comments jsonb; timeline jsonb; staged jsonb;
BEGIN
 snap:=convay_private.studio_project_frozen_snapshot(p_tenant,p_root,p_version)->'snapshot';
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 root:=snap->'root'; meta:=root->'agenda_studio'; revs:=s.content->'revisions'; staged:=s.content->'staged_attachments';
 IF jsonb_typeof(revs) IS DISTINCT FROM 'object' OR NOT (revs ? p_root)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(snap->'items') i WHERE NOT (revs ? (i->>'id')))
 OR EXISTS(SELECT 1 FROM jsonb_each_text(revs) r WHERE r.value IS NULL OR r.value !~ '^[0-9]+$')
 THEN RAISE EXCEPTION 'Invalid frozen tree revision identity' USING ERRCODE='23514'; END IF;
 revs:=revs||jsonb_build_object(p_root,v.revision::text);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.comment_id,'round_version',p_version,
 'version_label','v'||p_version::text,'item_id',NULLIF(c.item_id,p_root),
 'item_title',CASE WHEN c.item_id=p_root THEN NULL ELSE (SELECT i->>'agenda_title' FROM jsonb_array_elements(snap->'items') i WHERE i->>'id'=c.item_id) END,
 'author_id',c.author_id,'author_name',CASE WHEN c.author_id=v.created_by THEN root->>'submitted_by' ELSE r.metadata->>'name' END,
 'author_role',COALESCE(r.metadata->>'role',''),
 'author_capacity',CASE c.author_capacity WHEN 'to' THEN 'approver' ELSE c.author_capacity END,
 'body',c.body,'parent_comment_id',c.parent_comment_id,'created_at',c.created_at) ORDER BY c.created_at,c.comment_id),'[]') INTO comments
 FROM convay_private.studio_comments c LEFT JOIN convay_private.studio_recipients r
 ON (r.tenant_id,r.root_id,r.version_no,r.user_id)=(c.tenant_id,c.root_id,c.version_no,c.author_id)
 WHERE c.tenant_id=p_tenant AND c.root_id=p_root AND c.version_no=p_version;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.event_id,'version_number',p_version,
 'actor_id',e.actor_id,'actor_name',CASE WHEN e.actor_id=v.created_by THEN root->>'submitted_by' ELSE r.metadata->>'name' END,
 'actor_role',COALESCE(r.metadata->>'role',''),
 'actor_capacity',CASE WHEN e.actor_id=v.created_by AND e.action='review_decision' THEN 'admin_dual' WHEN e.actor_id=v.created_by THEN 'maker' WHEN r.kind='to' THEN 'approver' WHEN r.kind='cc' THEN 'cc' ELSE 'system' END,
 'action',e.action,'status_from',COALESCE(e.data->>'status_from',CASE WHEN e.action='send_submit' THEN 'Draft' ELSE '' END),
 'status_to',COALESCE(e.data->>'status_to',''),'reason',d.reason,'note',d.note,'server_time',e.occurred_at) ORDER BY e.occurred_at,e.event_id),'[]') INTO timeline
 FROM convay_private.studio_events e LEFT JOIN convay_private.studio_recipients r
 ON (r.tenant_id,r.root_id,r.version_no,r.user_id)=(e.tenant_id,e.root_id,e.version_no,e.actor_id)
 LEFT JOIN convay_private.studio_decisions d ON (d.tenant_id,d.root_id,d.version_no,d.user_id)=(e.tenant_id,e.root_id,e.version_no,e.actor_id) AND e.action='review_decision'
 WHERE e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version;
 meta:=meta||jsonb_build_object('business_version',p_version,'round_version',p_version,
 'approved_version',CASE WHEN v.state='Approved' THEN to_jsonb(p_version) ELSE meta->'approved_version' END,
 'recipients_to',snap->'recipients_to','recipients_cc',snap->'recipients_cc','round_decisions',snap->'decisions',
 'comments',comments,'timeline',timeline,'snapshots',jsonb_build_array(snap),'staged_attachments',staged);
 root:=root||jsonb_build_object('agenda_studio',meta,'archived_at',v.archived_at);
 RETURN jsonb_build_object('root',root,'items',snap->'items','revisions',revs,'links',s.content->'links',
 'staged_attachments',staged,'read_only',true,'tenant_id',p_tenant,'actor_id',a,'version_no',p_version);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_frozen_tree(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;

-- C11/C14 typed browser wire adapter. Tenant is resolved by the trusted
-- gateway, never by the request hint. No public route or grant is enabled.
CREATE FUNCTION convay_private.studio_dispatch_frozen_read(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); req uuid; r text; ver int; args jsonb; d jsonb; v convay_private.studio_versions; cur uuid; before_no int; other_no int;
BEGIN
 IF a IS NULL OR p_tenant IS NULL THEN RAISE EXCEPTION 'Authorized frozen read required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('version_read_exact','notifications_resolve','draft_read','comments_read','version_list','version_compare')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
 OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string'
 OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR (NOT (p_operation IN ('draft_read','version_list') AND p_request->>'version_no' IS NULL) AND
 (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 OR p_request->>'expected_revision' IS NOT NULL
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid frozen read envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND
  (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized frozen read required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid; r:=p_request->>'root_id'; ver:=(p_request->>'version_no')::int; args:=p_request->'args';
 -- Null version means the current lineage only, never an older authorized fallback.
 IF p_operation='draft_read' AND ver IS NULL THEN
  SELECT max(version_no) INTO ver FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r;
 END IF;
 IF p_operation='version_list' AND ver IS NULL THEN
  -- List only authorized frozen versions; never infer a current draft or
  -- expose the existence of other versions through the envelope.
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>'cursor')
   OR (args->>'cursor' IS NOT NULL AND (jsonb_typeof(args->'cursor') IS DISTINCT FROM 'number' OR args->>'cursor' !~ '^[1-9][0-9]{0,8}$'))
  THEN RAISE EXCEPTION 'Invalid version-list cursor' USING ERRCODE='22023'; END IF;
  before_no:=(args->>'cursor')::int;
  d:=convay_private.studio_list_frozen_versions(p_tenant,r,before_no);
  RETURN jsonb_build_object('ok',true,'request_id',req,'operation',p_operation,'tenant_id',p_tenant,
   'actor_id',a,'root_id',r,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',d);
 END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL THEN RAISE EXCEPTION 'Authorized frozen read required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 IF p_operation='version_list' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>'cursor')
   OR (args->>'cursor' IS NOT NULL AND (jsonb_typeof(args->'cursor') IS DISTINCT FROM 'number' OR args->>'cursor' !~ '^[1-9][0-9]{0,8}$'))
  THEN RAISE EXCEPTION 'Invalid version-list cursor' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_list_frozen_versions(p_tenant,r,(args->>'cursor')::int);
 ELSIF p_operation='version_compare' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('version_a','version_b'))
   OR args->'version_a' IS DISTINCT FROM to_jsonb(ver)
   OR jsonb_typeof(args->'version_b') IS DISTINCT FROM 'number' OR args->>'version_b' !~ '^[1-9][0-9]{0,8}$'
  THEN RAISE EXCEPTION 'Exact comparison versions required' USING ERRCODE='22023'; END IF;
  other_no:=(args->>'version_b')::int;
  -- The comparison exposes both snapshots. Apply the exact-open integrity
  -- gate to each side before returning either source or the computed diff.
  PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
  PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,other_no);
  d:=convay_private.studio_compare_frozen_versions(p_tenant,r,ver,other_no);
 ELSIF p_operation='comments_read' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('item_id','cursor'))
   OR NOT (args ? 'item_id')
   OR (args->>'item_id' IS NOT NULL AND (jsonb_typeof(args->'item_id') IS DISTINCT FROM 'string' OR length(args->>'item_id') NOT BETWEEN 1 AND 180 OR args->>'item_id'<>btrim(args->>'item_id')))
   OR (args->>'cursor' IS NOT NULL AND (jsonb_typeof(args->'cursor') IS DISTINCT FROM 'string' OR args->>'cursor' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
  THEN RAISE EXCEPTION 'Exact thread scope required' USING ERRCODE='22023'; END IF;
  cur:=(args->>'cursor')::uuid;
  d:=convay_private.studio_read_comment_thread(p_tenant,r,ver,COALESCE(args->>'item_id',r),cur);
 ELSIF p_operation='draft_read' THEN
  IF args IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Invalid tree read arguments' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_project_frozen_tree(p_tenant,r,ver);
 ELSIF p_operation='version_read_exact' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>'version_no')
   OR args->'version_no' IS DISTINCT FROM to_jsonb(ver)
  THEN RAISE EXCEPTION 'Exact version argument required' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('root_id','version_no','round_no','item_id'))
   OR args->>'root_id' IS DISTINCT FROM r OR jsonb_typeof(args->'root_id') IS DISTINCT FROM 'string'
   OR args->'version_no' IS DISTINCT FROM to_jsonb(ver)
   OR args->'round_no' IS DISTINCT FROM to_jsonb(ver)
   OR (args->>'item_id' IS NOT NULL AND (jsonb_typeof(args->'item_id') IS DISTINCT FROM 'string' OR length(args->>'item_id') NOT BETWEEN 1 AND 180 OR args->>'item_id'<>btrim(args->>'item_id')))
  THEN RAISE EXCEPTION 'Exact notification root, version, round and anchor required' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_resolve_notification_target(p_tenant,r,ver,ver,args->>'item_id');
 END IF;
 RETURN jsonb_build_object('ok',true,'request_id',req,'operation',p_operation,
  'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,
  'status',v.state,'server_time',statement_timestamp(),'data',d);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_frozen_read(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Derive scope from the authenticated frozen participant, never a caller's
-- tenant hint. This private entry does not advertise or activate workflow.
CREATE FUNCTION convay_private.studio_review_entry(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); hint uuid; r text; ver int; candidates uuid[]; resolved uuid; original_op text;
BEGIN
 IF a IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('draft_read','version_read_exact','version_list','version_compare','comments_read','notifications_resolve','review_decision','comment_post','comment_reply','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR (p_request->>'version_no' IS NULL AND p_operation NOT IN ('draft_read','version_list'))
 OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 THEN RAISE EXCEPTION 'Exact review scope required' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'Invalid tenant context' USING ERRCODE='22023'; END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
 IF p_operation='result' THEN
  original_op:=p_request->'args'->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('send_submit','review_decision','comment_post','comment_reply')
  THEN RAISE EXCEPTION 'Review receipt operation required' USING ERRCODE='22023'; END IF;
 END IF;
 SELECT array_agg(DISTINCT v.tenant_id) INTO candidates FROM convay_private.studio_versions v
 WHERE v.root_id=r AND (hint IS NULL OR v.tenant_id=hint)
 AND (v.version_no=ver OR (ver IS NULL AND (p_operation='version_list'
 OR (p_operation='draft_read' AND v.version_no=(SELECT max(n.version_no) FROM convay_private.studio_versions n WHERE n.tenant_id=v.tenant_id AND n.root_id=r)))))
 AND convay_private.studio_frozen_capacity(v.tenant_id,r,v.version_no,a) IS NOT NULL;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized review required' USING ERRCODE='42501'; END IF;
 resolved:=candidates[1];
 IF p_operation IN ('review_decision','comment_post','comment_reply','result') THEN
  RETURN convay_private.studio_dispatch_review_mutation(resolved,p_operation,p_request);
 END IF;
 RETURN convay_private.studio_dispatch_frozen_read(resolved,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_review_entry(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- C14 bounded recovery worker for the existing in-app notification outbox.
-- Select only due rows from one exact frozen scope; concurrent workers cannot
-- claim the same row. Recipient authorization is rechecked by the delivery
-- transaction, not inferred from an event or the worker's authority.
CREATE FUNCTION convay_private.studio_drain_round_notifications(p_tenant uuid,p_root text,p_version int,p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE q record; out jsonb; sent_count int:=0; retry_count int:=0; suppressed_count int:=0; attempted int:=0;
BEGIN
 IF p_tenant IS NULL OR p_root IS NULL OR p_version IS NULL OR p_version<1 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
 THEN RAISE EXCEPTION 'Exact notification drain scope required' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.tenant_id=p_tenant AND s.root_id=p_root AND s.version_no=p_version)
 THEN RAISE EXCEPTION 'Notification round unavailable' USING ERRCODE='42501'; END IF;
 FOR q IN SELECT n.event_id,n.recipient_id FROM convay_private.studio_notification_outbox n
 JOIN convay_private.studio_events e USING(event_id)
 WHERE e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version
 AND n.channel='in_app' AND n.state IN ('queued','retry') AND n.suppressed_at IS NULL AND n.next_attempt_at<=statement_timestamp()
 ORDER BY n.next_attempt_at,n.event_id,n.recipient_id LIMIT p_limit FOR UPDATE OF n SKIP LOCKED
 LOOP
  attempted:=attempted+1;
  BEGIN
   out:=convay_private.studio_deliver_round_notification(q.event_id,q.recipient_id);
   CASE out->>'state' WHEN 'sent' THEN sent_count:=sent_count+1; WHEN 'suppressed' THEN suppressed_count:=suppressed_count+1;
    WHEN 'retry' THEN retry_count:=retry_count+1; ELSE RAISE EXCEPTION 'Invalid notification result' USING ERRCODE='23514'; END CASE;
  EXCEPTION WHEN OTHERS THEN
   -- The subtransaction rolls back incomplete inbox writes. Retain the
   -- durable job and back off, without exposing internal details or content.
   UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,
    next_attempt_at=statement_timestamp()+make_interval(secs=>least(3600,60*power(2,least(attempt,6))::int))
   WHERE event_id=q.event_id AND recipient_id=q.recipient_id AND channel='in_app' AND state<>'sent' AND suppressed_at IS NULL;
   retry_count:=retry_count+1;
  END;
 END LOOP;
 RETURN jsonb_build_object('attempted',attempted,'sent',sent_count,'retry',retry_count,'suppressed',suppressed_count);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_drain_round_notifications(uuid,text,int,int) FROM PUBLIC,anon,authenticated,service_role;

-- C07/C08 private atomic submission and vote implementation. No public
-- activation, no new grants, and no replacement of legacy lifecycle triggers.
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_operation_phase2;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_operation_round CHECK(operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision'));
ALTER TABLE convay_private.studio_events DROP CONSTRAINT studio_events_action_phase2;
ALTER TABLE convay_private.studio_events ADD CONSTRAINT studio_events_action_round CHECK(action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision'));
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_outcome_phase2;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_outcome_round CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND
 CASE WHEN operation='comment_post' THEN result->>'status' IN ('Pending Approval','Partially Approved')
 WHEN operation IN ('send_submit','review_decision') THEN result->>'status' IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 ELSE result->>'status'='Draft' END
 ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE);
CREATE TABLE convay_private.studio_review_write_authority (
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,tenant_id uuid NOT NULL,root_id text NOT NULL,version_no int NOT NULL,
 record_id text NOT NULL,old_revision bigint NOT NULL,state_from text NOT NULL,state_to text NOT NULL,payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_review_write_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_review_write_authority FROM PUBLIC,anon,authenticated,service_role;

-- C12 authority is scoped to a single exact lifecycle-marker write.
CREATE TABLE convay_private.studio_archive_write_authority (
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,tenant_id uuid NOT NULL,
 root_id text NOT NULL,version_no int NOT NULL,record_id text NOT NULL,old_revision bigint NOT NULL,
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_archive_write_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_archive_write_authority FROM PUBLIC,anon,authenticated,service_role;

-- C10 exact next-version transition authority. No generic write grant.
CREATE TABLE convay_private.studio_revision_write_authority (
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,tenant_id uuid NOT NULL,
 root_id text NOT NULL,source_version int NOT NULL,record_id text NOT NULL,old_revision bigint NOT NULL,
 target_revision bigint NOT NULL CHECK(target_revision>old_revision),payload_sha256 text NOT NULL,
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_revision_write_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_revision_write_authority FROM PUBLIC,anon,authenticated,service_role;

-- Used only by the actual revision tracker and guarded state transition.
-- Return NULL for every ordinary write; the final registry guard consumes
-- the exact token after verifying the audited new row revision.
CREATE FUNCTION convay_private.studio_revision_intent_target(p_old public.convay_entity_records,p_new public.convay_entity_records)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); z convay_private.studio_revision_write_authority; v convay_private.studio_versions;
BEGIN
 IF a IS NULL OR p_old.entity_key<>'bms.agenda' OR p_old.created_by IS DISTINCT FROM a OR NOT (p_old.payload ? 'studio_root_id') THEN RETURN NULL; END IF;
 SELECT * INTO z FROM convay_private.studio_revision_write_authority x WHERE x.transaction_id=txid_current() AND x.backend_pid=pg_backend_pid()
 AND x.actor_id=a AND x.tenant_id=p_old.tenant_id AND x.record_id=p_old.record_id AND x.root_id=p_old.payload->>'studio_root_id'
 AND x.source_version::text=p_old.payload->>'studio_version_no' AND x.old_revision=p_old.revision AND x.payload_sha256=encode(sha256(convert_to(p_new.payload::text,'UTF8')),'hex');
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=z.tenant_id AND root_id=z.root_id AND version_no=z.source_version;
 IF (p_new.entity_key,p_new.record_id,p_new.tenant_id,p_new.created_by) IS DISTINCT FROM (p_old.entity_key,p_old.record_id,p_old.tenant_id,p_old.created_by)
 OR v.state NOT IN ('Approved','Rejected','Revision Requested') OR v.state IS DISTINCT FROM p_old.payload->>'approval_status' OR v.archived_at IS NOT NULL
 OR p_new.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR p_new.payload->>'studio_version_no' IS DISTINCT FROM (z.source_version+1)::text
 OR (p_new.payload-ARRAY['studio_version_no','approval_status','agenda_studio','meeting_readiness','approval_history','updated_at','updated_by']) IS DISTINCT FROM
    (p_old.payload-ARRAY['studio_version_no','approval_status','agenda_studio','meeting_readiness','approval_history','updated_at','updated_by'])
 OR NOT convay_private.studio_user_has_grant(z.tenant_id,a,'agd_submit') OR NOT convay_private.studio_user_has_grant(z.tenant_id,a,'agd_view')
 OR (v.state='Approved' AND NOT convay_private.studio_user_has_grant(z.tenant_id,a,'agd_approve'))
 OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions n WHERE n.tenant_id=z.tenant_id AND n.root_id=z.root_id AND n.version_no=z.source_version+1 AND n.base_version=z.source_version AND n.state='Draft' AND n.created_by=a)
 OR z.target_revision IS DISTINCT FROM (CASE WHEN z.record_id=z.root_id THEN greatest(p_old.revision+1,v.revision+1) ELSE p_old.revision+1 END)
 THEN RAISE EXCEPTION 'Invalid exact revision authority' USING ERRCODE='42501'; END IF;
 RETURN z.target_revision;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_revision_intent_target(public.convay_entity_records,public.convay_entity_records) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false; review_token convay_private.studio_review_write_authority; archive_token convay_private.studio_archive_write_authority; revision_target bigint;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;

 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  revision_target:=convay_private.studio_revision_intent_target(OLD,NEW);
  IF revision_target IS NOT NULL THEN
   IF NEW.revision IS DISTINCT FROM revision_target THEN RAISE EXCEPTION 'Revision tracker did not record exact version advance' USING ERRCODE='40001'; END IF;
   DELETE FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.record_id=OLD.record_id;
   RETURN NEW;
  END IF;
 END IF;
 -- C12 never changes content or review decisions; consume a one-row intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_archive_write_authority m
  WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
  RETURNING * INTO archive_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['archived_at','archived_by','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['archived_at','archived_by','updated_at','updated_by'])
    OR OLD.payload->>'approval_status' NOT IN ('Approved','Rejected','Revision Requested')
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
    OR convay_private.studio_frozen_capacity(OLD.tenant_id,archive_token.root_id,archive_token.version_no,a) IS NULL
   THEN RAISE EXCEPTION 'Invalid exact archive authority' USING ERRCODE='42501'; END IF;
   RETURN NEW;
  END IF;
 END IF;
 -- Review authority is separate from the Phase 1 maker-only write intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.state_from=OLD.payload->>'approval_status' AND m.state_to=NEW.payload->>'approval_status'
   AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex') RETURNING * INTO review_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by'])
    OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=review_token.tenant_id AND v.root_id=review_token.root_id AND v.version_no=review_token.version_no AND v.state=review_token.state_from AND v.archived_at IS NULL)
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') THEN RAISE EXCEPTION 'Invalid exact review write authority' USING ERRCODE='42501'; END IF;
   IF review_token.state_from='Draft' THEN
    IF review_token.state_to<>'Pending Approval' OR OLD.created_by IS DISTINCT FROM a OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit') THEN RAISE EXCEPTION 'Invalid submission authority' USING ERRCODE='42501'; END IF;
   ELSE
    IF review_token.state_from NOT IN ('Pending Approval','Partially Approved') OR review_token.state_to NOT IN ('Partially Approved','Approved','Rejected','Revision Requested')
     OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
     OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=review_token.tenant_id AND r.root_id=review_token.root_id AND r.version_no=review_token.version_no AND r.user_id=a AND r.kind='to')
     OR convay_private.studio_frozen_capacity(review_token.tenant_id,review_token.root_id,review_token.version_no,a) IS NULL
     OR (review_token.state_to='Revision Requested' AND NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_review')) THEN RAISE EXCEPTION 'Invalid checker authority' USING ERRCODE='42501'; END IF;
   END IF;
   RETURN NEW;
  END IF;
 END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_plan_round_decision(p_tenant uuid,p_root text,p_version int,p_decision text,p_reason text DEFAULT NULL,p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 to_count int; approved_count int; already_count int; next_state text; closed jsonb; body_id text; conf text; reason text;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN
  RAISE EXCEPTION 'Current checker authority required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review version unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a AND kind='to') THEN
  RAISE EXCEPTION 'Exact frozen To assignment required' USING ERRCODE='42501';
 END IF;
 body_id:=NULLIF(s.content->'root'->>'governance_body_id',''); conf:=s.content->'root'->>'confidentiality';
 IF body_id IS NULL OR convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL
 OR (a=v.created_by AND (NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_submit') OR NOT EXISTS(
 SELECT 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=p_tenant AND m.user_id=a AND m.membership_role='tenant_admin' AND m.membership_state='active' AND m.revoked_at IS NULL))) THEN
  RAISE EXCEPTION 'Current scoped eligibility required' USING ERRCODE='42501';
 END IF;
 IF v.archived_at IS NOT NULL OR v.state NOT IN ('Pending Approval','Partially Approved') THEN RAISE EXCEPTION 'Review round closed' USING ERRCODE='23514'; END IF;
 IF p_decision IS NULL OR p_decision NOT IN ('approved','rejected','revision_requested') OR length(COALESCE(p_note,''))>4000 THEN
  RAISE EXCEPTION 'Invalid decision or note' USING ERRCODE='22023';
 END IF;
 reason:=NULLIF(convay_private.studio_js_trim(p_reason),'');
 IF length(COALESCE(reason,''))>4000 OR (p_decision<>'approved' AND reason IS NULL) THEN RAISE EXCEPTION 'Decision reason required' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a) THEN
  RAISE EXCEPTION 'Checker already decided' USING ERRCODE='23505';
 END IF;
 SELECT count(*) INTO to_count FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND kind='to';
 SELECT count(*),count(*) FILTER(WHERE decision='approved') INTO already_count,approved_count
 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF to_count<1 OR already_count<>approved_count OR approved_count>=to_count OR (v.state='Pending Approval')<>(approved_count=0) THEN
  RAISE EXCEPTION 'Review progress inconsistent' USING ERRCODE='23514';
 END IF;
 next_state:=CASE WHEN p_decision='rejected' THEN 'Rejected' WHEN p_decision='revision_requested' THEN 'Revision Requested'
 WHEN approved_count+1=to_count THEN 'Approved' ELSE 'Partially Approved' END;
 SELECT COALESCE(jsonb_agg(r.user_id ORDER BY r.user_id),'[]') INTO closed
 FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND r.kind='to'
 AND r.user_id<>a AND p_decision<>'approved' AND NOT EXISTS(
 SELECT 1 FROM convay_private.studio_decisions d WHERE d.tenant_id=r.tenant_id AND d.root_id=r.root_id AND d.version_no=r.version_no AND d.user_id=r.user_id);
 RETURN jsonb_build_object('actor_id',a,'root_id',p_root,'version_no',p_version,'decision',p_decision,'reason',reason,'note',p_note,
 'status_from',v.state,'status_to',next_state,'total_to',to_count,'approved_count',approved_count+CASE WHEN p_decision='approved' THEN 1 ELSE 0 END,
 'closed_unvoted',closed,'final_approval',next_state='Approved');
END $$;

-- Root -> version -> sorted registry rows. Verify every exact frozen row and
-- consume one row authority per transition. Update deepest first for legacy
-- parent approval / deferred ancestor guards.
CREATE FUNCTION convay_private.studio_review_transition(p_tenant uuid,p_root text,p_version int,p_from text,p_to text,p_action text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; sn convay_private.studio_snapshots; e record; frozen_row jsonb; next_payload jsonb; h jsonb; n int; total_to int; approved int; decided int; denied int; actor_name text;
BEGIN
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review registry unavailable' USING ERRCODE='23503'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF v.state IS DISTINCT FROM p_from OR v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Review state conflict' USING ERRCODE='40001'; END IF;
 SELECT count(*) INTO total_to FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND kind='to';
 SELECT count(*),count(*) FILTER(WHERE decision='approved'),count(*) FILTER(WHERE decision IN ('rejected','revision_requested')) INTO decided,approved,denied FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF total_to<1 OR NOT (
  (p_from='Draft' AND p_to='Pending Approval' AND p_action='submit' AND decided=0 AND v.created_by=a)
  OR (p_from IN ('Pending Approval','Partially Approved') AND p_action='approve' AND denied=0 AND approved=decided AND
   ((p_to='Approved' AND approved=total_to) OR (p_to='Partially Approved' AND approved BETWEEN 1 AND total_to-1)))
  OR (p_from IN ('Pending Approval','Partially Approved') AND decided=total_to AND denied=1 AND
   ((p_to='Rejected' AND p_action='reject') OR (p_to='Revision Requested' AND p_action='request_revision')))) THEN
  RAISE EXCEPTION 'Review transition not supported by exact frozen decisions' USING ERRCODE='23514';
 END IF;
 PERFORM 1 FROM public.convay_entity_records locked_row WHERE locked_row.entity_key='bms.agenda' AND locked_row.tenant_id=p_tenant AND locked_row.payload->>'studio_root_id'=p_root ORDER BY locked_row.record_id COLLATE "C" FOR UPDATE;
 SELECT count(*) INTO n FROM public.convay_entity_records counted_row WHERE counted_row.entity_key='bms.agenda' AND counted_row.tenant_id=p_tenant AND counted_row.payload->>'studio_root_id'=p_root;
 IF n<>1+jsonb_array_length(sn.content->'items') THEN RAISE EXCEPTION 'Frozen tree size mismatch' USING ERRCODE='23514'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current actor unavailable' USING ERRCODE='42501'; END IF;
 FOR e IN SELECT r.* FROM public.convay_entity_records r WHERE r.entity_key='bms.agenda' AND r.tenant_id=p_tenant AND r.payload->>'studio_root_id'=p_root ORDER BY (r.payload->>'agenda_level')::int DESC,r.record_id COLLATE "C" LOOP
  frozen_row:=NULL;
  IF e.record_id=p_root THEN frozen_row:=sn.content->'root'; ELSE SELECT x INTO frozen_row FROM jsonb_array_elements(sn.content->'items') x WHERE x->>'id'=e.record_id; END IF;
  IF frozen_row IS NULL OR e.created_by IS DISTINCT FROM v.created_by OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR e.payload->>'approval_status' IS DISTINCT FROM p_from OR
   convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(frozen_row) THEN RAISE EXCEPTION 'Registry differs from exact frozen row' USING ERRCODE='23514'; END IF;
  h:=COALESCE(e.payload->'approval_history','[]'::jsonb);
  IF jsonb_typeof(h)<>'array' THEN RAISE EXCEPTION 'Invalid legacy history' USING ERRCODE='23514'; END IF;
  h:=h||jsonb_build_array(jsonb_build_object('status',p_to,'prev_status',p_from,'action',p_action,'actor',actor_name,'actor_id',a,'at',statement_timestamp()));
  next_payload:=e.payload||jsonb_build_object('approval_status',p_to,'meeting_readiness',CASE WHEN p_to='Approved' THEN 'Meeting Ready' ELSE 'In Review' END,'approval_history',h,'updated_by',actor_name,'updated_at',statement_timestamp());
  INSERT INTO convay_private.studio_review_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,p_root,p_version,e.record_id,e.revision,p_from,p_to,encode(sha256(convert_to(next_payload::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=next_payload WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Review authority not consumed' USING ERRCODE='40001'; END IF;
 END LOOP;
END $$;

CREATE FUNCTION convay_private.studio_apply_review_vote(p_tenant uuid,p_root text,p_version int,p_decision text,p_reason text,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; p jsonb; dest text; action text; closed uuid; ev uuid; sn convay_private.studio_snapshots; u uuid; pub_count int;
BEGIN
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review registry unavailable' USING ERRCODE='23503'; END IF;
 p:=convay_private.studio_plan_round_decision(p_tenant,p_root,p_version,p_decision,p_reason,p_note);
 IF p_decision='revision_requested' AND NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_review') THEN RAISE EXCEPTION 'Existing revision review grant required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 dest:=p->>'status_to';
 action:=CASE p_decision WHEN 'approved' THEN 'approve' WHEN 'rejected' THEN 'reject' ELSE 'request_revision' END;
 INSERT INTO convay_private.studio_decisions(tenant_id,root_id,version_no,user_id,decision,reason,note,capacity)
 VALUES(p_tenant,p_root,p_version,a,p_decision,p->>'reason',p->>'note',CASE WHEN a=v.created_by THEN 'admin_maker' ELSE 'checker' END);
 FOR closed IN SELECT value::text::uuid FROM jsonb_array_elements_text(p->'closed_unvoted') LOOP
  INSERT INTO convay_private.studio_decisions(tenant_id,root_id,version_no,user_id,decision,capacity) VALUES(p_tenant,p_root,p_version,closed,'closed_unvoted','system');
 END LOOP;
 PERFORM convay_private.studio_review_transition(p_tenant,p_root,p_version,v.state,dest,action);
 UPDATE convay_private.studio_versions SET state=dest,revision=revision+1 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version RETURNING * INTO v;
 IF dest='Approved' THEN
  SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
  FOR u IN SELECT DISTINCT (pin->>'upload_id')::uuid FROM jsonb_array_elements(sn.content->'staged_attachments') pin LOOP
   INSERT INTO convay_private.studio_publications(tenant_id,upload_id,root_id,version_no,document_id,document_version_id)
   VALUES(p_tenant,u,p_root,p_version,'DOC-STUDIO-'||u::text,'DV-STUDIO-'||u::text) ON CONFLICT(tenant_id,upload_id) DO NOTHING;
  END LOOP;
 END IF;
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,p_root,p_version,a,'review_decision',
 jsonb_build_object('status_from',p->>'status_from','status_to',dest,'decision',p_decision,'revision',v.revision::text)) RETURNING event_id INTO ev;
 INSERT INTO convay_private.studio_notification_outbox(event_id,recipient_id)
 SELECT ev,u2.user_id FROM (SELECT v.created_by user_id UNION SELECT r.user_id FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND dest IN ('Approved','Rejected','Revision Requested')) u2
 WHERE u2.user_id<>a AND convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,u2.user_id) IS NOT NULL;
 SELECT count(*) INTO pub_count FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 RETURN p||jsonb_build_object('revision',v.revision::text,'publication_count',pub_count,'status',dest);
END $$;

CREATE FUNCTION convay_private.studio_review_decision(p_tenant uuid,p_root text,p_version int,p_request_id uuid,p_expected jsonb,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; prior convay_private.studio_requests; h text; d jsonb; o jsonb;
BEGIN
 IF p_request_id IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_args) AS arg_keys(key) WHERE arg_keys.key NOT IN ('decision','reason','note')) OR jsonb_typeof(p_args->'decision') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid decision envelope' USING ERRCODE='22023'; END IF;
 PERFORM convay_private.studio_parse_revision(p_expected);
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Review unavailable' USING ERRCODE='42501'; END IF;
 h:=encode(sha256(convert_to(jsonb_build_object('root_id',p_root,'version_no',p_version,'expected_revision',p_expected,'args',p_args)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':review_decision:'||p_request_id::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review registry unavailable' USING ERRCODE='23503'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Checker access revoked' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation='review_decision' AND request_id=p_request_id;
 IF FOUND THEN IF prior.root_id IS DISTINCT FROM p_root OR prior.version_no IS DISTINCT FROM p_version OR prior.input_hash<>h THEN RAISE EXCEPTION 'Request identity conflict' USING ERRCODE='40001'; END IF; RETURN prior.result; END IF;
 IF v.revision<>convay_private.studio_parse_revision(p_expected) THEN RAISE EXCEPTION 'Version revision conflict' USING ERRCODE='40001'; END IF;
 d:=convay_private.studio_apply_review_vote(p_tenant,p_root,p_version,p_args->>'decision',p_args->>'reason',p_args->>'note');
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','operation','review_decision','request_id',p_request_id,'tenant_id',p_tenant,'actor_id',a,'root_id',p_root,'version_no',p_version,'status',d->>'status','revision',d->>'revision','server_time',statement_timestamp(),'data',d);
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,'review_decision',p_request_id,p_root,p_version,h,o);
 RETURN o;
END $$;

-- C07 server-only finalization: artifact bytes and presentation are trusted
-- gateway arguments, NOT part of the browser request. The gateway must use the
-- approved shared renderer and independently fetch the stored object. The
-- database binds its exact content hash/revision and provider object version.
CREATE FUNCTION convay_private.studio_submit_review(p_tenant uuid,p_root text,p_version int,p_request_id uuid,p_expected jsonb,p_args jsonb,p_presentation jsonb,p_artifact_path text,p_storage_version text,p_artifact_bytes bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); v convay_private.studio_versions; prior convay_private.studio_requests; d jsonb; root jsonb; meta jsonb; rec jsonb; cover jsonb; h text; actual text; artifact_hash text; expected_path text; p record; ev uuid; vote jsonb; o jsonb; u jsonb; k text;
BEGIN
 IF p_request_id IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_args) AS arg_keys(key) WHERE arg_keys.key NOT IN ('to_user_ids','cc_user_ids','subject','message','template_key','template_revision','content_sha256','self_approve'))
 OR jsonb_typeof(p_args->'self_approve') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p_args->'template_key') IS DISTINCT FROM 'string'
 OR p_args->'template_revision' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(p_args->'content_sha256') IS DISTINCT FROM 'string' OR p_args->>'content_sha256' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid submission envelope' USING ERRCODE='22023'; END IF;
 PERFORM convay_private.studio_parse_revision(p_expected);
 h:=encode(sha256(convert_to(jsonb_build_object('root_id',p_root,'version_no',p_version,'expected_revision',p_expected,'args',p_args)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':send_submit:'||p_request_id::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND created_by=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation='send_submit' AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.root_id IS DISTINCT FROM p_root OR prior.version_no IS DISTINCT FROM p_version OR prior.input_hash<>h THEN RAISE EXCEPTION 'Request identity conflict' USING ERRCODE='40001'; END IF;
  IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Frozen version unavailable' USING ERRCODE='42501'; END IF;
  RETURN prior.result;
 END IF;
 PERFORM convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 d:=convay_private.studio_read_draft(p_tenant,p_root,p_version);root:=d->'root';meta:=root->'agenda_studio';
 PERFORM convay_private.studio_validate_progression(p_tenant,d);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(d->'items') x WHERE x->>'confidentiality' NOT IN ('Public','Internal')) THEN RAISE EXCEPTION 'Classification mapping not certified' USING ERRCODE='23503'; END IF;
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),root->>'confidentiality',p_args->'to_user_ids',p_args->'cc_user_ids');
 cover:=convay_private.studio_validate_cover(jsonb_build_object('subject',p_args->'subject','message',p_args->'message'));
 IF NULLIF(cover->>'subject','') IS NULL OR cover->>'subject' IS DISTINCT FROM meta->>'subject' OR cover->>'message' IS DISTINCT FROM meta->>'message' OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_to') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_to') x) OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_cc') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_cc') x) THEN RAISE EXCEPTION 'Confirmed cover or recipients changed' USING ERRCODE='40001'; END IF;
 actual:=convay_private.studio_content_hash(root,d->'items',meta,d->'links',d->'staged_attachments');
 IF meta->'template_confirmed' IS DISTINCT FROM 'true'::jsonb OR meta->>'template_confirmed_revision' IS DISTINCT FROM v.revision::text OR meta->>'template_key' IS DISTINCT FROM p_args->>'template_key' OR
 meta->'template_revision' IS DISTINCT FROM p_args->'template_revision' OR actual IS DISTINCT FROM meta->>'template_confirmed_sha256' OR actual IS DISTINCT FROM p_args->>'content_sha256' THEN RAISE EXCEPTION 'Confirmed exact template/content required' USING ERRCODE='40001'; END IF;
 FOR p IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,p_root,p_version,p.item_id,p.link_id);
 END LOOP;
 IF jsonb_typeof(p_presentation) IS DISTINCT FROM 'object' OR p_presentation->>'content_sha256' IS DISTINCT FROM actual OR COALESCE(p_presentation->>'locale','') NOT IN ('en','bn')
 OR NULLIF(p_presentation->>'renderer_revision','') IS NULL OR jsonb_typeof(p_presentation->'organization') IS DISTINCT FROM 'object' OR jsonb_typeof(p_presentation->'assets') IS DISTINCT FROM 'object'
 OR p_artifact_bytes IS NULL OR p_storage_version IS NULL OR p_storage_version='' THEN RAISE EXCEPTION 'Trusted immutable printable artifact required' USING ERRCODE='23503'; END IF;
 artifact_hash:=encode(sha256(p_artifact_bytes),'hex');
 expected_path:=p_tenant::text||'/'||encode(convert_to(p_root,'UTF8'),'hex')||'/'||p_version::text||'/'||artifact_hash||'/print.pdf';
 IF p_artifact_path IS DISTINCT FROM expected_path OR p_presentation->>'artifact_sha256' IS DISTINCT FROM artifact_hash OR NOT EXISTS(
 SELECT 1 FROM storage.objects so JOIN storage.buckets sb ON sb.id=so.bucket_id AND NOT sb.public WHERE so.bucket_id='agenda-artifacts' AND so.name=expected_path
 AND so.version=p_storage_version AND so.metadata->>'size'=octet_length(p_artifact_bytes)::text AND so.metadata->>'mimetype'='application/pdf' FOR SHARE OF so,sb) THEN RAISE EXCEPTION 'Exact private printable object unavailable' USING ERRCODE='23503'; END IF;
 PERFORM convay_private.studio_verify_file_bytes(p_artifact_bytes,'print.pdf','application/pdf',octet_length(p_artifact_bytes),artifact_hash);
 meta:=meta||jsonb_build_object('recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb);
 d:=jsonb_set(d,'{root,agenda_studio}',meta,true);
 -- Include immutable Library pin checksums without exposing provider paths.
 d:=jsonb_set(d,'{links}',COALESCE((SELECT jsonb_agg(x||jsonb_build_object('sha256',l.sha256,'file_name',l.file_name,'mime_type',l.mime_type,'bytes',l.bytes) ORDER BY l.item_id,l.display_order,l.link_id)
 FROM jsonb_array_elements(d->'links') x JOIN convay_private.studio_attachment_link l ON l.link_id::text=x->>'id' AND l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version),'[]'),true);
 INSERT INTO convay_private.studio_snapshots(tenant_id,root_id,version_no,frozen_by,content,template_key,template_revision,presentation,artifact_path,artifact_sha256,content_sha256)
 VALUES(p_tenant,p_root,p_version,a,d,meta->>'template_key',1,p_presentation||jsonb_build_object('storage_version',p_storage_version),expected_path,artifact_hash,actual);
 FOR k,u IN SELECT 'to',value FROM jsonb_array_elements(rec->'recipients_to') UNION ALL SELECT 'cc',value FROM jsonb_array_elements(rec->'recipients_cc') LOOP
  INSERT INTO convay_private.studio_recipients(tenant_id,root_id,version_no,user_id,kind,metadata) VALUES(p_tenant,p_root,p_version,(u->>'user_id')::uuid,k,u);
 END LOOP;
 PERFORM convay_private.studio_review_transition(p_tenant,p_root,p_version,'Draft','Pending Approval','submit');
 UPDATE convay_private.studio_versions SET state='Pending Approval',revision=revision+1 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version RETURNING * INTO v;
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,p_root,p_version,a,'send_submit',jsonb_build_object('status_to','Pending Approval','revision',v.revision::text,'content_sha256',actual)) RETURNING event_id INTO ev;
 INSERT INTO convay_private.studio_notification_outbox(event_id,recipient_id) SELECT ev,r.user_id FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version;
 IF (p_args->>'self_approve')::boolean THEN vote:=convay_private.studio_apply_review_vote(p_tenant,p_root,p_version,'approved',NULL,NULL); END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','operation','send_submit','request_id',p_request_id,'tenant_id',p_tenant,'actor_id',a,'root_id',p_root,'version_no',p_version,'status',v.state,'revision',v.revision::text,'server_time',statement_timestamp(),'data',convay_private.studio_read_frozen_version(p_tenant,p_root,p_version)||jsonb_build_object('self_approval',vote));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,'send_submit',p_request_id,p_root,p_version,h,o);
 RETURN o;
END $$;

CREATE FUNCTION convay_private.studio_lookup_round_receipt(p_tenant uuid,p_root text,p_version int,p_operation text,p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); o jsonb;
BEGIN
 IF p_operation IS NULL OR p_operation NOT IN ('send_submit','review_decision') OR p_request_id IS NULL THEN RAISE EXCEPTION 'Exact receipt identity required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Review unavailable' USING ERRCODE='42501'; END IF;
 SELECT result INTO o FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND actor_id=a AND operation=p_operation AND request_id=p_request_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','UNKNOWN_COMMIT','status','unknown','outcome','unknown','operation',p_operation,'request_id',p_request_id,'root_id',p_root,'version_no',p_version,'tenant_id',p_tenant,'actor_id',a,'retryable',true); END IF;
 RETURN o||jsonb_build_object('status','committed','review_status',o->'status');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_review_transition(uuid,text,int,text,text,text),convay_private.studio_apply_review_vote(uuid,text,int,text,text,text),convay_private.studio_review_decision(uuid,text,int,uuid,jsonb,jsonb),convay_private.studio_submit_review(uuid,text,int,uuid,jsonb,jsonb,jsonb,text,text,bytea),convay_private.studio_lookup_round_receipt(uuid,text,int,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- C08/C09 exact React wire adapter for the existing private transactions.
-- Remains private until authenticated routing, snapshot readback and release
-- gates are complete. No caller-supplied actor or approval count is accepted.
CREATE FUNCTION convay_private.studio_dispatch_review_mutation(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); req uuid; r text; ver int; args jsonb; exp jsonb; op text; o jsonb; d jsonb;
 parent_id uuid; item text; impact text; reason text; suffix text; business_state text;
BEGIN
 IF a IS NULL OR p_tenant IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('review_decision','comment_post','comment_reply','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
 OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid review wire envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND
  (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid; r:=p_request->>'root_id'; ver:=(p_request->>'version_no')::int;
 args:=p_request->'args'; exp:=NULLIF(p_request->'expected_revision','null'::jsonb); op:=p_operation;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF op='result' THEN
  op:=args->>'expected_operation';
  IF exp IS NOT NULL OR op IS NULL OR op NOT IN ('review_decision','comment_post','comment_reply','send_submit')
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text
   OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact original review receipt required' USING ERRCODE='22023'; END IF;
  IF op IN ('review_decision','send_submit') THEN
   o:=convay_private.studio_lookup_round_receipt(p_tenant,r,ver,op,req);
  ELSE
   o:=convay_private.studio_lookup_comment_receipt(p_tenant,r,ver,req);
  END IF;
 ELSE
  PERFORM convay_private.studio_parse_revision(exp);
  IF args->'round_version' IS DISTINCT FROM to_jsonb(ver) THEN RAISE EXCEPTION 'Exact round required' USING ERRCODE='22023'; END IF;
  IF op='review_decision' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('decision','reason','note','impact','round_version'))
    OR jsonb_typeof(args->'decision') IS DISTINCT FROM 'string'
    OR EXISTS(SELECT 1 FROM jsonb_each(args) e WHERE e.key IN ('reason','note','impact') AND jsonb_typeof(e.value) NOT IN ('string','null'))
   THEN RAISE EXCEPTION 'Invalid decision arguments' USING ERRCODE='22023'; END IF;
   -- Current React includes impact in the reason as well as a separate hint.
   -- Confirm the hint is represented rather than silently discarding data.
   impact:=NULLIF(convay_private.studio_js_trim(args->>'impact'),''); reason:=args->>'reason';
   IF impact IS NOT NULL THEN
    suffix:=' | Impact: '||impact;
    IF reason IS NULL OR right(reason,length(suffix)) IS DISTINCT FROM suffix
    OR (args->>'decision'<>'approved' AND NULLIF(convay_private.studio_js_trim(left(reason,length(reason)-length(suffix))),'') IS NULL)
    THEN RAISE EXCEPTION 'Decision impact is not represented in reason' USING ERRCODE='22023'; END IF;
   END IF;
   o:=convay_private.studio_review_decision(p_tenant,r,ver,req,exp,jsonb_build_object('decision',args->>'decision','reason',reason,'note',args->>'note'));
  ELSE
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('body','item_id','item_title','parent_comment_id','round_version'))
    OR jsonb_typeof(args->'body') IS DISTINCT FROM 'string'
    OR EXISTS(SELECT 1 FROM jsonb_each(args) e WHERE e.key IN ('item_id','item_title','parent_comment_id') AND jsonb_typeof(e.value) NOT IN ('string','null'))
   THEN RAISE EXCEPTION 'Invalid comment arguments' USING ERRCODE='22023'; END IF;
   item:=COALESCE(args->>'item_id',r);
   IF length(item) NOT BETWEEN 1 AND 180 OR item<>btrim(item) THEN RAISE EXCEPTION 'Invalid item anchor' USING ERRCODE='22023'; END IF;
   IF args->>'parent_comment_id' IS NOT NULL THEN
    IF args->>'parent_comment_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    THEN RAISE EXCEPTION 'Invalid parent comment identity' USING ERRCODE='22023'; END IF;
    parent_id:=(args->>'parent_comment_id')::uuid;
   END IF;
   IF (op='comment_reply') IS DISTINCT FROM (parent_id IS NOT NULL) THEN RAISE EXCEPTION 'Comment/reply identity mismatch' USING ERRCODE='22023'; END IF;
   -- item_title is display context only; identity is always resolved from the
   -- immutable snapshot by the existing transaction and foreign-key guards.
   o:=convay_private.studio_post_comment(p_tenant,r,ver,req,exp,item,parent_id,args->>'body');
  END IF;
 END IF;
 IF o->>'code'='UNKNOWN_COMMIT' THEN
  RETURN o||jsonb_build_object('operation',op);
 END IF;
 IF o->'ok' IS DISTINCT FROM 'true'::jsonb OR o->'committed' IS DISTINCT FROM 'true'::jsonb
 OR o->>'outcome' IS DISTINCT FROM 'committed' OR o->>'request_id' IS DISTINCT FROM req::text
 OR o->>'root_id' IS DISTINCT FROM r OR o->'version_no' IS DISTINCT FROM to_jsonb(ver)
 OR o->>'tenant_id' IS DISTINCT FROM p_tenant::text OR o->>'actor_id' IS DISTINCT FROM a::text
 OR jsonb_typeof(o->'data') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Review commit identity mismatch' USING ERRCODE='23514'; END IF;
 d:=o->'data'; business_state:=COALESCE(o->>'review_status',o->>'status');
 IF business_state NOT IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 THEN RAISE EXCEPTION 'Invalid committed review state' USING ERRCODE='23514'; END IF;
 IF op IN ('comment_post','comment_reply') THEN
  IF o->>'operation' IS DISTINCT FROM 'comment_post' OR (op='comment_reply') IS DISTINCT FROM (d->>'parent_comment_id' IS NOT NULL)
  THEN RAISE EXCEPTION 'Original comment operation mismatch' USING ERRCODE='40001'; END IF;
 ELSE
  IF o->>'operation' IS DISTINCT FROM op THEN RAISE EXCEPTION 'Original review operation mismatch' USING ERRCODE='40001'; END IF;
 END IF;
 -- Transport status is not an approval status. Preserve original business
 -- state separately and normalize both direct and recovered acknowledgments.
 d:=(d-'status')||jsonb_build_object('approval_status',business_state,'round_version',ver,'committed',true);
 RETURN o||jsonb_build_object('operation',op,'status','committed','review_status',business_state,'data',d);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_review_mutation(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- C07 browser wire contract. The renderer/transport supplies verified bytes
-- outside the browser envelope; this function is never granted to API roles.
-- Validate the full browser manifest before the existing atomic transaction.
CREATE FUNCTION convay_private.studio_dispatch_submit(p_tenant uuid,p_request jsonb,p_presentation jsonb,p_artifact_path text,p_storage_version text,p_artifact_bytes bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); req uuid; r text; ver int; exp jsonb; args jsonb; d jsonb; v convay_private.studio_versions; mode text; k text; expected jsonb; got jsonb; o jsonb; state text;
BEGIN
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k1 WHERE k1 NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid submission wire envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized submission required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;exp:=p_request->'expected_revision';args:=p_request->'args';mode:=args->>'self_approve_mode';
 PERFORM convay_private.studio_parse_revision(exp);
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k1 WHERE k1 NOT IN ('to_user_ids','cc_user_ids','subject','message','template_key','template_revision','content_sha256','item_ids','library_link_ids','staged_upload_ids','self_approve_mode'))
 OR NOT (args ? 'self_approve_mode') OR (mode IS NOT NULL AND (jsonb_typeof(args->'self_approve_mode') IS DISTINCT FROM 'string' OR mode NOT IN ('sole','partial')))
 THEN RAISE EXCEPTION 'Invalid submission wire arguments' USING ERRCODE='22023'; END IF;
 FOREACH k IN ARRAY ARRAY['to_user_ids','cc_user_ids','item_ids','library_link_ids','staged_upload_ids'] LOOP
  IF jsonb_typeof(args->k) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Missing submission manifest' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(args->k) x WHERE jsonb_typeof(x) IS DISTINCT FROM 'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 180)
  THEN RAISE EXCEPTION 'Invalid submission manifest identity' USING ERRCODE='22023'; END IF;
 END LOOP;
 IF mode IS NOT NULL AND (NOT (args->'to_user_ids' ? a::text) OR (mode='sole') IS DISTINCT FROM (jsonb_array_length(args->'to_user_ids')=1))
 THEN RAISE EXCEPTION 'Self approval mode does not match exact To set' USING ERRCODE='22023'; END IF;
 -- Same lock order as the underlying immutable request transaction.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':send_submit:'||req::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND created_by=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 IF v.state='Draft' THEN
  d:=convay_private.studio_read_draft(p_tenant,r,ver);
 ELSE
  IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL OR NOT EXISTS(SELECT 1 FROM convay_private.studio_requests z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no=ver AND z.actor_id=a AND z.operation='send_submit' AND z.request_id=req)
  THEN RAISE EXCEPTION 'Exact original submission required' USING ERRCODE='42501'; END IF;
  SELECT content INTO STRICT d FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 END IF;
 FOREACH k IN ARRAY ARRAY['item_ids','library_link_ids','staged_upload_ids'] LOOP
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO got FROM jsonb_array_elements_text(args->k) x;
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO expected FROM (
   SELECT e->>CASE k WHEN 'staged_upload_ids' THEN 'upload_id' ELSE 'id' END AS x
   FROM jsonb_array_elements(CASE k WHEN 'item_ids' THEN d->'items' WHEN 'library_link_ids' THEN d->'links' ELSE d->'staged_attachments' END) e
  ) ids;
  IF got IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Submission manifest changed: %',k USING ERRCODE='40001'; END IF;
 END LOOP;
 o:=convay_private.studio_submit_review(p_tenant,r,ver,req,exp,(args-ARRAY['item_ids','library_link_ids','staged_upload_ids','self_approve_mode'])||jsonb_build_object('self_approve',mode IS NOT NULL),p_presentation,p_artifact_path,p_storage_version,p_artifact_bytes);
 state:=o->>'status';
 IF o->'ok' IS DISTINCT FROM 'true'::jsonb OR o->'committed' IS DISTINCT FROM 'true'::jsonb OR o->>'outcome' IS DISTINCT FROM 'committed'
 OR o->>'request_id' IS DISTINCT FROM req::text OR o->>'operation' IS DISTINCT FROM 'send_submit'
 OR o->>'root_id' IS DISTINCT FROM r OR o->'version_no' IS DISTINCT FROM to_jsonb(ver)
 OR state NOT IN ('Pending Approval','Partially Approved','Approved') THEN RAISE EXCEPTION 'Submission receipt mismatch' USING ERRCODE='23514'; END IF;
 RETURN o||jsonb_build_object('status','committed','review_status',state,'data',((o->'data')-'status')||jsonb_build_object('approval_status',state,'round_version',ver,'committed',true));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_submit(uuid,jsonb,jsonb,text,text,bytea) FROM PUBLIC,anon,authenticated,service_role;


-- C12 terminal-version archive/restore, separate from revision creation.
-- Preserve immutable snapshots, votes, attachment pins and original status.
-- No public grant or capability activation.
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_operation_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_operation_round CHECK(operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore'));
ALTER TABLE convay_private.studio_events DROP CONSTRAINT studio_events_action_round;
ALTER TABLE convay_private.studio_events ADD CONSTRAINT studio_events_action_round CHECK(action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore'));
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_outcome_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_outcome_round CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND
 CASE WHEN operation='comment_post' THEN result->>'status' IN ('Pending Approval','Partially Approved')
 WHEN operation IN ('send_submit','review_decision') THEN result->>'status' IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 WHEN operation IN ('version_archive','version_restore') THEN result->>'status' IN ('Approved','Rejected','Revision Requested')
 ELSE result->>'status'='Draft' END
 ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE);

CREATE FUNCTION convay_private.studio_dispatch_terminal_archive(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions;
 prior convay_private.studio_requests; sn convay_private.studio_snapshots; e public.convay_entity_records;
 op text; exp bigint; hash text; marker timestamptz; actor_name text; reason text; payload_next jsonb; o jsonb; n int;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing archive authority required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('version_archive','version_restore','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid archive envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'Authorized archive scope required' USING ERRCODE='42501'; END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 op:=CASE WHEN p_operation='result' THEN args->>'expected_operation' ELSE p_operation END;
 IF op IS NULL OR op NOT IN ('version_archive','version_restore') THEN RAISE EXCEPTION 'Exact archive operation required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL THEN RAISE EXCEPTION 'Authorized terminal version required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||op||':'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation=op AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact archive receipt required' USING ERRCODE='22023'; END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation',op,'root_id',r,'version_no',ver,'retryable',true); END IF;
 ELSE
  exp:=convay_private.studio_parse_revision(p_request->'expected_revision');
  IF op='version_archive' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('soft_archive','reason')) OR args->'soft_archive' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(args->'reason') IS DISTINCT FROM 'string'
    OR length(convay_private.studio_js_trim(args->>'reason')) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Archive reason required' USING ERRCODE='22023'; END IF;
   reason:=convay_private.studio_js_trim(args->>'reason');
  ELSE
   IF args IS DISTINCT FROM '{"restore":true}'::jsonb THEN RAISE EXCEPTION 'Explicit restore required' USING ERRCODE='22023'; END IF;
  END IF;
  hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL THEN
  IF prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR (p_operation<>'result' AND prior.input_hash IS DISTINCT FROM hash)
  THEN RAISE EXCEPTION 'Archive receipt identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result||jsonb_build_object('status','committed');
 END IF;
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current registry unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver FOR UPDATE;
 IF v.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Archive revision conflict' USING ERRCODE='40001'; END IF;
 IF v.state NOT IN ('Approved','Rejected','Revision Requested') OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 OR (op='version_archive') IS DISTINCT FROM (v.archived_at IS NULL)
 THEN RAISE EXCEPTION 'Current unbound terminal version required' USING ERRCODE='23514'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Current archive authority required' USING ERRCODE='42501'; END IF;
 PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY x.record_id COLLATE "C" FOR UPDATE;
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r;
 IF n<>1+jsonb_array_length(sn.content->'items') OR EXISTS(SELECT 1 FROM public.convay_entity_records l
 WHERE l.entity_key='bms.meetingAgendaLinks' AND l.payload->>'agenda_id' IN (SELECT x.record_id FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r))
 THEN RAISE EXCEPTION 'Bound agenda or inconsistent tree cannot be archived/restored' USING ERRCODE='23514'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current actor required' USING ERRCODE='42501'; END IF;
 marker:=CASE WHEN op='version_archive' THEN statement_timestamp() END;
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  IF e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM v.state OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL
   OR NULLIF(e.payload->>'archived_at','')::timestamptz IS DISTINCT FROM v.archived_at
   OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(CASE WHEN e.record_id=r THEN sn.content->'root' ELSE (SELECT x FROM jsonb_array_elements(sn.content->'items') x WHERE x->>'id'=e.record_id) END)
  THEN RAISE EXCEPTION 'Registry differs from terminal snapshot' USING ERRCODE='23514'; END IF;
  payload_next:=e.payload||jsonb_build_object('archived_at',marker,'archived_by',CASE WHEN marker IS NOT NULL THEN actor_name END,'updated_at',statement_timestamp(),'updated_by',actor_name);
  INSERT INTO convay_private.studio_archive_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,r,ver,e.record_id,e.revision,encode(sha256(convert_to(payload_next::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=payload_next WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_archive_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Archive authority not consumed' USING ERRCODE='40001'; END IF;
 END LOOP;
 UPDATE convay_private.studio_versions SET archived_at=marker,revision=revision+1 WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver RETURNING * INTO v;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status',v.state,'request_id',req,'operation',op,'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,'server_time',statement_timestamp(),'data',jsonb_build_object('approval_status',v.state,'archived_at',marker,'committed',true));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,op,req,r,ver,hash,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,r,ver,a,op,jsonb_build_object('request_id',req,'status_from',v.state,'status_to',v.state,'archived_at',marker,'reason',reason));
 RETURN o||jsonb_build_object('status','committed');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_terminal_archive(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;


-- Preserve one immutable upload identity across a lineage. Only exact links
-- copied from the immediately preceding version may reuse an older upload.
ALTER TABLE convay_private.studio_uploads ADD CONSTRAINT studio_upload_root_identity UNIQUE(tenant_id,root_id,upload_id);
DO $$ DECLARE k text; n int; BEGIN
 SELECT count(*),min(conname) INTO n,k FROM pg_constraint WHERE contype='f' AND conrelid='convay_private.studio_attachment_link'::regclass AND confrelid='convay_private.studio_uploads'::regclass;
 IF n<>1 THEN RAISE EXCEPTION 'Unexpected attachment source constraint';END IF;
 EXECUTE format('ALTER TABLE convay_private.studio_attachment_link DROP CONSTRAINT %I',k);
END $$;
ALTER TABLE convay_private.studio_attachment_link ADD CONSTRAINT studio_staged_lineage_pin FOREIGN KEY(tenant_id,root_id,upload_id) REFERENCES convay_private.studio_uploads(tenant_id,root_id,upload_id) ON DELETE RESTRICT;
CREATE OR REPLACE FUNCTION convay_private.studio_guard_attachment_pin() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_tenant uuid;v_root text;v_version int;v_state text;v_archived timestamptz;u convay_private.studio_uploads%ROWTYPE;
BEGIN
 v_tenant:=CASE WHEN TG_OP='DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
 v_root:=CASE WHEN TG_OP='DELETE' THEN OLD.root_id ELSE NEW.root_id END;
 v_version:=CASE WHEN TG_OP='DELETE' THEN OLD.version_no ELSE NEW.version_no END;
 SELECT state,archived_at INTO v_state,v_archived FROM convay_private.studio_versions WHERE tenant_id=v_tenant AND root_id=v_root AND version_no=v_version;
 IF NOT FOUND OR v_state<>'Draft' OR v_archived IS NOT NULL THEN RAISE EXCEPTION 'Attachment pin is not editable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF TG_OP='UPDATE' AND (NEW.link_id,NEW.tenant_id,NEW.root_id,NEW.version_no,NEW.item_id,NEW.origin,NEW.upload_id,NEW.document_id,NEW.document_version_id,NEW.library_storage_path,NEW.library_storage_version,NEW.linked_at,NEW.linked_by,NEW.sha256,NEW.file_name,NEW.mime_type,NEW.bytes)
 IS DISTINCT FROM (OLD.link_id,OLD.tenant_id,OLD.root_id,OLD.version_no,OLD.item_id,OLD.origin,OLD.upload_id,OLD.document_id,OLD.document_version_id,OLD.library_storage_path,OLD.library_storage_version,OLD.linked_at,OLD.linked_by,OLD.sha256,OLD.file_name,OLD.mime_type,OLD.bytes) THEN
 RAISE EXCEPTION 'Attachment pin identity is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=v_tenant AND root_id=v_root AND upload_id=NEW.upload_id;
  IF NOT FOUND OR u.version_no>v_version OR (u.version_no<v_version AND NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v JOIN convay_private.studio_attachment_link b ON b.tenant_id=v.tenant_id AND b.root_id=v.root_id AND b.version_no=v.base_version WHERE v.tenant_id=v_tenant AND v.root_id=v_root AND v.version_no=v_version AND b.upload_id=NEW.upload_id AND b.origin='staged')) OR u.state<>'verified' OR (u.sha256,u.file_name,u.mime_type,u.bytes) IS DISTINCT FROM (NEW.sha256,NEW.file_name,NEW.mime_type,NEW.bytes) THEN
   RAISE EXCEPTION 'Verified staged file with matching metadata required' USING ERRCODE='23514'; END IF;
 END IF;
 -- Library origin must additionally pass exact current document/version ACL and checksum
 -- in the guarded dispatcher; this trigger does not establish that authority.
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_attachment_object(p_tenant uuid,p_root text,p_version int,p_item text,p_link uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; l convay_private.studio_attachment_link; u convay_private.studio_uploads; o jsonb;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 PERFORM convay_private.studio_require_item(tree,p_item);
 SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item AND link_id=p_link;
 IF NOT FOUND THEN RAISE EXCEPTION 'Attachment unavailable' USING ERRCODE='42501'; END IF;
 IF l.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<=p_version AND upload_id=l.upload_id AND state='verified' FOR SHARE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM storage.objects x JOIN storage.buckets b ON b.id=x.bucket_id WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.version=u.storage_version AND NOT b.public AND x.metadata->>'size'=l.bytes::text AND x.metadata->>'mimetype'=l.mime_type FOR SHARE OF x,b) THEN RAISE EXCEPTION 'Verified staged object unavailable' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('bucket','agenda-staging','storage_path',u.storage_path,'storage_version',u.storage_version,'sha256',l.sha256,'bytes',l.bytes,'mime_type',l.mime_type,'file_name',l.file_name);
 ELSE
  o:=convay_private.studio_library_resolve(p_tenant,l.document_id,l.document_version_id);
  IF (o->>'storage_path',o->>'storage_version',o->>'sha256',o->>'bytes',o->>'mime_type',o->>'file_name') IS DISTINCT FROM (l.library_storage_path,l.library_storage_version,l.sha256,l.bytes::text,l.mime_type,l.file_name) THEN RAISE EXCEPTION 'Pinned Library object changed' USING ERRCODE='23514'; END IF;
  RETURN o||jsonb_build_object('bucket','convay-documents');
 END IF;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_claim_transfer_ticket(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t convay_private.studio_transfer_tickets; h text; u convay_private.studio_uploads; l convay_private.studio_attachment_link;
 v convay_private.studio_versions; r public.convay_entity_records; now_at timestamptz;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 h:=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=h;
 IF NOT FOUND OR t.expires_at<=clock_timestamp() OR (p_method='PUT')<>(t.kind='upload') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 -- Canonical root -> version -> ticket/pin ordering; lock and re-read scope.
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=t.root_id AND tenant_id=t.tenant_id FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM t.actor_id OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR r.payload->>'studio_root_id' IS DISTINCT FROM t.root_id OR r.payload->>'studio_version_no' IS DISTINCT FROM t.version_no::text
  OR NULLIF(r.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM t.actor_id OR v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>r.revision
  OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_view')
  OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_submit') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t.tenant_id
  AND e.record_id=t.item_id AND e.created_by=t.actor_id AND e.payload->>'studio_root_id'=t.root_id AND e.payload->>'studio_version_no'=t.version_no::text
  AND e.payload->>'approval_status'='Draft' AND NULLIF(e.payload->>'archived_at','') IS NULL FOR SHARE) THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=h FOR UPDATE;
 now_at:=clock_timestamp();
 IF NOT FOUND OR t.expires_at<=now_at OR (t.kind='upload' AND t.consumed_at IS NOT NULL) THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 IF t.kind='upload' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no
   AND upload_id=t.upload_id AND creator_id=t.actor_id AND reserved_item_id=t.item_id AND state='reserved' FOR UPDATE;
  IF NOT FOUND OR (u.storage_path,u.bytes,u.mime_type,u.sha256) IS DISTINCT FROM (t.storage_path,t.bytes,t.mime_type,t.sha256)
   OR NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id=t.bucket AND NOT b.public AND b.file_size_limit BETWEEN t.bytes AND 15728640)
   OR EXISTS(SELECT 1 FROM storage.objects x WHERE x.bucket_id=t.bucket AND x.name=t.storage_path) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
  END IF;
  UPDATE convay_private.studio_transfer_tickets SET consumed_at=now_at WHERE ticket_hash=h;
 ELSE
  SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no
   AND item_id=t.item_id AND link_id=t.link_id FOR SHARE;
  IF NOT FOUND OR (l.bytes,l.mime_type,l.sha256) IS DISTINCT FROM (t.bytes,t.mime_type,t.sha256) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
  END IF;
  IF l.origin='staged' THEN
   IF t.bucket<>'agenda-staging' OR NOT EXISTS(SELECT 1 FROM convay_private.studio_uploads x WHERE x.tenant_id=t.tenant_id AND x.root_id=t.root_id
    AND x.version_no<=t.version_no AND x.upload_id=l.upload_id AND x.state='verified' AND x.storage_path=t.storage_path AND x.storage_version=t.storage_version FOR SHARE) THEN
    RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
  ELSE
   -- Recheck exact current document ACL for the persisted ticket actor, not
   -- merely their generic doc_view permission. No legacy or foreign grant.
   IF t.bucket<>'convay-documents' OR (l.library_storage_path,l.library_storage_version) IS DISTINCT FROM (t.storage_path,t.storage_version)
    OR NOT convay_private.studio_library_actor_allowed(t.tenant_id,t.actor_id,l.document_id)
    OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records a JOIN public.convay_entity_records b
      ON b.entity_key='bms.docversions' AND b.tenant_id=a.tenant_id AND b.record_id=l.document_version_id
      AND b.payload->>'document_id'=a.record_id AND b.payload->>'version_id'=b.record_id
      WHERE a.entity_key='bms.documents' AND a.tenant_id=t.tenant_id AND a.record_id=l.document_id
       AND a.payload->>'approval_status'='Approved' AND NULLIF(a.payload->>'archived_at','') IS NULL AND COALESCE(a.payload->>'workflow_status','')<>'Archived'
       AND b.payload->>'approval_status'='Approved' AND NULLIF(b.payload->>'archived_at','') IS NULL AND b.payload->>'checksum'=t.sha256 FOR SHARE OF a,b)
    OR NOT EXISTS(SELECT 1 FROM public.convay_document_content c WHERE c.id='file:'||l.document_id||':'||l.document_version_id
      AND c.document_id=l.document_id AND c.version_id=l.document_version_id AND c.content_type='original_file'
      AND c.storage_path=t.storage_path AND c.size=t.bytes AND c.mime_type=t.mime_type FOR SHARE) THEN
    RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM storage.objects x JOIN storage.buckets b ON b.id=x.bucket_id AND NOT b.public
    WHERE x.bucket_id=t.bucket AND x.name=t.storage_path AND x.version=t.storage_version
    AND x.metadata->>'size'=t.bytes::text AND x.metadata->>'mimetype'=t.mime_type FOR SHARE OF x,b) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN jsonb_build_object('tenant_id',t.tenant_id,'actor_id',t.actor_id,'root_id',t.root_id,'version_no',t.version_no,'item_id',t.item_id,
  'kind',t.kind,'upload_id',t.upload_id,'link_id',t.link_id,'bucket',t.bucket,'storage_path',t.storage_path,'storage_version',t.storage_version,
  'bytes',t.bytes,'mime_type',t.mime_type,'sha256',t.sha256,'expires_at',t.expires_at);
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_read_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb; h record; p jsonb; meta jsonb; snaps jsonb:='[]'; comments jsonb:='[]'; timeline jsonb:='[]';
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 meta:=root->'agenda_studio';
 FOR h IN SELECT version_no FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<p_version ORDER BY version_no LOOP
  p:=convay_private.studio_project_frozen_tree(p_tenant,p_root,h.version_no);
  snaps:=snaps||(p->'root'->'agenda_studio'->'snapshots');
  comments:=comments||(p->'root'->'agenda_studio'->'comments');
  timeline:=timeline||(p->'root'->'agenda_studio'->'timeline');
 END LOOP;
 root:=root||jsonb_build_object('agenda_studio',meta||jsonb_build_object('staged_attachments',staged,'snapshots',snaps,'comments',comments,'timeline',timeline));
 IF meta->'lifecycle_reopened'='true'::jsonb THEN root:=root||jsonb_build_object('approval_status','Reopened'); END IF;
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version);
END $$;

ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_operation_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_operation_round CHECK(operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore','version_create','version_reopen'));
ALTER TABLE convay_private.studio_events DROP CONSTRAINT studio_events_action_round;
ALTER TABLE convay_private.studio_events ADD CONSTRAINT studio_events_action_round CHECK(action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore','version_create','version_reopen'));

CREATE FUNCTION convay_private.studio_dispatch_revision(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions; sn convay_private.studio_snapshots;
 prior convay_private.studio_requests; e public.convay_entity_records; op text; exp bigint; hash text; actor_name text; reason text; payload_next jsonb; meta jsonb; frozen jsonb;
 o jsonb; n int; next_ver int; target bigint; root_rev bigint; pin record; h jsonb; rec jsonb; saved jsonb;
BEGIN
 IF p_operation IS NULL OR p_operation NOT IN ('version_create','version_reopen','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid revision envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'Authorized revision scope required' USING ERRCODE='42501'; END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 op:=CASE WHEN p_operation='result' THEN args->>'expected_operation' ELSE p_operation END;
 IF op IS NULL OR op NOT IN ('version_create','version_reopen') THEN RAISE EXCEPTION 'Exact revision operation required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS DISTINCT FROM 'maker' THEN RAISE EXCEPTION 'Authorized source maker required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||op||':'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation=op AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact source receipt required' USING ERRCODE='22023';END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'code','UNKNOWN_COMMIT','status','unknown','outcome','unknown','request_id',req,'operation',op,'root_id',r,'version_no',ver,'retryable',true); END IF;
 ELSE
  exp:=convay_private.studio_parse_revision(p_request->'expected_revision');
  IF args->'from_version' IS DISTINCT FROM to_jsonb(ver) THEN RAISE EXCEPTION 'Exact source version required' USING ERRCODE='22023'; END IF;
  IF op='version_create' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('from_version','from_status','target_status'))
   OR args->>'from_status' NOT IN ('Approved','Rejected','Revision Requested') OR args->>'target_status' IS DISTINCT FROM (CASE WHEN args->>'from_status'='Revision Requested' THEN 'Revision Requested' ELSE 'Reopened' END)
   THEN RAISE EXCEPTION 'Invalid revision transition' USING ERRCODE='22023'; END IF;
  ELSE
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('from_version','reason')) OR jsonb_typeof(args->'reason') IS DISTINCT FROM 'string'
   OR length(convay_private.studio_js_trim(args->>'reason'))>4000 THEN RAISE EXCEPTION 'Invalid reopen reason' USING ERRCODE='22023';END IF;
   reason:=convay_private.studio_js_trim(args->>'reason');
  END IF;
  hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL THEN
  IF prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR (p_operation<>'result' AND prior.input_hash IS DISTINCT FROM hash)
   THEN RAISE EXCEPTION 'Revision receipt identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result||jsonb_build_object('status','committed','draft_status','Draft');
 END IF;
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current registry unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver FOR UPDATE;
 IF v.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Source revision conflict' USING ERRCODE='40001'; END IF;
 IF v.created_by IS DISTINCT FROM a OR v.archived_at IS NOT NULL OR v.state NOT IN ('Approved','Rejected','Revision Requested')
 OR (op='version_create' AND args->>'from_status' IS DISTINCT FROM v.state)
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 THEN RAISE EXCEPTION 'Current terminal source with no newer draft required' USING ERRCODE='23514'; END IF;
 IF v.state='Approved' AND NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing reopen authority required' USING ERRCODE='42501'; END IF;
 PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY x.record_id COLLATE "C" FOR UPDATE;
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r;
 IF n<>1+jsonb_array_length(sn.content->'items') OR EXISTS(SELECT 1 FROM public.convay_entity_records z WHERE z.entity_key='bms.meetingAgendaLinks' AND z.payload->>'agenda_id' IN
 (SELECT x.record_id FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r))
 THEN RAISE EXCEPTION 'Bound agenda or inconsistent source tree' USING ERRCODE='23514'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current maker required' USING ERRCODE='42501';END IF;
 next_ver:=ver+1;
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,base_version,state,created_by,revision) VALUES(p_tenant,r,next_ver,ver,'Draft',a,v.revision+1);
 meta:=sn.content->'root'->'agenda_studio';
 -- Revalidate exact frozen recipients under current authorization; never
 -- silently replace a revoked checker or copy a changed Library pin.
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(sn.content->'root'->>'governance_body_id',''),sn.content->'root'->>'confidentiality',
 (SELECT COALESCE(jsonb_agg(x->>'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_to') x),
 (SELECT COALESCE(jsonb_agg(x->>'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_cc') x));
 meta:=convay_private.studio_clear_template(meta||jsonb_build_object('business_version',next_ver,'round_version',next_ver,'round_decisions','[]'::jsonb,
 'recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'staged_attachments','[]'::jsonb,
 'approved_version',NULL,'lifecycle_reopened',op='version_reopen' OR v.state<>'Revision Requested'));
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  frozen:=CASE WHEN e.record_id=r THEN sn.content->'root' ELSE (SELECT x FROM jsonb_array_elements(sn.content->'items') x WHERE x->>'id'=e.record_id) END;
  IF frozen IS NULL OR e.created_by IS DISTINCT FROM a OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM v.state OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL OR NULLIF(e.payload->>'archived_at','') IS NOT NULL
   OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(frozen)
  THEN RAISE EXCEPTION 'Source registry differs from frozen version' USING ERRCODE='23514'; END IF;
  h:=COALESCE(e.payload->'approval_history','[]');
  IF jsonb_typeof(h)<>'array' THEN RAISE EXCEPTION 'Invalid approval history' USING ERRCODE='23514';END IF;
  payload_next:=e.payload||jsonb_build_object('studio_version_no',next_ver,'approval_status','Draft','meeting_readiness','In Review','updated_at',statement_timestamp(),'updated_by',actor_name,
   'approval_history',h||jsonb_build_array(jsonb_build_object('status','Draft','prev_status',v.state,'action','new_version_draft','actor',actor_name,'actor_id',a,'at',statement_timestamp(),'reason',reason)));
  IF e.record_id=r THEN payload_next:=payload_next||jsonb_build_object('agenda_studio',meta);END IF;
  target:=CASE WHEN e.record_id=r THEN greatest(e.revision+1,v.revision+1) ELSE e.revision+1 END;
  INSERT INTO convay_private.studio_revision_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,r,ver,e.record_id,e.revision,target,encode(sha256(convert_to(payload_next::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=payload_next WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Revision authority not consumed' USING ERRCODE='40001'; END IF;
  IF e.record_id=r THEN root_rev:=target;END IF;
 END LOOP;
 UPDATE convay_private.studio_versions SET revision=root_rev WHERE tenant_id=p_tenant AND root_id=r AND version_no=next_ver;
 IF (SELECT count(*) FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver)<>jsonb_array_length(sn.content->'links')+jsonb_array_length(sn.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Frozen attachment associations diverged' USING ERRCODE='23514';END IF;
 INSERT INTO convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes)
 SELECT tenant_id,root_id,next_ver,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes
 FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 FOR pin IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=next_ver ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,r,next_ver,pin.item_id,pin.link_id);
 END LOOP;
 saved:=convay_private.studio_read_draft(p_tenant,r,next_ver);
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status','Draft','request_id',req,'operation',op,'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',root_rev::text,'server_time',statement_timestamp(),
 'data',saved||jsonb_build_object('version_no',next_ver,'base_version_no',ver,'approval_status',saved->'root'->>'approval_status','committed',true));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,op,req,r,ver,hash,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,r,next_ver,a,op,jsonb_build_object('request_id',req,'base_version_no',ver,'status_from',v.state,'status_to','Draft','reason',reason));
 RETURN o||jsonb_build_object('status','committed','draft_status','Draft');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_revision(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;


-- Proposed exact source compatibility for C10. Must be rehearsed against the
-- complete authoritative legacy catalog before release. Ordinary writes keep
-- their original checks and revision rule; only an unforgeable private intent
-- validated against the maker, terminal source and next-version row qualifies.
DO $$
DECLARE f text; s text; old text; replacement text; p regprocedure;
BEGIN
 FOREACH f IN ARRAY ARRAY['guard_agenda_role_and_parent_approval','guard_approved_agenda_content','enforce_entity_state_transition'] LOOP
  p:=to_regprocedure('convay_private.'||f||'()');
  IF p IS NULL THEN RAISE EXCEPTION 'Required legacy guard missing: %',f;END IF;
  s:=pg_get_functiondef(p);
  old:=CASE WHEN f='enforce_entity_state_transition' THEN E'begin\n  if tg_op = \'UPDATE\' then' WHEN f='guard_approved_agenda_content' THEN E'BEGIN\n  IF OLD.entity_key = \'bms.agenda\'' ELSE E'BEGIN\n IF OLD.entity_key <> \'bms.agenda\'' END;
  replacement:=left(old,strpos(old,E'\n'))||E' IF TG_OP=\'UPDATE\' THEN\n  IF OLD.entity_key=\'bms.agenda\' AND OLD.payload ? \'studio_root_id\' THEN\n   IF convay_private.studio_revision_intent_target(OLD,NEW) IS NOT NULL THEN RETURN NEW; END IF;\n  END IF;\n END IF;\n'||substring(old from strpos(old,E'\n')+1);
  IF strpos(s,old)=0 OR length(s)-length(replace(s,old,''))<>length(old) THEN RAISE EXCEPTION 'Legacy guard source mismatch: %',f;END IF;
  EXECUTE replace(s,old,replacement);
 END LOOP;
 p:=to_regprocedure('convay_private.track_entity_change()');IF p IS NULL THEN RAISE EXCEPTION 'Registry tracker missing';END IF;
 s:=pg_get_functiondef(p);old:='new.revision:=old.revision+1;';
 replacement:='new.revision:=COALESCE(convay_private.studio_revision_intent_target(OLD,NEW),old.revision+1);';
 IF strpos(s,old)=0 OR length(s)-length(replace(s,old,''))<>length(old) THEN RAISE EXCEPTION 'Registry tracker source mismatch';END IF;
 EXECUTE replace(s,old,replacement);
END $$;

-- C13: trusted server-only context, provider authorization and request leases.
-- No provider configuration or active grants are seeded. No prompts or outputs
-- are persisted. The Edge gateway authenticates the actual bearer before using
-- the service-only public adapter; all resource checks occur here.
CREATE TABLE convay_private.studio_ai_processing (
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK(provider IN ('gemini','openai')),
 model text NOT NULL CHECK(model ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'),
 enabled boolean NOT NULL DEFAULT false,
 attachment_analysis_enabled boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,provider,model)
);
CREATE TABLE convay_private.studio_ai_leases (
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 request_id uuid NOT NULL,
 tenant_id uuid NOT NULL,root_id text NOT NULL,version_no int NOT NULL,item_id text NOT NULL,
 item_revision bigint NOT NULL,root_revision bigint NOT NULL,
 provider text NOT NULL,model text NOT NULL,
 context_scope text NOT NULL CHECK(context_scope IN ('current_item','full_agenda','attachments_authorized')),
 started_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,finished_at timestamptz,
 attachment_ids jsonb, attachment_manifest_sha256 text,
 PRIMARY KEY(actor_id,request_id),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions ON DELETE RESTRICT,
 CHECK(expires_at=started_at+interval '60 seconds'),
 CHECK(finished_at IS NULL OR finished_at>=started_at)
);
CREATE INDEX studio_ai_lease_time_idx ON convay_private.studio_ai_leases(actor_id,started_at);
ALTER TABLE convay_private.studio_ai_processing ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_ai_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_ai_processing,convay_private.studio_ai_leases FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_ai_models(p_actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('provider',p.provider,'model',p.model,'attachment_analysis_enabled',p.attachment_analysis_enabled)),'[]')
 FROM convay_private.studio_ai_processing p
 JOIN convay_private.studio_tenant_activation a ON a.tenant_id=p.tenant_id AND a.enabled
 JOIN convay_private.studio_runtime_contract c ON c.singleton AND c.phase1_enabled
 WHERE p.enabled AND convay_private.studio_user_has_grant(p.tenant_id,p_actor,'agd_view')
 AND convay_private.studio_user_has_grant(p.tenant_id,p_actor,'agd_submit')
$$;
CREATE FUNCTION convay_private.studio_ai_context(p_actor uuid,p_root text,p_version int,p_item text,p_revision bigint,p_provider text,p_model text,p_scope text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tenants uuid[]; t uuid; v convay_private.studio_versions; rr public.convay_entity_records;
 it public.convay_entity_records; ctx jsonb; items jsonb; body_id text; conf text;
BEGIN
 IF p_actor IS NULL OR p_root IS NULL OR length(p_root) NOT BETWEEN 1 AND 180 OR p_item IS NULL OR length(p_item) NOT BETWEEN 1 AND 180
 OR p_version IS NULL OR p_version<1 OR p_revision IS NULL OR p_revision<1 OR p_scope IS NULL OR p_scope NOT IN ('current_item','full_agenda','attachments_authorized')
 OR p_provider IS NULL OR p_provider NOT IN ('gemini','openai') OR p_model IS NULL OR p_model !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'
 THEN RAISE EXCEPTION 'Invalid AI context identity' USING ERRCODE='22023'; END IF;
 SELECT array_agg(DISTINCT z.tenant_id) INTO tenants FROM convay_private.studio_versions z
 JOIN convay_private.studio_ai_processing p ON p.tenant_id=z.tenant_id AND p.enabled AND p.provider=p_provider AND p.model=p_model
 WHERE (p_scope<>'attachments_authorized' OR p.attachment_analysis_enabled) AND z.root_id=p_root AND z.version_no=p_version AND z.created_by=p_actor AND z.state='Draft' AND z.archived_at IS NULL
 AND convay_private.studio_tenant_enabled(z.tenant_id)
 AND convay_private.studio_user_has_grant(z.tenant_id,p_actor,'agd_view') AND convay_private.studio_user_has_grant(z.tenant_id,p_actor,'agd_submit');
 IF COALESCE(cardinality(tenants),0)<>1 THEN RAISE EXCEPTION 'AI context not authorized' USING ERRCODE='42501'; END IF;
 t:=tenants[1];
 SELECT * INTO rr FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t AND record_id=p_root FOR SHARE;
 IF NOT FOUND OR rr.created_by IS DISTINCT FROM p_actor OR rr.payload->>'studio_root_id' IS DISTINCT FROM p_root OR rr.payload->>'studio_version_no' IS DISTINCT FROM p_version::text
 OR rr.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(rr.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'AI draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=p_root AND version_no=p_version FOR SHARE;
 IF v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>rr.revision THEN RAISE EXCEPTION 'AI draft changed' USING ERRCODE='40001'; END IF;
 body_id:=NULLIF(rr.payload->>'governance_body_id','');conf:=rr.payload->>'confidentiality';
 IF conf IS NULL OR conf NOT IN ('Public','Internal')
 OR NOT convay_private.studio_recipient_eligible(t,p_actor,p_actor,body_id,conf,'cc')
 THEN RAISE EXCEPTION 'AI classification/scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO it FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t AND record_id=p_item AND created_by=p_actor
 AND payload->>'studio_root_id'=p_root AND payload->>'studio_version_no'=p_version::text AND payload->>'approval_status'='Draft'
 AND NULLIF(payload->>'archived_at','') IS NULL FOR SHARE;
 IF NOT FOUND OR COALESCE(it.payload->>'confidentiality',conf) NOT IN ('Public','Internal') THEN RAISE EXCEPTION 'AI item unavailable' USING ERRCODE='42501'; END IF;
 IF it.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'AI item revision changed' USING ERRCODE='40001'; END IF;
 -- Only approved writing fields are returned. No attachments, URLs, recipient
 -- profiles, email addresses, arbitrary client text, or unrelated records.
 ctx:=jsonb_build_object('title',it.payload->>'agenda_title','purpose',it.payload->>'purpose',
 'priority',it.payload->>'priority','confidentiality',COALESCE(it.payload->>'confidentiality',conf),
 'proposedDecision',it.payload->>'proposed_decision','financialImpact',it.payload->>'financial_impact',
 'currentDescription',COALESCE(it.payload->>'description',''));
 IF p_scope='full_agenda' THEN
  PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=t AND x.payload->>'studio_root_id'=p_root ORDER BY x.record_id COLLATE "C" FOR SHARE;
  IF EXISTS(SELECT 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=t AND x.payload->>'studio_root_id'=p_root
    AND (x.created_by IS DISTINCT FROM p_actor OR x.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR x.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(x.payload->>'archived_at','') IS NOT NULL OR COALESCE(x.payload->>'confidentiality',conf) NOT IN ('Public','Internal')))
  THEN RAISE EXCEPTION 'Expanded AI context denied' USING ERRCODE='42501'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('title',x.payload->>'agenda_title','description',x.payload->>'description','purpose',x.payload->>'purpose','level',x.payload->'agenda_level')
   ORDER BY (x.payload->>'agenda_level')::int,x.payload->>'parent_agenda_id',(x.payload->>'display_order')::int,x.record_id),'[]') INTO items
  FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=t AND x.payload->>'studio_root_id'=p_root;
  ctx:=ctx||jsonb_build_object('fullAgenda',items);
 END IF;
 IF length(ctx::text)>24000 THEN RAISE EXCEPTION 'AI context exceeds approved limit' USING ERRCODE='22023'; END IF;
 RETURN jsonb_build_object('tenant_id',t,'root_revision',v.revision::text,'item_revision',it.revision::text,'context',ctx);
END $$;
CREATE FUNCTION convay_private.studio_ai_begin(p_actor uuid,p_request uuid,p_root text,p_version int,p_item text,p_revision bigint,p_provider text,p_model text,p_scope text,p_confirm boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE ctx jsonb; now_at timestamptz:=clock_timestamp();
BEGIN
 IF p_request IS NULL OR p_actor IS NULL OR (p_scope IN ('full_agenda','attachments_authorized') AND p_confirm IS DISTINCT FROM true) THEN RAISE EXCEPTION 'Explicit AI request/consent required' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 IF EXISTS(SELECT 1 FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND request_id=p_request)
 OR EXISTS(SELECT 1 FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND finished_at IS NULL AND expires_at>now_at)
 OR (SELECT count(*) FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND started_at>now_at-interval '60 seconds')>=10
 THEN RAISE EXCEPTION 'AI request limit or replay' USING ERRCODE='P0001'; END IF;
 ctx:=convay_private.studio_ai_context(p_actor,p_root,p_version,p_item,p_revision,p_provider,p_model,p_scope);
 now_at:=clock_timestamp();
 INSERT INTO convay_private.studio_ai_leases(actor_id,request_id,tenant_id,root_id,version_no,item_id,item_revision,root_revision,provider,model,context_scope,started_at,expires_at)
 VALUES(p_actor,p_request,(ctx->>'tenant_id')::uuid,p_root,p_version,p_item,p_revision,(ctx->>'root_revision')::bigint,p_provider,p_model,p_scope,now_at,now_at+interval '60 seconds');
 RETURN ctx;
END $$;
-- The service adapter resolves exact consented links, not browser paths or content.
CREATE FUNCTION convay_private.studio_ai_attachment_claims(p_actor uuid,p_request uuid,p_ids jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE l convay_private.studio_ai_leases; pin convay_private.studio_attachment_link;
 ctx jsonb; claims jsonb:='[]'; o jsonb; ident text; ids jsonb; manifest text; total bigint:=0;
 seen uuid[]:='{}'; old_sub text:=current_setting('request.jwt.claim.sub',true);
 old_claims text:=current_setting('request.jwt.claims',true);
BEGIN
 IF jsonb_typeof(p_ids) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Exact attachment IDs required' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(p_ids) NOT BETWEEN 1 AND 5 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_ids) x WHERE jsonb_typeof(x)<>'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 160)
 OR (SELECT count(DISTINCT x) FROM jsonb_array_elements_text(p_ids) x)<>jsonb_array_length(p_ids)
 THEN RAISE EXCEPTION 'Invalid attachment selection' USING ERRCODE='22023'; END IF;
 SELECT jsonb_agg(x ORDER BY x COLLATE "C") INTO ids FROM jsonb_array_elements_text(p_ids) x;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 SELECT * INTO l FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND request_id=p_request FOR UPDATE;
 IF NOT FOUND OR l.context_scope<>'attachments_authorized' OR l.finished_at IS NOT NULL OR l.expires_at<=clock_timestamp()
 OR (l.attachment_ids IS NOT NULL AND l.attachment_ids IS DISTINCT FROM ids)
 THEN RAISE EXCEPTION 'Attachment lease unavailable' USING ERRCODE='42501'; END IF;
 ctx:=convay_private.studio_ai_context(p_actor,l.root_id,l.version_no,l.item_id,l.item_revision,l.provider,l.model,l.context_scope);
 IF ctx->>'tenant_id' IS DISTINCT FROM l.tenant_id::text OR ctx->>'root_revision' IS DISTINCT FROM l.root_revision::text
 THEN RAISE EXCEPTION 'Attachment context changed' USING ERRCODE='40001'; END IF;
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated')::text,true);
 IF auth.uid() IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Actor unavailable' USING ERRCODE='42501'; END IF;
 FOR ident IN SELECT jsonb_array_elements_text(ids) LOOP
  IF (SELECT count(*) FROM convay_private.studio_attachment_link x WHERE x.tenant_id=l.tenant_id AND x.root_id=l.root_id AND x.version_no=l.version_no AND x.item_id=l.item_id AND (x.link_id::text=ident OR (x.origin='library' AND x.document_id=ident)))<>1
  THEN RAISE EXCEPTION 'Exact attachment unavailable' USING ERRCODE='42501'; END IF;
  SELECT * INTO STRICT pin FROM convay_private.studio_attachment_link x WHERE x.tenant_id=l.tenant_id AND x.root_id=l.root_id AND x.version_no=l.version_no AND x.item_id=l.item_id AND (x.link_id::text=ident OR (x.origin='library' AND x.document_id=ident)) FOR SHARE;
  IF pin.link_id=ANY(seen) OR pin.mime_type NOT IN ('application/pdf','text/plain','text/csv','application/csv','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation') THEN RAISE EXCEPTION 'Attachment extraction unavailable' USING ERRCODE='22023'; END IF;
  seen:=array_append(seen,pin.link_id);total:=total+pin.bytes;
  IF total>15728640 THEN RAISE EXCEPTION 'Attachment byte budget exceeds approved limit' USING ERRCODE='22023'; END IF;
  IF pin.origin='library' AND NOT EXISTS(SELECT 1 FROM public.convay_entity_records d WHERE d.entity_key='bms.documents' AND d.tenant_id=l.tenant_id AND d.record_id=pin.document_id AND d.payload->>'confidentiality' IN ('Public','Internal') FOR SHARE)
  THEN RAISE EXCEPTION 'Attachment classification denied' USING ERRCODE='42501'; END IF;
  o:=convay_private.studio_attachment_object(l.tenant_id,l.root_id,l.version_no,l.item_id,pin.link_id);
  claims:=claims||jsonb_build_array(o||jsonb_build_object('tenant_id',l.tenant_id,'actor_id',p_actor,'root_id',l.root_id,'version_no',l.version_no,'item_id',l.item_id,'kind','verify','upload_id',pin.upload_id,'document_id',pin.document_id,'document_version_id',pin.document_version_id,'expires_at',l.expires_at));
 END LOOP;
 manifest:=encode(sha256(convert_to(claims::text,'UTF8')),'hex');
 IF l.attachment_manifest_sha256 IS NOT NULL AND l.attachment_manifest_sha256 IS DISTINCT FROM manifest THEN RAISE EXCEPTION 'Attachment manifest changed' USING ERRCODE='40001'; END IF;
 UPDATE convay_private.studio_ai_leases SET attachment_ids=ids,attachment_manifest_sha256=manifest WHERE actor_id=p_actor AND request_id=p_request;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN claims;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_ai_attachment_claims(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.convay_agenda_ai_attachment_claims(p_actor uuid,p_request uuid,p_ids jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_attachment_claims(p_actor,p_request,p_ids) $$;
REVOKE ALL ON FUNCTION public.convay_agenda_ai_attachment_claims(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_ai_attachment_claims(uuid,uuid,jsonb) TO service_role;

CREATE FUNCTION convay_private.studio_ai_finish(p_actor uuid,p_request uuid,p_verify boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE l convay_private.studio_ai_leases; ctx jsonb; valid boolean:=false;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL THEN RAISE EXCEPTION 'Exact AI lease required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 SELECT * INTO l FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND request_id=p_request FOR UPDATE;
 IF NOT FOUND OR l.finished_at IS NOT NULL THEN RETURN false; END IF;
 IF p_verify IS TRUE AND l.expires_at>clock_timestamp() THEN
  BEGIN
   ctx:=convay_private.studio_ai_context(p_actor,l.root_id,l.version_no,l.item_id,l.item_revision,l.provider,l.model,l.context_scope);
   valid:=(ctx->>'tenant_id')=l.tenant_id::text AND (ctx->>'root_revision')=l.root_revision::text;
   IF valid AND l.context_scope='attachments_authorized' THEN
    IF l.attachment_manifest_sha256 IS NULL THEN valid:=false;
    ELSE PERFORM convay_private.studio_ai_attachment_claims(p_actor,p_request,l.attachment_ids); END IF;
   END IF;
  EXCEPTION WHEN insufficient_privilege OR serialization_failure OR invalid_parameter_value THEN valid:=false;
  END;
 END IF;
 UPDATE convay_private.studio_ai_leases SET finished_at=clock_timestamp() WHERE actor_id=p_actor AND request_id=p_request;
 RETURN valid;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_ai_models(uuid),convay_private.studio_ai_context(uuid,text,int,text,bigint,text,text,text),
 convay_private.studio_ai_begin(uuid,uuid,text,int,text,bigint,text,text,text,boolean),convay_private.studio_ai_finish(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- The Edge server authenticates the bearer with Auth getUser. These private
-- service adapters accept only a server-verified actor, not browser JWT claims.
CREATE FUNCTION public.convay_agenda_ai_models(p_actor uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_models(p_actor) $$;
CREATE FUNCTION public.convay_agenda_ai_begin(p_actor uuid,p_request uuid,p_root text,p_version int,p_item text,p_revision text,p_provider text,p_model text,p_scope text,p_confirm boolean) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_begin(p_actor,p_request,p_root,p_version,p_item,convay_private.studio_parse_revision(to_jsonb(p_revision)),p_provider,p_model,p_scope,p_confirm) $$;
CREATE FUNCTION public.convay_agenda_ai_finish(p_actor uuid,p_request uuid,p_verify boolean) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_finish(p_actor,p_request,p_verify) $$;
REVOKE ALL ON FUNCTION public.convay_agenda_ai_models(uuid),public.convay_agenda_ai_begin(uuid,uuid,text,int,text,text,text,text,text,boolean),public.convay_agenda_ai_finish(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_ai_models(uuid),public.convay_agenda_ai_begin(uuid,uuid,text,int,text,text,text,text,text,boolean),public.convay_agenda_ai_finish(uuid,uuid,boolean) TO service_role;

-- Candidate integration of existing Phase 2 private handlers with the exact A09
-- RPC. Keep the existing company activation gate and disable the review phase
-- by default. No claim of full C05/C07 or Phase 3 readiness.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_workflow_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION convay_private.studio_resolve_review_context(p_operation text,p_request jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); hint uuid; r text; ver int; candidates uuid[]; resolved uuid; original_op text;
BEGIN
 IF a IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('draft_read','version_read_exact','version_list','version_compare','comments_read','notifications_resolve','review_decision','comment_post','comment_reply','version_create','version_reopen','version_archive','version_restore','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR (p_request->>'version_no' IS NULL AND p_operation NOT IN ('draft_read','version_list'))
 OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 THEN RAISE EXCEPTION 'Exact review scope required' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'Invalid tenant context' USING ERRCODE='22023'; END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
 IF p_operation='result' THEN
  original_op:=p_request->'args'->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('send_submit','review_decision','comment_post','comment_reply','version_create','version_reopen','version_archive','version_restore')
  THEN RAISE EXCEPTION 'Review receipt operation required' USING ERRCODE='22023'; END IF;
 END IF;
 SELECT array_agg(DISTINCT v.tenant_id) INTO candidates FROM convay_private.studio_versions v
 WHERE v.root_id=r AND (hint IS NULL OR v.tenant_id=hint)
 AND (v.version_no=ver OR (ver IS NULL AND (p_operation='version_list'
 OR (p_operation='draft_read' AND v.version_no=(SELECT max(n.version_no) FROM convay_private.studio_versions n WHERE n.tenant_id=v.tenant_id AND n.root_id=r)))))
 AND convay_private.studio_frozen_capacity(v.tenant_id,r,v.version_no,a) IS NOT NULL;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized review required' USING ERRCODE='42501'; END IF;
 RETURN candidates[1];
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_review_context(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_review_entry(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t uuid; op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
BEGIN
 t:=convay_private.studio_resolve_review_context(p_operation,p_request);
 IF op IN ('version_create','version_reopen') THEN RETURN convay_private.studio_dispatch_revision(t,p_operation,p_request);END IF;
 IF op IN ('version_archive','version_restore') THEN RETURN convay_private.studio_dispatch_terminal_archive(t,p_operation,p_request);END IF;
 IF p_operation IN ('review_decision','comment_post','comment_reply','result') THEN RETURN convay_private.studio_dispatch_review_mutation(t,p_operation,p_request);END IF;
 RETURN convay_private.studio_dispatch_frozen_read(t,p_operation,p_request);
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  -- These phase flags remain false until the missing certified send/storage and
  -- consumer integration exists. Operation names never confer action authority.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false);
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;

-- Candidate C05 signed transfer boundary. No hosted activation, no bucket
-- creation, no public storage grants and no changes to existing wire receipts.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN private_transfer_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION public.convay_agenda_transfer_issue(p_root text,p_version int,p_item text,p_kind text,p_upload uuid DEFAULT NULL,p_link uuid DEFAULT NULL,p_tenant uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 q:=jsonb_build_object('root_id',p_root,'version_no',p_version,'tenant_id',p_tenant);
 t:=convay_private.studio_resolve_tenant_context('attachment_read',q);
 IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Private transfer not activated' USING ERRCODE='42501'; END IF;
 RETURN convay_private.studio_issue_transfer_ticket(t,p_root,p_version,p_item,p_kind,p_upload,p_link);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_transfer_issue(text,int,text,text,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_transfer_issue(text,int,text,text,uuid,uuid,uuid) TO authenticated;

-- A trusted Edge process alone can redeem a ticket. The database derives the
-- actor, tenant, provider path and metadata from the ticket, never browser JSON.
CREATE FUNCTION public.convay_agenda_transfer_claim(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET')
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 SELECT x.tenant_id INTO t FROM convay_private.studio_transfer_tickets x
 WHERE x.ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF t IS NULL OR NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 q:=convay_private.studio_claim_transfer_ticket(p_token,p_method);
 IF q->>'tenant_id' IS DISTINCT FROM t::text OR NOT convay_private.studio_tenant_enabled(t)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 RETURN q;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_transfer_claim(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_transfer_claim(text,text) TO service_role;

-- C15 first consumer slice: enforce exact approved snapshot pins in the
-- existing meeting relationship transaction. No new grant, no public route,
-- no legacy policy replacement and no historical backfill.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase3_meeting_binding_enabled boolean NOT NULL DEFAULT false;

CREATE FUNCTION convay_private.studio_validate_meeting_pin(p_link public.convay_entity_records)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t uuid:=p_link.tenant_id; r text; mid text; ver int; h text;
 root public.convay_entity_records; m public.convay_entity_records; v convay_private.studio_versions;
 s convay_private.studio_snapshots; x jsonb; l convay_private.studio_attachment_link;
 u convay_private.studio_uploads; p convay_private.studio_publications; frozen jsonb;
BEGIN
 IF a IS NULL OR t IS NULL OR p_link.entity_key IS DISTINCT FROM 'bms.meetingAgendaLinks'
 OR p_link.payload->>'id' IS DISTINCT FROM p_link.record_id
 OR NOT convay_private.studio_tenant_enabled(t)
 OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_binding_enabled)
 OR NOT convay_private.studio_user_has_grant(t,a,'agd_view')
 OR NOT (convay_private.studio_user_has_grant(t,a,'mtg_create') OR convay_private.studio_user_has_grant(t,a,'mtg_update'))
 THEN RAISE EXCEPTION 'Authorized meeting binding unavailable' USING ERRCODE='42501';END IF;
 r:=p_link.payload->>'agenda_id';mid:=p_link.payload->>'meeting_id';h:=p_link.payload->>'approved_content_sha256';
 IF r IS NULL OR r='' OR r<>btrim(r) OR mid IS NULL OR mid='' OR mid<>btrim(mid)
 OR jsonb_typeof(p_link.payload->'approved_version_no') IS DISTINCT FROM 'number'
 OR p_link.payload->>'approved_version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_link.payload->'approved_content_sha256') IS DISTINCT FROM 'string' OR h !~ '^[0-9a-f]{64}$'
 OR (p_link.payload ? 'snapshot_sha256' AND p_link.payload->>'snapshot_sha256' IS DISTINCT FROM h)
 THEN RAISE EXCEPTION 'Exact approved version and content checksum required' USING ERRCODE='22023';END IF;
 ver:=(p_link.payload->>'approved_version_no')::int;
 -- Match existing meeting batch's meeting -> agenda lock order. Reopen and
 -- archive both lock the agenda root before checking for bound links.
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=mid AND tenant_id=t FOR UPDATE;
 IF NOT FOUND OR m.payload->>'meeting_id' IS DISTINCT FROM mid OR m.payload->>'approval_status' NOT IN ('Draft','Pending Approval')
 OR (m.created_by IS DISTINCT FROM a AND NOT convay_private.studio_user_has_grant(t,a,'mtg_update'))
 THEN RAISE EXCEPTION 'Authorized editable meeting required' USING ERRCODE='42501';END IF;
 SELECT * INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=r AND tenant_id=t FOR UPDATE;
 IF NOT FOUND OR root.payload->>'studio_root_id' IS DISTINCT FROM r
 OR root.payload->>'studio_version_no' IS DISTINCT FROM ver::text
 OR root.payload->>'approval_status' IS DISTINCT FROM 'Approved'
 OR NULLIF(root.payload->>'parent_agenda_id','') IS NOT NULL OR NULLIF(root.payload->>'archived_at','') IS NOT NULL
 OR root.payload->>'meeting_readiness' IS DISTINCT FROM 'Meeting Ready'
 OR NULLIF(root.payload->>'governance_body_id','') IS NULL
 OR m.payload->>'governance_body_id' IS DISTINCT FROM root.payload->>'governance_body_id'
 THEN RAISE EXCEPTION 'Current approved, ready, same-body Studio root required' USING ERRCODE='23514';END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=r AND version_no=ver FOR SHARE;
 IF NOT FOUND OR v.state IS DISTINCT FROM 'Approved' OR v.archived_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=t AND z.root_id=r AND z.version_no>ver)
 OR convay_private.studio_frozen_capacity(t,r,ver,a) IS NULL
 THEN RAISE EXCEPTION 'Exact eligible approved version required' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=t AND root_id=r AND version_no=ver;
 frozen:=convay_private.studio_project_frozen_snapshot(t,r,ver)->'snapshot';
 IF s.content_sha256 IS DISTINCT FROM h OR frozen->>'approval_status' IS DISTINCT FROM 'Approved'
 OR frozen->>'content_sha256' IS DISTINCT FROM h
 OR convay_private.studio_hash_row(root.payload) IS DISTINCT FROM convay_private.studio_hash_row(s.content->'root')
 THEN RAISE EXCEPTION 'Approved snapshot content mismatch' USING ERRCODE='40001';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
  WHERE o.bucket_id='agenda-artifacts' AND o.name=s.artifact_path AND o.version=s.presentation->>'storage_version'
   AND o.metadata->>'mimetype'='application/pdf' FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Pinned printable artifact unavailable' USING ERRCODE='23503';END IF;
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t AND e.payload->>'studio_root_id'=r ORDER BY e.record_id COLLATE "C" FOR SHARE;
 IF (SELECT count(*) FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t AND e.payload->>'studio_root_id'=r)<>1+jsonb_array_length(s.content->'items')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(s.content->'items') i
  LEFT JOIN public.convay_entity_records e ON e.entity_key='bms.agenda' AND e.tenant_id=t AND e.record_id=i->>'id'
  WHERE e.record_id IS NULL OR e.payload->>'approval_status' IS DISTINCT FROM 'Approved'
   OR e.payload->>'studio_root_id' IS DISTINCT FROM r OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text
   OR NULLIF(e.payload->>'archived_at','') IS NOT NULL OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(i))
 THEN RAISE EXCEPTION 'Approved descendant tree changed' USING ERRCODE='23514';END IF;
 -- Publication and provider version must be verified, not inferred from a
 -- queued job or the latest Library version.
 IF (SELECT count(*) FROM convay_private.studio_attachment_link WHERE tenant_id=t AND root_id=r AND version_no=ver)
 <>jsonb_array_length(s.content->'links')+jsonb_array_length(s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Frozen attachment count mismatch' USING ERRCODE='23514';END IF;
 FOR x IN SELECT value FROM jsonb_array_elements((s.content->'links')||(s.content->'staged_attachments')) LOOP
  SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=t AND root_id=r AND version_no=ver AND link_id=(x->>'id')::uuid FOR SHARE;
  IF NOT FOUND OR l.item_id IS DISTINCT FROM x->>'agenda_id' OR l.sha256 IS DISTINCT FROM x->>'sha256' OR l.origin IS DISTINCT FROM x->>'origin'
  THEN RAISE EXCEPTION 'Frozen attachment identity changed' USING ERRCODE='23514';END IF;
  IF l.origin='staged' THEN
   SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t AND root_id=r AND upload_id=l.upload_id AND state='verified' FOR SHARE;
   IF NOT FOUND OR u.upload_id::text IS DISTINCT FROM x->>'upload_id' OR u.sha256 IS DISTINCT FROM l.sha256 OR NOT EXISTS(
    SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    WHERE o.bucket_id='agenda-staging' AND o.name=u.storage_path AND o.version=u.storage_version
    AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type FOR SHARE OF o,b)
   THEN RAISE EXCEPTION 'Staged pin unavailable' USING ERRCODE='23503';END IF;
   SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=t AND upload_id=l.upload_id AND root_id=r AND state='registered' FOR SHARE;
   IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records d JOIN public.convay_entity_records dv
    ON dv.entity_key='bms.docversions' AND dv.tenant_id=d.tenant_id AND dv.record_id=p.document_version_id AND dv.payload->>'document_id'=d.record_id
    JOIN public.convay_document_content c ON c.document_id=d.record_id AND c.version_id=dv.record_id AND c.content_type='original_file'
    JOIN storage.objects o ON o.bucket_id='convay-documents' AND o.name=c.storage_path
    JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    WHERE d.entity_key='bms.documents' AND d.tenant_id=t AND d.record_id=p.document_id
     AND d.payload->>'approval_status'='Approved' AND dv.payload->>'approval_status'='Approved'
     AND NULLIF(d.payload->>'archived_at','') IS NULL AND NULLIF(dv.payload->>'archived_at','') IS NULL
     AND dv.payload->>'checksum'=l.sha256 AND c.size=l.bytes AND c.mime_type=l.mime_type
     AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type AND NULLIF(o.version,'') IS NOT NULL FOR SHARE OF d,dv,c,o,b)
   THEN RAISE EXCEPTION 'Exact approved document publication incomplete' USING ERRCODE='23503';END IF;
  ELSE
   IF (l.document_id,l.document_version_id) IS DISTINCT FROM (x->>'document_id',x->>'document_version_id')
   OR NOT convay_private.studio_library_actor_allowed(t,a,l.document_id)
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records d JOIN public.convay_entity_records dv ON dv.entity_key='bms.docversions' AND dv.tenant_id=d.tenant_id
     AND dv.record_id=l.document_version_id AND dv.payload->>'document_id'=d.record_id
    JOIN public.convay_document_content c ON c.document_id=d.record_id AND c.version_id=dv.record_id AND c.content_type='original_file'
    JOIN storage.objects o ON o.bucket_id='convay-documents' AND o.name=c.storage_path JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    WHERE d.entity_key='bms.documents' AND d.tenant_id=t AND d.record_id=l.document_id
     AND d.payload->>'approval_status'='Approved' AND dv.payload->>'approval_status'='Approved'
     AND NULLIF(d.payload->>'archived_at','') IS NULL AND NULLIF(dv.payload->>'archived_at','') IS NULL
     AND dv.payload->>'checksum'=l.sha256 AND c.storage_path=l.library_storage_path AND o.version=l.library_storage_version
     AND c.size=l.bytes AND c.mime_type=l.mime_type AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type FOR SHARE OF d,dv,c,o,b)
   THEN RAISE EXCEPTION 'Exact Library pin unavailable' USING ERRCODE='42501';END IF;
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records z WHERE z.entity_key='bms.meetingAgendaLinks' AND z.tenant_id=t
  AND z.payload->>'meeting_id'=mid AND z.payload->>'agenda_id'=r AND z.record_id<>p_link.record_id)
 THEN RAISE EXCEPTION 'Duplicate meeting agenda selection' USING ERRCODE='23505';END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_validate_meeting_pin(public.convay_entity_records) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false; review_token convay_private.studio_review_write_authority; archive_token convay_private.studio_archive_write_authority; revision_target bigint;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 -- Only the exact C15 path may introduce a Studio meeting link. All legacy
 -- link constraints, registry RLS and existing meeting guards remain active.
 IF TG_OP='INSERT' AND NEW.entity_key='bms.meetingAgendaLinks' AND
  (protected OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  PERFORM convay_private.studio_validate_meeting_pin(NEW);
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (OLD.entity_key='bms.meetingAgendaLinks' OR NEW.entity_key='bms.meetingAgendaLinks') AND
  (protected OR OLD.payload ? 'approved_version_no' OR OLD.payload ? 'approved_content_sha256' OR OLD.payload ? 'snapshot_sha256'
   OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  RAISE EXCEPTION 'Existing immutable Studio link cannot be rebound' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND OLD.entity_key='bms.meetingAgendaLinks' AND protected THEN
  -- Only the existing draft owner with a current edit grant may unlink an
  -- unsubmitted planning record. Published/live/closed pins remain immutable.
  IF a IS NULL OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'mtg_update')
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records m WHERE m.entity_key='bms.meetings'
    AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.payload->>'meeting_id'
    AND m.created_by=a AND m.payload->>'approval_status'='Draft' FOR SHARE)
  THEN RAISE EXCEPTION 'Frozen meeting link cannot be removed' USING ERRCODE='42501'; END IF;
  RETURN OLD;
 END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;

 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  revision_target:=convay_private.studio_revision_intent_target(OLD,NEW);
  IF revision_target IS NOT NULL THEN
   IF NEW.revision IS DISTINCT FROM revision_target THEN RAISE EXCEPTION 'Revision tracker did not record exact version advance' USING ERRCODE='40001'; END IF;
   DELETE FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.record_id=OLD.record_id;
   RETURN NEW;
  END IF;
 END IF;
 -- C12 never changes content or review decisions; consume a one-row intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_archive_write_authority m
  WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
  RETURNING * INTO archive_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['archived_at','archived_by','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['archived_at','archived_by','updated_at','updated_by'])
    OR OLD.payload->>'approval_status' NOT IN ('Approved','Rejected','Revision Requested')
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
    OR convay_private.studio_frozen_capacity(OLD.tenant_id,archive_token.root_id,archive_token.version_no,a) IS NULL
   THEN RAISE EXCEPTION 'Invalid exact archive authority' USING ERRCODE='42501'; END IF;
   RETURN NEW;
  END IF;
 END IF;
 -- Review authority is separate from the Phase 1 maker-only write intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.state_from=OLD.payload->>'approval_status' AND m.state_to=NEW.payload->>'approval_status'
   AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex') RETURNING * INTO review_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by'])
    OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=review_token.tenant_id AND v.root_id=review_token.root_id AND v.version_no=review_token.version_no AND v.state=review_token.state_from AND v.archived_at IS NULL)
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') THEN RAISE EXCEPTION 'Invalid exact review write authority' USING ERRCODE='42501'; END IF;
   IF review_token.state_from='Draft' THEN
    IF review_token.state_to<>'Pending Approval' OR OLD.created_by IS DISTINCT FROM a OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit') THEN RAISE EXCEPTION 'Invalid submission authority' USING ERRCODE='42501'; END IF;
   ELSE
    IF review_token.state_from NOT IN ('Pending Approval','Partially Approved') OR review_token.state_to NOT IN ('Partially Approved','Approved','Rejected','Revision Requested')
     OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
     OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=review_token.tenant_id AND r.root_id=review_token.root_id AND r.version_no=review_token.version_no AND r.user_id=a AND r.kind='to')
     OR convay_private.studio_frozen_capacity(review_token.tenant_id,review_token.root_id,review_token.version_no,a) IS NULL
     OR (review_token.state_to='Revision Requested' AND NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_review')) THEN RAISE EXCEPTION 'Invalid checker authority' USING ERRCODE='42501'; END IF;
   END IF;
   RETURN NEW;
  END IF;
 END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_registry_mutation() FROM PUBLIC,anon,authenticated,service_role;

-- C05 exact browser contract: the catalog contains only current authorized
-- approved versions with verified content. Bounded pages preserve exact IDs.
CREATE FUNCTION convay_private.studio_project_library_catalog(p_tenant uuid,p_query text,p_cursor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE page jsonb; items jsonb:='[]'; cursor_id text:=p_cursor; docs jsonb; vers jsonb; iterations int:=0; next_cursor text;
BEGIN
 LOOP
  page:=convay_private.studio_list_library(p_tenant,p_query,cursor_id);
  items:=items||(page->'items');next_cursor:=page->>'cursor';iterations:=iterations+1;
  -- Current React asks for a complete catalog using args={}. Explicit search
  -- and cursor callers get the original page contract. Never truncate silently.
  EXIT WHEN p_cursor IS NOT NULL OR p_query IS NOT NULL OR next_cursor IS NULL;
  IF iterations>=20 THEN RAISE EXCEPTION 'Library exceeds complete-catalog limit; use scoped pagination' USING ERRCODE='22023';END IF;
  IF next_cursor IS NOT DISTINCT FROM cursor_id THEN RAISE EXCEPTION 'Library cursor did not advance' USING ERRCODE='23514';END IF;
  cursor_id:=next_cursor;
 END LOOP;
 SELECT COALESCE(jsonb_agg(z.doc ORDER BY z.doc->>'id'),'[]') INTO docs FROM (
  SELECT DISTINCT jsonb_build_object('id',d.record_id,'doc_id',d.record_id,'doc_name',d.payload->>'doc_name',
   'file_name',d.payload->>'file_name','content_type','file','approval_status','Approved',
   'confidentiality',d.payload->>'confidentiality','workflow_status',d.payload->>'workflow_status','tenant_id',p_tenant) doc
  FROM jsonb_array_elements(items) i JOIN public.convay_entity_records d ON d.entity_key='bms.documents' AND d.tenant_id=p_tenant AND d.record_id=i->>'document_id'
 ) z;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',v.record_id,'version_id',v.record_id,'document_id',v.payload->>'document_id',
  'version_number',v.payload->'version_number','approval_status','Approved','checksum',i->>'sha256','file_name',i->>'file_name',
  'mime_type',i->>'mime_type','size',i->'bytes','has_content',true,'content_missing',false,'tenant_id',p_tenant)
 ORDER BY v.record_id),'[]') INTO vers FROM jsonb_array_elements(items) i
 JOIN public.convay_entity_records v ON v.entity_key='bms.docversions' AND v.tenant_id=p_tenant AND v.record_id=i->>'document_version_id';
 RETURN jsonb_build_object('items',items,'documents',docs,'versions',vers,'cursor',next_cursor);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_library_catalog(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_resolve_tenant_context(p_operation text,p_request jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); hint uuid; result uuid; candidates uuid[];
DECLARE requested_root text; ver int; req uuid; orig_op text;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.user_id=actor AND p.account_status='active') THEN
  RAISE EXCEPTION 'Active authenticated account required' USING ERRCODE='42501';
 END IF;
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR p_operation IS NULL THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 IF p_request ? 'tenant_id' AND p_request->'tenant_id'<>'null'::jsonb THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
   RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023';
  END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 IF p_request->>'root_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
   OR (p_request->>'version_no' IS NULL AND p_operation NOT IN ('draft_read','attachment_list_library'))
   OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$')) THEN
   RAISE EXCEPTION 'Exact root and version required' USING ERRCODE='22023';
  END IF;
  requested_root:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
  SELECT array_agg(v.tenant_id) INTO candidates FROM convay_private.studio_versions v
   WHERE v.root_id=requested_root AND v.created_by=actor AND (hint IS NULL OR v.tenant_id=hint)
   AND (v.version_no=ver OR (ver IS NULL AND p_operation IN ('draft_read','attachment_list_library') AND v.state='Draft' AND v.archived_at IS NULL))
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_submit');
 ELSE
  SELECT array_agg(m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
   WHERE m.user_id=actor AND (hint IS NULL OR m.tenant_id=hint)
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_submit');
  -- Before root assignment, an exact result lookup can resolve an unambiguous
  -- original receipt for the current actor. It never selects another user's scope.
  IF cardinality(candidates)>1 AND p_operation='result'
   AND p_request->>'request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   AND p_request->'args'->>'expected_operation'='setup_create'
   AND p_request->'args'->>'lookup_request_id'=p_request->>'request_id' THEN
   req:=(p_request->>'request_id')::uuid;orig_op:='setup_create';
   SELECT array_agg(r.tenant_id) INTO candidates FROM convay_private.studio_requests r
    WHERE r.tenant_id=ANY(candidates) AND r.actor_id=actor AND r.operation=orig_op AND r.request_id=req;
  END IF;
 END IF;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company context required' USING ERRCODE='42501'; END IF;
 result:=candidates[1];
 PERFORM convay_private.studio_require_maker(result);
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1_internal(p_tenant uuid,p_operation text,p_request jsonb,p_trusted_transfer boolean,p_storage_version text,p_stored_bytes bytea,p_office_proof jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid; req uuid; root text; ver int; exp jsonb; a jsonb; d jsonb; prior jsonb; v convay_private.studio_versions; op text:=p_operation; keys text[]; err text; code text; msg text; mutation boolean; original_op text;
BEGIN
 actor:=convay_private.studio_require_maker(p_tenant);
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','args','tenant_id'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 -- A tenant hint never grants authority; match only the already validated server scope.
 IF p_request ? 'tenant_id' AND p_request->'tenant_id' <> 'null'::jsonb
 AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Tenant context mismatch' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;a:=p_request->'args';root:=p_request->>'root_id';exp:=NULLIF(p_request->'expected_revision','null'::jsonb);
 IF root IS NOT NULL AND (jsonb_typeof(p_request->'root_id')<>'string' OR length(root) NOT BETWEEN 1 AND 180 OR root<>btrim(root)) THEN RAISE EXCEPTION 'Invalid root identity' USING ERRCODE='22023'; END IF;
 IF p_request->>'version_no' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'version_no')<>'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'Invalid version identity' USING ERRCODE='22023'; END IF;
  ver:=(p_request->>'version_no')::int;
 END IF;
 IF op IS NULL THEN RAISE EXCEPTION 'Operation required' USING ERRCODE='22023'; END IF;
 mutation:=op IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm');
 keys:=CASE op
 WHEN 'capabilities' THEN ARRAY[]::text[]
 WHEN 'result' THEN ARRAY['lookup_request_id','expected_operation','expected_version_no']
 WHEN 'setup_create' THEN ARRAY['title','to_user_ids','cc_user_ids']
 WHEN 'setup_update' THEN ARRAY['title','to_user_ids','cc_user_ids']
 WHEN 'draft_read' THEN ARRAY[]::text[]
 WHEN 'draft_list' THEN ARRAY['query','limit','offset']
 WHEN 'draft_save_batch' THEN ARRAY['items','cover']
 WHEN 'item_mutate' THEN ARRAY['action','source_id','target_parent_id','target_order','title','revisions']
 WHEN 'recipients_search' THEN ARRAY['query','body_id','confidentiality','kind','cursor']
 WHEN 'attachment_list_library' THEN ARRAY['query','cursor']
 WHEN 'attachment_reserve' THEN ARRAY['item_id','file_name','mime_type','bytes','sha256']
 WHEN 'attachment_complete' THEN ARRAY['item_id','upload_id','file_name','mime_type','bytes','sha256','storage_path']
 WHEN 'attachment_link' THEN ARRAY['item_id','origin','upload_id','document_id','document_version_id','link_id','linked_at','linked_by','is_primary','display_order','invalidate_template_confirmed']
 WHEN 'attachment_unlink' THEN ARRAY['item_id','link_id','origin','upload_id','document_id','document_version_id','invalidate_template_confirmed']
 WHEN 'attachment_read' THEN ARRAY['item_id','link_id','upload_id']
 WHEN 'template_confirm' THEN ARRAY['template_key','template_revision','content_sha256']
 ELSE NULL END;
 IF keys IS NULL THEN RAISE EXCEPTION 'Operation outside Phase 1' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(a) k WHERE NOT(k=ANY(keys))) THEN RAISE EXCEPTION 'Unknown operation argument' USING ERRCODE='22023'; END IF;
 -- C05: accept the existing React metadata hints without making them
 -- authority. Keep p_request untouched for exact immutable receipt hashing.
 IF op IN ('attachment_link','attachment_unlink') THEN
  IF a ? 'invalidate_template_confirmed' AND a->'invalidate_template_confirmed' IS DISTINCT FROM 'true'::jsonb THEN
   RAISE EXCEPTION 'Template confirmation must be invalidated' USING ERRCODE='22023';END IF;
  IF op='attachment_link' THEN
   IF (a ? 'link_id' AND (jsonb_typeof(a->'link_id') IS DISTINCT FROM 'string' OR length(a->>'link_id') NOT BETWEEN 1 AND 180))
    OR (a ? 'linked_at' AND jsonb_typeof(a->'linked_at') IS DISTINCT FROM 'string')
    OR (a ? 'linked_by' AND jsonb_typeof(a->'linked_by') IS DISTINCT FROM 'string')
    OR (a ? 'is_primary' AND jsonb_typeof(a->'is_primary') IS DISTINCT FROM 'boolean')
    OR (a ? 'display_order' AND (jsonb_typeof(a->'display_order') IS DISTINCT FROM 'number' OR a->>'display_order' !~ '^[1-9][0-9]{0,8}$'))
   THEN RAISE EXCEPTION 'Invalid display-only link metadata' USING ERRCODE='22023';END IF;
   IF NOT (a ? 'origin') AND a ? 'upload_id' THEN a:=a||jsonb_build_object('origin','staged');END IF;
  END IF;
 END IF;
 -- Evidence is an internal argument, never accepted inside the wire envelope.
 IF p_trusted_transfer IS NOT TRUE AND (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='42501';
 END IF;
 IF (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) AND NOT (op='attachment_complete' OR (op='attachment_link' AND a->>'origin'='library')) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='22023';
 END IF;
 IF op='result' THEN
  original_op:=a->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')
  OR a->>'lookup_request_id' IS DISTINCT FROM req::text OR exp IS NOT NULL
  OR ((root IS NULL OR ver IS NULL) AND NOT(original_op='setup_create' AND root IS NULL AND ver IS NULL)) THEN RAISE EXCEPTION 'Exact original request scope required' USING ERRCODE='22023'; END IF;
  IF a ? 'expected_version_no' AND (jsonb_typeof(a->'expected_version_no') IS DISTINCT FROM 'number' OR a->>'expected_version_no' IS DISTINCT FROM ver::text) THEN RAISE EXCEPTION 'Lookup version mismatch' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_lookup_receipt(p_tenant,original_op,req,root,ver);
  IF d->>'code'='UNKNOWN_COMMIT' THEN RETURN d||jsonb_build_object('operation',original_op,'root_id',root,'version_no',ver,'tenant_id',p_tenant,'actor_id',actor,'outcome','unknown','status','unknown'); END IF;
  -- Preserve stored receipt and business state; expose explicit terminal lookup status only on the read adapter.
  IF d->'ok'='true'::jsonb AND d->'committed'='true'::jsonb AND d->>'outcome'='committed' AND d->>'status'='Draft' THEN
   RETURN d||jsonb_build_object('status','committed','draft_status',d->'status');
  END IF;
  -- A definitive rejection must be identical to the original stored failure.
  -- Never turn malformed or unresolved evidence into a terminal outcome.
  RETURN d;
 END IF;
 IF op IN ('capabilities','setup_create') THEN
  IF root IS NOT NULL OR ver IS NOT NULL OR exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected create or capability scope' USING ERRCODE='22023'; END IF;
 ELSIF op IN ('recipients_search','attachment_list_library','draft_list') AND root IS NULL AND ver IS NULL THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
 ELSE
  -- The current React client uses a null version for a fresh working-draft read.
  -- Resolve only the unique active draft owned by this authorized actor. No
  -- historical/latest fallback and no relaxation of mutation/receipt scope.
  IF op IN ('draft_read','attachment_list_library') AND root IS NOT NULL AND ver IS NULL THEN
   SELECT min(version_no) INTO ver FROM convay_private.studio_versions
    WHERE tenant_id=p_tenant AND root_id=root AND created_by=actor AND state='Draft' AND archived_at IS NULL
    HAVING count(*)=1;
   IF ver IS NULL THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
  END IF;
  IF root IS NULL OR ver IS NULL THEN RAISE EXCEPTION 'Exact draft scope required' USING ERRCODE='22023'; END IF;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
 END IF;
 IF NOT mutation THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
  CASE op
   WHEN 'capabilities' THEN d:=jsonb_build_object('enabled',false,'operations','[]'::jsonb,'reason','Candidate not activated');
   WHEN 'draft_read' THEN d:=convay_private.studio_read_draft(p_tenant,root,ver);
   WHEN 'draft_list' THEN d:=convay_private.studio_list_active_drafts(p_tenant,a);
   WHEN 'recipients_search' THEN d:=convay_private.studio_search_recipients(p_tenant,a->>'body_id',a->>'confidentiality',a->>'kind',a->>'query',NULLIF(a->>'cursor','')::uuid);
   WHEN 'attachment_list_library' THEN d:=convay_private.studio_project_library_catalog(p_tenant,a->>'query',a->>'cursor');
   WHEN 'attachment_read' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    IF a ? 'upload_id' AND NOT (a ? 'item_id' OR a ? 'link_id') THEN
     SELECT jsonb_build_object('item_id',x.item_id,'link_id',x.link_id) INTO d FROM convay_private.studio_attachment_link x
     WHERE x.tenant_id=p_tenant AND x.root_id=root AND x.version_no=ver AND x.origin='staged' AND x.upload_id=(a->>'upload_id')::uuid
     ORDER BY x.link_id LIMIT 1;
     IF d IS NULL THEN RAISE EXCEPTION 'Exact staged attachment unavailable' USING ERRCODE='42501';END IF;
     a:=d;
    ELSIF a ? 'upload_id' OR NOT (a ? 'item_id' AND a ? 'link_id') THEN RAISE EXCEPTION 'Exact attachment pin required' USING ERRCODE='22023';END IF;
    d:=convay_private.studio_attachment_object(p_tenant,root,ver,a->>'item_id',(a->>'link_id')::uuid)||jsonb_build_object('item_id',a->>'item_id','link_id',a->>'link_id');
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  RETURN jsonb_build_object('ok',true,'tenant_id',p_tenant,'actor_id',actor,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'status',v.state,'server_time',statement_timestamp(),'data',d);
 END IF;
 IF op<>'setup_create' THEN PERFORM convay_private.studio_parse_revision(exp); END IF;
 prior:=convay_private.studio_request_replay(p_tenant,op,req,p_request,root,ver);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 BEGIN
  IF op<>'setup_create' THEN v:=convay_private.studio_lock_draft(p_tenant,root,ver,exp); END IF;
  CASE op
   WHEN 'setup_create' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_create_draft(p_tenant,a->>'title',a->'to_user_ids',a->'cc_user_ids');root:=d->'root'->>'id';ver:=1;
   WHEN 'setup_update' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_setup_update(p_tenant,root,ver,exp,a->>'title',a->'to_user_ids',a->'cc_user_ids');
   WHEN 'draft_save_batch' THEN d:=convay_private.studio_save_batch(p_tenant,root,ver,exp,a->'items',a->'cover');
   WHEN 'item_mutate' THEN d:=convay_private.studio_apply_hierarchy(p_tenant,root,ver,exp,a);
   WHEN 'attachment_unlink' THEN
    IF NOT EXISTS(SELECT 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=root AND l.version_no=ver
     AND l.item_id=a->>'item_id' AND l.link_id=(a->>'link_id')::uuid
     AND (NOT a ? 'origin' OR a->>'origin'=l.origin) AND (NOT a ? 'upload_id' OR a->>'upload_id'=l.upload_id::text)
     AND (NOT a ? 'document_id' OR a->>'document_id'=l.document_id)
     AND (NOT a ? 'document_version_id' OR a->>'document_version_id'=l.document_version_id))
    THEN RAISE EXCEPTION 'Exact attachment unlink scope mismatch' USING ERRCODE='42501';END IF;
    d:=convay_private.studio_unlink_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'link_id')::uuid);
   WHEN 'attachment_reserve' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    IF jsonb_typeof(a->'bytes') IS DISTINCT FROM 'number' OR a->>'bytes' !~ '^[1-9][0-9]{0,7}$' THEN RAISE EXCEPTION 'Invalid attachment size' USING ERRCODE='22023'; END IF;
    -- Store only the reservation identity, not the provider path or bearer token.
    d:=convay_private.studio_reserve_attachment(p_tenant,root,ver,exp,a->>'item_id',a->>'file_name',a->>'mime_type',(a->>'bytes')::bigint,a->>'sha256')-'storage_path';
   WHEN 'attachment_complete' THEN
    IF p_trusted_transfer IS NOT TRUE OR p_storage_version IS NULL OR p_stored_bytes IS NULL THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    -- Optional wire metadata is a correlation check, never evidence of provider content.
    IF (a ? 'file_name' OR a ? 'mime_type' OR a ? 'bytes' OR a ? 'sha256' OR a ? 'storage_path') AND NOT EXISTS(
     SELECT 1 FROM convay_private.studio_uploads u WHERE u.tenant_id=p_tenant AND u.root_id=root AND u.version_no=ver AND u.upload_id=(a->>'upload_id')::uuid AND u.reserved_item_id=a->>'item_id' AND u.creator_id=actor
     AND (NOT a ? 'file_name' OR a->>'file_name'=u.file_name)
     AND (NOT a ? 'mime_type' OR a->>'mime_type'=u.mime_type)
     AND (NOT a ? 'bytes' OR (jsonb_typeof(a->'bytes')='number' AND a->>'bytes'=u.bytes::text))
     AND (NOT a ? 'sha256' OR a->>'sha256'=u.sha256)
     AND (NOT a ? 'storage_path' OR a->>'storage_path' IN ('',u.storage_path))
     ) THEN RAISE EXCEPTION 'Reservation metadata mismatch' USING ERRCODE='23514'; END IF;
    d:=convay_private.studio_complete_stored_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid,p_storage_version,p_stored_bytes,p_office_proof);
   WHEN 'attachment_link' THEN
    IF a->>'origin'='staged' AND NOT (a ? 'document_id' OR a ? 'document_version_id') THEN
     d:=convay_private.studio_link_staged_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid);
    ELSIF a->>'origin'='library' AND NOT a ? 'upload_id' AND p_trusted_transfer IS TRUE AND p_storage_version IS NOT NULL AND p_stored_bytes IS NOT NULL THEN
     d:=convay_private.studio_link_library_stored(p_tenant,root,ver,exp,a->>'item_id',a->>'document_id',a->>'document_version_id',p_storage_version,p_stored_bytes,p_office_proof);
    ELSE RAISE EXCEPTION 'Certified Library byte transport required' USING ERRCODE='23503'; END IF;
   WHEN 'template_confirm' THEN
    IF jsonb_typeof(a->'template_revision') IS DISTINCT FROM 'number' OR a->>'template_revision' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'Invalid template revision' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_confirm_template(p_tenant,root,ver,exp,a->>'template_key',1,a->>'content_sha256');
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
  RETURN convay_private.studio_store_receipt(p_tenant,op,req,p_request,root,ver,v.revision,d);
 EXCEPTION WHEN SQLSTATE '22023' OR SQLSTATE '22P02' OR SQLSTATE '40001' OR SQLSTATE '23503' OR SQLSTATE '23514' OR SQLSTATE '23505' OR SQLSTATE '42501' THEN
  GET STACKED DIAGNOSTICS err=RETURNED_SQLSTATE;
  IF op='setup_create' THEN root:=NULL;ver:=NULL;v:=NULL; END IF;
  code:=CASE err WHEN '40001' THEN 'CONFLICT' WHEN '23503' THEN 'DEPENDENCY_UNAVAILABLE' WHEN '42501' THEN 'FORBIDDEN' WHEN '23514' THEN 'INVALID_STATE' WHEN '23505' THEN 'CONFLICT' ELSE 'VALIDATION' END;
  msg:=CASE code WHEN 'CONFLICT' THEN 'Draft revision conflict' WHEN 'DEPENDENCY_UNAVAILABLE' THEN 'Required dependency unavailable' WHEN 'FORBIDDEN' THEN 'Operation not permitted' WHEN 'INVALID_STATE' THEN 'Operation is not valid for the current draft state' ELSE 'Invalid operation input' END;
  d:=jsonb_build_object('ok',false,'committed',false,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'tenant_id',p_tenant,'actor_id',actor,'code',code,'message',msg,'status','rejected','retryable',code IN ('CONFLICT','DEPENDENCY_UNAVAILABLE'),'outcome','definitive_noncommit','server_time',statement_timestamp());
  INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result)
  VALUES(p_tenant,actor,op,req,root,ver,encode(sha256(convert_to(p_request::text,'UTF8')),'hex'),d);
  RETURN d;
 END;
END $$;

REVOKE ALL ON FUNCTION convay_private.studio_resolve_tenant_context(text,jsonb),convay_private.studio_dispatch_phase1_internal(uuid,text,jsonb,boolean,text,bytea,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- C05 trusted byte verification. Service-only RPC, invoked by the Edge API
-- after validating the caller's actual bearer with GoTrue. No browser grant.
-- The original request envelope is retained for exact idempotency.
CREATE FUNCTION public.convay_agenda_transfer_verified_operation(
 p_actor uuid,p_operation text,p_request jsonb,p_stage text,
 p_storage_version text DEFAULT NULL,p_bytes_b64 text DEFAULT NULL,p_office_proof jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_sub text:=current_setting('request.jwt.claim.sub',true); old_claims text:=current_setting('request.jwt.claims',true);
 t uuid; r text; ver int; req uuid; args jsonb; prior jsonb; result jsonb; actor uuid;
BEGIN
 IF p_actor IS NULL OR p_operation IS NULL OR p_operation NOT IN ('attachment_complete','attachment_link')
 OR p_stage IS NULL OR p_stage NOT IN ('resolve','commit') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
 OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 THEN RAISE EXCEPTION 'Invalid trusted verification request' USING ERRCODE='22023';END IF;
 args:=p_request->'args';r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;
 IF p_operation='attachment_link' AND (args->>'origin' IS DISTINCT FROM 'library' OR args ? 'upload_id'
  OR NULLIF(args->>'document_id','') IS NULL OR NULLIF(args->>'document_version_id','') IS NULL)
 OR p_operation='attachment_complete' AND (args->>'upload_id' IS NULL OR args->>'upload_id' !~* '^[0-9a-f-]{36}$')
 OR jsonb_typeof(args->'item_id') IS DISTINCT FROM 'string' OR length(args->>'item_id') NOT BETWEEN 1 AND 180
 THEN RAISE EXCEPTION 'Exact verified attachment operation required' USING ERRCODE='22023';END IF;
 IF p_stage='resolve' AND (p_storage_version IS NOT NULL OR p_bytes_b64 IS NOT NULL OR p_office_proof IS NOT NULL)
 OR p_stage='commit' AND (p_storage_version IS NULL OR length(p_storage_version) NOT BETWEEN 1 AND 180 OR p_bytes_b64 IS NULL
  OR length(p_bytes_b64) NOT BETWEEN 4 AND 20971520 OR p_bytes_b64 !~ '^[A-Za-z0-9+/]+={0,2}$' OR length(p_bytes_b64)%4<>0)
 THEN RAISE EXCEPTION 'Invalid trusted provider evidence' USING ERRCODE='22023';END IF;
 PERFORM convay_private.studio_parse_revision(p_request->'expected_revision');
 -- Only the service-role grant can reach this adapter. Scope the effective
 -- principal to the verified user for existing actor-based SQL checks. Restore
 -- the request GUCs before returning; exceptions rollback the local changes.
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated')::text,true);
 actor:=auth.uid();
 IF actor IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Verified actor context unavailable' USING ERRCODE='42501';END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 -- Original receipts are readable with current authorization even if paused.
 prior:=convay_private.studio_request_replay(t,p_operation,req,p_request,r,ver);
 IF prior IS NOT NULL THEN
  result:=jsonb_build_object('receipt',CASE WHEN prior->'ok'='true'::jsonb AND prior->'committed'='true'::jsonb AND prior->>'outcome'='committed' AND prior->>'status'='Draft'
    THEN prior||jsonb_build_object('status','committed','draft_status','Draft') ELSE prior END);
 ELSE
  IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
   THEN RAISE EXCEPTION 'Verified attachment transfer is not activated' USING ERRCODE='42501';END IF;
  IF p_stage='resolve' THEN
   result:=jsonb_build_object('claim',convay_private.studio_resolve_verification_object(t,r,ver,p_request->'expected_revision',args->>'item_id',
    CASE WHEN p_operation='attachment_complete' THEN (args->>'upload_id')::uuid END,
    CASE WHEN p_operation='attachment_link' THEN args->>'document_id' END,
    CASE WHEN p_operation='attachment_link' THEN args->>'document_version_id' END));
  ELSE
   prior:=convay_private.studio_dispatch_phase1_transfer(t,p_operation,p_request,p_storage_version,decode(p_bytes_b64,'base64'),p_office_proof);
   result:=jsonb_build_object('receipt',CASE WHEN prior->'ok'='true'::jsonb AND prior->'committed'='true'::jsonb AND prior->>'outcome'='committed' AND prior->>'status'='Draft'
    THEN prior||jsonb_build_object('status','committed','draft_status','Draft') ELSE prior END);
  END IF;
 END IF;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_transfer_verified_operation(uuid,text,jsonb,text,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_transfer_verified_operation(uuid,text,jsonb,text,text,text,jsonb) TO service_role;

-- C05 candidate browser entry. The provider URL is server-controlled and
-- disabled by default. No actual origin, bucket or tenant is provisioned.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN private_transfer_origin text
 CHECK(private_transfer_origin IS NULL OR private_transfer_origin ~ '^https://[a-z0-9-]+[.]supabase[.]co$'),
 ADD COLUMN c05_browser_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION convay_private.studio_transfer_origin() RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT private_transfer_origin FROM convay_private.studio_runtime_contract WHERE singleton
$$;
CREATE FUNCTION convay_private.studio_c05_browser_enabled(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.studio_tenant_enabled(p_tenant) AND EXISTS(
 SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled AND c05_browser_enabled AND private_transfer_origin IS NOT NULL)
 AND EXISTS(SELECT 1 FROM storage.buckets WHERE id='agenda-staging' AND NOT public AND file_size_limit=15728640)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_transfer_origin(),convay_private.studio_c05_browser_enabled(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Recovery capabilities are distinct from single-use write capabilities.
-- They can only read and compare the already stored object, never overwrite.
CREATE TABLE convay_private.studio_upload_recovery_tickets (
 ticket_hash text PRIMARY KEY CHECK(ticket_hash ~ '^[0-9a-f]{64}$'),
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 upload_id uuid NOT NULL, storage_version text NOT NULL CHECK(storage_version<>''),
 expires_at timestamptz NOT NULL,
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT
);
ALTER TABLE convay_private.studio_upload_recovery_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_upload_recovery_tickets FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX studio_recovery_expiry_idx ON convay_private.studio_upload_recovery_tickets(expires_at);

CREATE FUNCTION convay_private.studio_claim_upload_recovery(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t convay_private.studio_upload_recovery_tickets; u convay_private.studio_uploads; v convay_private.studio_versions; r public.convay_entity_records;
BEGIN
 IF p_method IS DISTINCT FROM 'PUT' OR p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO t FROM convay_private.studio_upload_recovery_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF NOT FOUND OR t.expires_at<=clock_timestamp() OR NOT convay_private.studio_c05_browser_enabled(t.tenant_id) THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t.tenant_id AND record_id=t.root_id FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM t.actor_id OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR r.payload->>'studio_version_no' IS DISTINCT FROM t.version_no::text OR NULLIF(r.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM t.actor_id OR v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>r.revision
 OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_view')
 OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_submit') THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no AND upload_id=t.upload_id AND creator_id=t.actor_id AND state IN ('reserved','verified') FOR SHARE;
 IF NOT FOUND OR (u.state='verified' AND u.storage_version IS DISTINCT FROM t.storage_version)
 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t.tenant_id AND e.record_id=u.reserved_item_id AND e.created_by=t.actor_id AND e.payload->>'studio_root_id'=t.root_id AND e.payload->>'studio_version_no'=t.version_no::text AND e.payload->>'approval_status'='Draft' AND NULLIF(e.payload->>'archived_at','') IS NULL)
 OR NOT EXISTS(SELECT 1 FROM storage.objects x WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.version=t.storage_version AND x.metadata->>'size'=u.bytes::text AND x.metadata->>'mimetype'=u.mime_type)
 OR t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 RETURN jsonb_build_object('kind','verify','tenant_id',t.tenant_id,'actor_id',t.actor_id,'root_id',t.root_id,'version_no',t.version_no,'item_id',u.reserved_item_id,'upload_id',u.upload_id,'file_name',u.file_name,'bucket','agenda-staging','storage_path',u.storage_path,'storage_version',t.storage_version,'bytes',u.bytes,'mime_type',u.mime_type,'sha256',u.sha256,'expires_at',t.expires_at);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_claim_upload_recovery(text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_issue_upload_or_recovery(p_tenant uuid,p_root text,p_version int,p_item text,p_upload uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); u convay_private.studio_uploads; tree jsonb; ver text; raw text; expiry timestamptz;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 PERFORM convay_private.studio_require_item(tree,p_item);
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND upload_id=p_upload AND creator_id=a AND reserved_item_id=p_item AND state IN ('reserved','verified') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Upload unavailable' USING ERRCODE='42501';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='agenda-staging' AND name=u.storage_path) THEN
  RETURN convay_private.studio_issue_transfer_ticket(p_tenant,p_root,p_version,p_item,'upload',p_upload,NULL);
 END IF;
 SELECT x.version INTO ver FROM storage.objects x WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.metadata->>'size'=u.bytes::text AND x.metadata->>'mimetype'=u.mime_type FOR SHARE;
 IF NULLIF(ver,'') IS NULL OR (u.state='verified' AND u.storage_version IS DISTINCT FROM ver) THEN RAISE EXCEPTION 'Stored object mismatch' USING ERRCODE='42501';END IF;
 raw:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');expiry:=clock_timestamp()+interval '5 minutes';
 INSERT INTO convay_private.studio_upload_recovery_tickets VALUES(encode(sha256(convert_to(raw,'UTF8')),'hex'),p_tenant,p_root,p_version,a,p_upload,ver,expiry);
 RETURN jsonb_build_object('token',raw,'expires_at',expiry,'method','PUT');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_issue_upload_or_recovery(uuid,text,int,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_c05_browser_entry(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); o jsonb; data jsonb; args jsonb:=p_request->'args'; ticket jsonb; r text; ver int; u convay_private.studio_uploads; origin text;
BEGIN
 IF NOT convay_private.studio_c05_browser_enabled(p_tenant) THEN RAISE EXCEPTION 'C05 transport unavailable' USING ERRCODE='23503';END IF;
 origin:=convay_private.studio_transfer_origin();
 IF p_operation='attachment_complete' OR (p_operation='attachment_link' AND args->>'origin'='library') THEN
  -- Raw browser RPC cannot submit byte or Office verification evidence.
  RAISE EXCEPTION 'Authenticated verified-byte Edge route required' USING ERRCODE='23503';
 END IF;
 IF p_operation='result' THEN
  IF args->>'expected_operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Reservation receipt required' USING ERRCODE='22023';END IF;
  o:=convay_private.studio_dispatch_phase1(p_tenant,p_operation,p_request);
 ELSIF p_operation IN ('attachment_reserve','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  o:=convay_private.studio_dispatch_phase1_transfer(p_tenant,p_operation,p_request,NULL,NULL,NULL);
 ELSE RAISE EXCEPTION 'Unsupported C05 browser operation' USING ERRCODE='22023';END IF;
 IF o->'ok' IS DISTINCT FROM 'true'::jsonb THEN RETURN o;END IF;
 r:=o->>'root_id';ver:=(o->>'version_no')::int;data:=o->'data';
 IF p_operation IN ('attachment_reserve','result') THEN
  IF o->'committed' IS DISTINCT FROM 'true'::jsonb OR o->>'operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Invalid reservation receipt' USING ERRCODE='23514';END IF;
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND upload_id=(data->>'upload_id')::uuid AND creator_id=a FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation unavailable' USING ERRCODE='42501';END IF;
  -- Expired tickets are replaced, never persisted in the immutable receipt.
  ticket:=convay_private.studio_issue_upload_or_recovery(p_tenant,r,ver,u.reserved_item_id,u.upload_id);
  data:=data||jsonb_build_object('upload_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at');
 ELSIF p_operation='attachment_read' THEN
  ticket:=convay_private.studio_issue_transfer_ticket(p_tenant,r,ver,data->>'item_id','download',NULL,(data->>'link_id')::uuid);
  -- No provider metadata or bearer credential in audit rows.
  data:=jsonb_build_object('download_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at','link_id',data->'link_id');
 END IF;
 RETURN o||jsonb_build_object('data',data);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_c05_browser_entry(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- These phase flags remain false until the missing certified send/storage and
  -- consumer integration exists. Operation names never confer action authority.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false);
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.convay_agenda_transfer_claim(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET')
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_upload_recovery_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')) THEN
  RETURN convay_private.studio_claim_upload_recovery(p_token,p_method);
 END IF;
 SELECT x.tenant_id INTO t FROM convay_private.studio_transfer_tickets x
 WHERE x.ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF t IS NULL OR NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 q:=convay_private.studio_claim_transfer_ticket(p_token,p_method);
 IF q->>'tenant_id' IS DISTINCT FROM t::text OR NOT convay_private.studio_tenant_enabled(t)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 RETURN q;
END $$;

-- C14: deliver new in-app notifications inside the same business transaction.
-- Failed delivery retains the original outbox row for bounded service retry.
-- No new public inbox or permission; the existing owner-only inbox remains.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_notification_delivery_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION convay_private.studio_deliver_new_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t uuid;
BEGIN
 SELECT tenant_id INTO STRICT t FROM convay_private.studio_events WHERE event_id=NEW.event_id;
 IF convay_private.studio_tenant_enabled(t) AND EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_notification_delivery_enabled) THEN
  BEGIN
   PERFORM convay_private.studio_deliver_round_notification(NEW.event_id,NEW.recipient_id);
  EXCEPTION WHEN OTHERS THEN
   UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,next_attempt_at=statement_timestamp()+interval '1 minute'
   WHERE event_id=NEW.event_id AND recipient_id=NEW.recipient_id AND channel='in_app' AND state<>'sent' AND suppressed_at IS NULL;
  END;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_deliver_new_notification() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_notification_deliver_after_insert AFTER INSERT ON convay_private.studio_notification_outbox
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_deliver_new_notification();

-- Bounded recovery only for the trusted service, with tenant activation and
-- current recipient permissions checked independently for each delivery.
CREATE FUNCTION public.convay_agenda_notification_retry(p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q record; o jsonb; sent int:=0; retries int:=0; suppressed int:=0; attempted int:=0;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid retry limit' USING ERRCODE='22023';END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_notification_delivery_enabled) THEN RAISE EXCEPTION 'Notification delivery not activated' USING ERRCODE='42501';END IF;
 FOR q IN SELECT n.event_id,n.recipient_id FROM convay_private.studio_notification_outbox n JOIN convay_private.studio_events e USING(event_id)
  WHERE n.channel='in_app' AND n.state IN ('queued','retry') AND n.suppressed_at IS NULL AND n.next_attempt_at<=statement_timestamp() AND convay_private.studio_tenant_enabled(e.tenant_id)
  ORDER BY n.next_attempt_at,n.event_id,n.recipient_id LIMIT p_limit FOR UPDATE OF n SKIP LOCKED
 LOOP
  attempted:=attempted+1;
  BEGIN
   o:=convay_private.studio_deliver_round_notification(q.event_id,q.recipient_id);
   CASE o->>'state' WHEN 'sent' THEN sent:=sent+1;WHEN 'suppressed' THEN suppressed:=suppressed+1;WHEN 'retry' THEN retries:=retries+1;ELSE RAISE EXCEPTION 'Invalid result' USING ERRCODE='23514';END CASE;
  EXCEPTION WHEN OTHERS THEN
   UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,next_attempt_at=statement_timestamp()+make_interval(secs=>least(3600,60*power(2,least(attempt,6))::int))
   WHERE event_id=q.event_id AND recipient_id=q.recipient_id AND channel='in_app' AND state<>'sent' AND suppressed_at IS NULL;
   retries:=retries+1;
  END;
 END LOOP;
 RETURN jsonb_build_object('attempted',attempted,'sent',sent,'retry',retries,'suppressed',suppressed);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_notification_retry(int) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_notification_retry(int) TO service_role;

-- C05 frozen attachments: exact version, immutable pin and current participant.
-- Existing draft tickets retain their original semantics and cannot turn into
-- frozen tickets. No public bucket, new role or implicit latest-version lookup.
ALTER TABLE convay_private.studio_transfer_tickets ADD COLUMN frozen_read boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT studio_frozen_ticket_read_only CHECK(NOT frozen_read OR kind='download');

CREATE FUNCTION convay_private.studio_frozen_attachment_claim(p_tenant uuid,p_root text,p_version int,p_actor uuid,p_item text,p_link uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s convay_private.studio_snapshots; l convay_private.studio_attachment_link; u convay_private.studio_uploads; pin jsonb; path text; provider_version text; bucket text;
BEGIN
 IF NOT convay_private.studio_c05_browser_enabled(p_tenant) OR convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,p_actor) IS NULL THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(s.content->'root',s.content->'items',s.content->'root'->'agenda_studio',s.content->'links',s.content->'staged_attachments')
 OR (p_item<>p_root AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.content->'items') x WHERE x->>'id'=p_item)) THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT x INTO pin FROM jsonb_array_elements((s.content->'links')||(s.content->'staged_attachments')) x WHERE x->>'id'=p_link::text AND x->>'agenda_id'=p_item;
 IF NOT FOUND THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item AND link_id=p_link FOR SHARE;
 IF NOT FOUND OR (l.origin,l.sha256,l.bytes::text,l.mime_type,l.file_name) IS DISTINCT FROM (pin->>'origin',pin->>'sha256',pin->>'bytes',pin->>'mime_type',pin->>'file_name')
 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 IF l.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<=p_version AND upload_id=l.upload_id AND state='verified' FOR SHARE;
  IF NOT FOUND OR pin->>'upload_id' IS DISTINCT FROM u.upload_id::text OR (u.sha256,u.bytes,u.mime_type,u.file_name) IS DISTINCT FROM (l.sha256,l.bytes,l.mime_type,l.file_name)
  THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
  bucket:='agenda-staging';path:=u.storage_path;provider_version:=u.storage_version;
 ELSE
  IF (l.document_id,l.document_version_id) IS DISTINCT FROM (pin->>'document_id',pin->>'document_version_id')
   OR NOT convay_private.studio_library_actor_allowed(p_tenant,p_actor,l.document_id)
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records d JOIN public.convay_entity_records dv ON dv.entity_key='bms.docversions' AND dv.tenant_id=d.tenant_id AND dv.record_id=l.document_version_id AND dv.payload->>'document_id'=d.record_id AND dv.payload->>'version_id'=dv.record_id
    JOIN public.convay_document_content c ON c.id='file:'||d.record_id||':'||dv.record_id AND c.document_id=d.record_id AND c.version_id=dv.record_id AND c.content_type='original_file'
    WHERE d.entity_key='bms.documents' AND d.tenant_id=p_tenant AND d.record_id=l.document_id AND d.payload->>'doc_id'=d.record_id
     AND d.payload->>'approval_status'='Approved' AND dv.payload->>'approval_status'='Approved' AND NULLIF(d.payload->>'archived_at','') IS NULL AND COALESCE(d.payload->>'workflow_status','')<>'Archived' AND NULLIF(dv.payload->>'archived_at','') IS NULL
     AND dv.payload->>'checksum'=l.sha256 AND c.storage_path=l.library_storage_path AND c.size=l.bytes AND c.mime_type=l.mime_type AND c.file_name=l.file_name FOR SHARE OF d,dv,c)
  THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
  bucket:='convay-documents';path:=l.library_storage_path;provider_version:=l.library_storage_version;
 END IF;
 IF NULLIF(provider_version,'') IS NULL OR NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id=bucket AND o.name=path AND o.version=provider_version AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 RETURN jsonb_build_object('kind','download','tenant_id',p_tenant,'actor_id',p_actor,'root_id',p_root,'version_no',p_version,'item_id',p_item,'link_id',p_link,'upload_id',NULL,'bucket',bucket,'storage_path',path,'storage_version',provider_version,'bytes',l.bytes,'mime_type',l.mime_type,'sha256',l.sha256);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_frozen_attachment_claim(uuid,text,int,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_frozen_attachment_read(p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t uuid; r text; v int; args jsonb; pin jsonb; s convay_private.studio_snapshots; c jsonb; token text; issued timestamptz; expires timestamptz; candidates uuid[];
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR p_request->>'expected_revision' IS NOT NULL OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact frozen attachment request required' USING ERRCODE='22023';END IF;
 r:=p_request->>'root_id';v:=(p_request->>'version_no')::int;args:=p_request->'args';
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('upload_id','item_id','link_id'))
 OR NOT ((args ? 'upload_id' AND NOT(args ? 'item_id' OR args ? 'link_id') AND jsonb_typeof(args->'upload_id')='string') OR (NOT(args ? 'upload_id') AND jsonb_typeof(args->'item_id')='string' AND jsonb_typeof(args->'link_id')='string'))
 THEN RAISE EXCEPTION 'Exact frozen attachment identity required' USING ERRCODE='22023';END IF;
 SELECT array_agg(z.tenant_id) INTO candidates FROM convay_private.studio_snapshots z WHERE z.root_id=r AND z.version_no=v AND (p_request->>'tenant_id' IS NULL OR z.tenant_id::text=p_request->>'tenant_id') AND convay_private.studio_frozen_capacity(z.tenant_id,r,v,a) IS NOT NULL;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 t:=candidates[1];
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=t AND root_id=r AND version_no=v;
 SELECT x INTO pin FROM jsonb_array_elements((s.content->'links')||(s.content->'staged_attachments')) x WHERE
 CASE WHEN args ? 'upload_id' THEN x->>'origin'='staged' AND x->>'upload_id'=args->>'upload_id' ELSE x->>'id'=args->>'link_id' AND x->>'agenda_id'=args->>'item_id' END ORDER BY x->>'id' LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 c:=convay_private.studio_frozen_attachment_claim(t,r,v,a,pin->>'agenda_id',(pin->>'id')::uuid);
 IF c->>'bucket'='convay-documents' AND NOT COALESCE(convay_private.document_scope_authorized(pin->>'document_id','view'),false) THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');issued:=clock_timestamp();expires:=issued+interval '5 minutes';
 INSERT INTO convay_private.studio_transfer_tickets(ticket_hash,tenant_id,root_id,version_no,actor_id,item_id,kind,link_id,bucket,storage_path,storage_version,bytes,mime_type,sha256,issued_at,expires_at,frozen_read)
 VALUES(encode(sha256(convert_to(token,'UTF8')),'hex'),t,r,v,a,c->>'item_id','download',(c->>'link_id')::uuid,c->>'bucket',c->>'storage_path',c->>'storage_version',(c->>'bytes')::bigint,c->>'mime_type',c->>'sha256',issued,expires,true);
 RETURN jsonb_build_object('ok',true,'operation','attachment_read','request_id',p_request->>'request_id','root_id',r,'version_no',v,'tenant_id',t,'actor_id',a,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',jsonb_build_object('download_url',convay_private.studio_transfer_origin()||'/functions/v1/convay-agenda-transfer?ticket='||token,'expires_at',expires,'link_id',c->>'link_id'));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_frozen_attachment_read(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_claim_frozen_ticket(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t convay_private.studio_transfer_tickets; c jsonb;
BEGIN
 IF p_method IS DISTINCT FROM 'GET' THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') AND frozen_read;
 IF NOT FOUND OR t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 c:=convay_private.studio_frozen_attachment_claim(t.tenant_id,t.root_id,t.version_no,t.actor_id,t.item_id,t.link_id);
 IF (c->>'bucket',c->>'storage_path',c->>'storage_version',c->>'bytes',c->>'mime_type',c->>'sha256') IS DISTINCT FROM (t.bucket,t.storage_path,t.storage_version,t.bytes::text,t.mime_type,t.sha256) OR t.expires_at<=clock_timestamp()
 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 RETURN c||jsonb_build_object('expires_at',t.expires_at);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_claim_frozen_ticket(text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- These phase flags remain false until the missing certified send/storage and
  -- consumer integration exists. Operation names never confer action authority.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false);
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 -- Exact frozen reads use participant authorization, never maker draft scope.
 IF p_operation='attachment_read' AND EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.root_id=p_request->>'root_id' AND s.version_no::text=p_request->>'version_no') THEN
  RETURN convay_private.studio_frozen_attachment_read(p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;


CREATE OR REPLACE FUNCTION public.convay_agenda_transfer_claim(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET')
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_transfer_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') AND frozen_read) THEN
  RETURN convay_private.studio_claim_frozen_ticket(p_token,p_method);
 END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_upload_recovery_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')) THEN
  RETURN convay_private.studio_claim_upload_recovery(p_token,p_method);
 END IF;
 SELECT x.tenant_id INTO t FROM convay_private.studio_transfer_tickets x
 WHERE x.ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF t IS NULL OR NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 q:=convay_private.studio_claim_transfer_ticket(p_token,p_method);
 IF q->>'tenant_id' IS DISTINCT FROM t::text OR NOT convay_private.studio_tenant_enabled(t)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 RETURN q;
END $$;

-- C15 typed A09 operation for an existing tenant-owned planning meeting.
-- No legacy tenant reassignment and no meeting creation or publication bypass.
-- Keep the existing registry RLS/guard architecture. A private one-row intent
-- allows exactly one derived-tenant relationship insertion, and is consumed.
CREATE TABLE convay_private.studio_meeting_link_intent (
 transaction_id bigint NOT NULL,backend_pid integer NOT NULL,actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL,record_id text NOT NULL,payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_meeting_link_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_meeting_link_intent FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE convay_private.studio_meeting_binding_receipts (
 tenant_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES auth.users(id),request_id uuid NOT NULL,
 root_id text NOT NULL,version_no int NOT NULL,meeting_id text NOT NULL,
 link_id text NOT NULL,input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[0-9a-f]{64}$'),
 result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,actor_id,request_id),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions ON DELETE RESTRICT
);
ALTER TABLE convay_private.studio_meeting_binding_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_meeting_binding_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_binding_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_meeting_binding_receipts FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();

CREATE FUNCTION convay_private.studio_bind_approved_meeting(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t uuid; r text; ver int; req uuid; args jsonb; mid text; hash text; h text; exp bigint; nextrev bigint;
 prior convay_private.studio_meeting_binding_receipts; m public.convay_entity_records; l public.convay_entity_records; p jsonb; id text; ord int; total int; name text; o jsonb; candidates uuid[]; frozen jsonb;
BEGIN
 IF a IS NULL OR p_operation NOT IN ('meeting_bind_approved','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact meeting binding envelope required' USING ERRCODE='22023';END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 SELECT array_agg(s.tenant_id) INTO candidates FROM convay_private.studio_snapshots s WHERE s.root_id=r AND s.version_no=ver
 AND (p_request->>'tenant_id' IS NULL OR s.tenant_id::text=p_request->>'tenant_id') AND convay_private.studio_frozen_capacity(s.tenant_id,r,ver,a) IS NOT NULL
 AND convay_private.studio_user_has_grant(s.tenant_id,a,'mtg_update');
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Authorized meeting binding required' USING ERRCODE='42501';END IF;
 t:=candidates[1];
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||a::text||':meeting_bind_approved:'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_meeting_binding_receipts WHERE tenant_id=t AND actor_id=a AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'expected_operation' IS DISTINCT FROM 'meeting_bind_approved' OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact binding receipt required' USING ERRCODE='22023';END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation','meeting_bind_approved','root_id',r,'version_no',ver,'retryable',true);END IF;
  mid:=prior.meeting_id;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('meeting_id','expected_meeting_revision','agenda_root_id','approved_version_no','approved_content_sha256'))
   OR jsonb_typeof(args->'meeting_id') IS DISTINCT FROM 'string' OR length(args->>'meeting_id') NOT BETWEEN 1 AND 180 OR args->>'meeting_id'<>btrim(args->>'meeting_id')
   OR args->>'agenda_root_id' IS DISTINCT FROM r OR args->'approved_version_no' IS DISTINCT FROM to_jsonb(ver) OR args->'expected_meeting_revision' IS DISTINCT FROM p_request->'expected_revision'
   OR jsonb_typeof(args->'approved_content_sha256') IS DISTINCT FROM 'string' OR args->>'approved_content_sha256' !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'Exact meeting binding arguments required' USING ERRCODE='22023';END IF;
  mid:=args->>'meeting_id';h:=args->>'approved_content_sha256';exp:=convay_private.studio_parse_revision(p_request->'expected_revision');hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL AND (prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR prior.meeting_id IS DISTINCT FROM mid OR (p_operation<>'result' AND prior.input_sha256 IS DISTINCT FROM hash)) THEN RAISE EXCEPTION 'Binding request identity conflict' USING ERRCODE='40001';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND tenant_id=t AND record_id=mid FOR UPDATE;
 IF NOT FOUND OR m.created_by IS DISTINCT FROM a OR m.payload->>'meeting_id' IS DISTINCT FROM mid OR NULLIF(m.payload->>'archived_at','') IS NOT NULL
 THEN RAISE EXCEPTION 'Authorized owned meeting required' USING ERRCODE='42501';END IF;
 IF prior.request_id IS NOT NULL THEN
  -- A durable receipt proves what was committed, not that the current frozen
  -- snapshot still passes integrity checks. Revalidate exact historical identity
  -- without imposing the new-bind requirement that the meeting remain a draft.
  frozen:=convay_private.studio_project_frozen_snapshot(t,r,ver)->'snapshot';
  IF frozen->>'approval_status' IS DISTINCT FROM 'Approved'
   OR frozen->>'content_sha256' IS DISTINCT FROM prior.result->'data'->>'bound_content_sha256'
  THEN RAISE EXCEPTION 'Original frozen meeting snapshot changed' USING ERRCODE='40001'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingAgendaLinks' AND e.tenant_id=t AND e.record_id=prior.link_id AND e.payload->>'id'=prior.link_id AND e.payload->>'meeting_id'=mid AND e.payload->>'agenda_id'=r AND e.payload->'approved_version_no'=to_jsonb(ver) AND e.payload->>'approved_content_sha256'=prior.result->'data'->>'bound_content_sha256' AND e.payload->>'snapshot_sha256'=prior.result->'data'->>'bound_content_sha256') THEN RAISE EXCEPTION 'Original link no longer available' USING ERRCODE='40001';END IF;
  RETURN prior.result;
 END IF;
 IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_binding_enabled)
 OR m.payload->>'approval_status' IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Editable meeting binding unavailable' USING ERRCODE='42501';END IF;
 IF m.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Meeting revision conflict' USING ERRCODE='40001';END IF;
 SELECT display_name INTO name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF name IS NULL THEN RAISE EXCEPTION 'Authorized actor required' USING ERRCODE='42501';END IF;
 SELECT COALESCE(max((e.payload->>'display_order')::int),0)+1 INTO ord FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingAgendaLinks' AND e.tenant_id=t AND e.payload->>'meeting_id'=mid;
 id:='MAL-STUDIO-'||md5(t::text||':'||mid||':'||r||':'||ver::text);
 p:=jsonb_build_object('id',id,'meeting_id',mid,'agenda_id',r,'display_order',ord,'added_at',statement_timestamp(),'added_by',name,'approved_version_no',ver,'approved_content_sha256',h,'snapshot_sha256',h);
 l.entity_key:='bms.meetingAgendaLinks';l.record_id:=id;l.tenant_id:=t;l.created_by:=a;l.payload:=p;
 PERFORM convay_private.studio_validate_meeting_pin(l);
 INSERT INTO convay_private.studio_meeting_link_intent VALUES(txid_current(),pg_backend_pid(),a,t,id,encode(sha256(convert_to(p::text,'UTF8')),'hex'));
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES(l.entity_key,id,t,a,p);
 -- The real ownership trigger consumes the intent. Isolated fixtures do not
 -- install it, so clear the unused intent explicitly after the validated write.
 DELETE FROM convay_private.studio_meeting_link_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND record_id=id;
 SELECT count(*) INTO total FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingAgendaLinks' AND e.tenant_id=t AND e.payload->>'meeting_id'=mid;
 UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('agenda_count',total::text,'updated_at',statement_timestamp(),'updated_by',name)
 WHERE entity_key='bms.meetings' AND record_id=mid AND tenant_id=t AND revision=exp RETURNING revision INTO nextrev;
 IF nextrev IS DISTINCT FROM exp+1 THEN RAISE EXCEPTION 'Meeting revision did not advance' USING ERRCODE='40001';END IF;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status','committed','operation','meeting_bind_approved','request_id',req,'tenant_id',t,'actor_id',a,'root_id',r,'version_no',ver,'revision',nextrev::text,'server_time',statement_timestamp(),'data',jsonb_build_object('meeting_id',mid,'agenda_root_id',r,'bound_version_no',ver,'bound_content_sha256',h,'meeting_revision',nextrev::text,'binding_id',id));
 INSERT INTO convay_private.studio_meeting_binding_receipts(tenant_id,actor_id,request_id,root_id,version_no,meeting_id,link_id,input_sha256,result) VALUES(t,a,req,r,ver,mid,id,hash,o);
 RETURN o;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_bind_approved_meeting(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Bind the complete ordered set for an owned, empty planning draft in a single
-- RPC transaction. The optional scheduling path is independently disabled
-- until the canonical Widget authority and mounted consumer are certified.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase3_meeting_schedule_enabled boolean NOT NULL DEFAULT false;

-- Reuse the existing Widget authorization, complete roster, canonical time
-- window and registry triggers. This private helper may only update the
-- exact owned planning row already locked by the C15 set transaction.
-- No arbitrary meeting payload, participant creation, approval or tenant claim.
CREATE FUNCTION convay_private.studio_schedule_bound_draft(p_tenant uuid,p_meeting text,p_revision bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); m public.convay_entity_records; nextrev bigint;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_tenant_enabled(p_tenant)
  OR NOT convay_private.studio_user_has_grant(p_tenant,a,'mtg_update')
  OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_binding_enabled AND phase3_meeting_schedule_enabled)
 THEN RAISE EXCEPTION 'Authorized C15 scheduling unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND tenant_id=p_tenant AND record_id=p_meeting FOR UPDATE;
 IF NOT FOUND OR m.created_by IS DISTINCT FROM a OR m.payload->>'meeting_id' IS DISTINCT FROM p_meeting
  OR NULLIF(m.payload->>'archived_at','') IS NOT NULL
 THEN RAISE EXCEPTION 'Authorized planning draft required' USING ERRCODE='42501';END IF;
 IF m.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Meeting revision conflict' USING ERRCODE='40001';END IF;
 IF m.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR (m.payload ? 'status' AND m.payload->>'status' IS DISTINCT FROM 'Draft')
  OR lower(btrim(COALESCE(m.payload->>'require_pre_schedule_signoff',''))) NOT IN ('false','no','0','off')
 THEN RAISE EXCEPTION 'Existing meeting sign-off workflow must be completed separately' USING ERRCODE='23514';END IF;
 IF to_regprocedure('convay_private.premeeting_actor(uuid,text)') IS NULL
  OR to_regprocedure('convay_private.premeeting_manager(public.convay_entity_records)') IS NULL
  OR to_regprocedure('convay_private.premeeting_roster(public.convay_entity_records)') IS NULL
  OR to_regprocedure('convay_private.meeting_window(text,text,text,text)') IS NULL
 THEN RAISE EXCEPTION 'Canonical Widget scheduling authority unavailable' USING ERRCODE='23503';END IF;
 PERFORM convay_private.premeeting_actor(p_tenant,'mtg_update');
 PERFORM convay_private.premeeting_manager(m);
 IF convay_private.meeting_window(m.payload->>'meeting_date',m.payload->>'start_time',m.payload->>'end_time',m.payload->>'time_zone') IS NULL
 THEN RAISE EXCEPTION 'Valid canonical meeting window required' USING ERRCODE='23514';END IF;
 PERFORM convay_private.premeeting_roster(m);
 -- The ordinary registry state, scheduling, roster and link triggers remain
 -- enabled. A deferred constraint failure rolls back all pins and this state.
 UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('approval_status','Scheduled','status','Scheduled','updated_at',statement_timestamp())
 WHERE entity_key='bms.meetings' AND tenant_id=p_tenant AND record_id=p_meeting AND revision=p_revision
 RETURNING revision INTO nextrev;
 IF nextrev IS DISTINCT FROM p_revision+1 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetings'
  AND e.tenant_id=p_tenant AND e.record_id=p_meeting AND e.revision=nextrev AND e.payload->>'approval_status'='Scheduled' AND e.payload->>'status'='Scheduled')
 THEN RAISE EXCEPTION 'Exact scheduled meeting readback required' USING ERRCODE='40001';END IF;
 RETURN nextrev;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_schedule_bound_draft(uuid,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE convay_private.studio_meeting_set_receipts (
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES auth.users(id),
 request_id uuid NOT NULL, meeting_id text NOT NULL, input_sha256 text NOT NULL,
 result jsonb NOT NULL,
 PRIMARY KEY(tenant_id,actor_id,request_id)
);
ALTER TABLE convay_private.studio_meeting_set_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_meeting_set_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_meeting_set_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_meeting_set_receipts
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();

CREATE FUNCTION convay_private.studio_meeting_set_child_request(p_request uuid,p_order bigint)
RETURNS uuid LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path='' AS $$
 SELECT (substr(h,1,8)||'-'||substr(h,9,4)||'-5'||substr(h,14,3)||'-8'||substr(h,18,3)||'-'||substr(h,21,12))::uuid
 FROM (SELECT md5('convay/agenda/meeting-set/'||p_request::text||'/'||p_order::text) AS h) d
$$;
REVOKE ALL ON FUNCTION convay_private.studio_meeting_set_child_request(uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_bind_approved_meeting_set(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
 actor uuid:=auth.uid(); tenant uuid; request uuid; meeting_id text;
 args jsonb; pins jsonb; expected_revision bigint; current_revision bigint;
 input_hash text; meeting_row public.convay_entity_records; saved convay_private.studio_meeting_set_receipts;
 pin record; child_request uuid; child_result jsonb; binding jsonb; result jsonb; frozen jsonb;
 bound_links jsonb:='[]'::jsonb; is_lookup boolean:=p_operation='result'; schedule_now boolean:=false;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authenticated meeting owner required' USING ERRCODE='42501'; END IF;
 IF p_operation NOT IN ('meeting_bind_approved_set','result')
  OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','tenant_id','args','expected_revision','root_id','version_no'))
  OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL
  OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
  OR NOT COALESCE(p_request->>'request_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',false)
  OR jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string'
  OR NOT COALESCE(p_request->>'tenant_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false)
  OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact meeting set envelope required' USING ERRCODE='22023'; END IF;
 tenant:=(p_request->>'tenant_id')::uuid;
 request:=(p_request->>'request_id')::uuid;
 args:=p_request->'args';
 meeting_id:=args->>'meeting_id';
 IF jsonb_typeof(args->'meeting_id') IS DISTINCT FROM 'string' OR length(meeting_id) NOT BETWEEN 1 AND 180 OR meeting_id<>btrim(meeting_id)
 THEN RAISE EXCEPTION 'Exact meeting required' USING ERRCODE='22023'; END IF;
 IF NOT convay_private.studio_user_has_grant(tenant,actor,'mtg_update') OR NOT convay_private.studio_tenant_enabled(tenant)
 THEN RAISE EXCEPTION 'Authorized meeting set required' USING ERRCODE='42501'; END IF;
 IF is_lookup THEN
  IF p_request->>'expected_revision' IS NOT NULL OR args->>'lookup_request_id' IS DISTINCT FROM request::text
   OR args->>'expected_operation' IS DISTINCT FROM 'meeting_bind_approved_set'
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('meeting_id','lookup_request_id','expected_operation'))
  THEN RAISE EXCEPTION 'Exact meeting set lookup required' USING ERRCODE='22023'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('meeting_id','pins','schedule_now'))
   OR jsonb_typeof(args->'pins') IS DISTINCT FROM 'array'
   OR (args ? 'schedule_now' AND jsonb_typeof(args->'schedule_now') IS DISTINCT FROM 'boolean')
  THEN RAISE EXCEPTION 'Ordered agenda pin array required' USING ERRCODE='22023'; END IF;
  schedule_now:=COALESCE((args->>'schedule_now')::boolean,false);
  pins:=args->'pins';
  IF jsonb_array_length(pins)=0 THEN RAISE EXCEPTION 'Invalid number of agenda pins' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(pins) p WHERE jsonb_typeof(p) IS DISTINCT FROM 'object')
  THEN RAISE EXCEPTION 'Invalid agenda pin' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(pins) p WHERE
   jsonb_typeof(p->'agenda_root_id') IS DISTINCT FROM 'string'
   OR length(p->>'agenda_root_id') NOT BETWEEN 1 AND 180 OR p->>'agenda_root_id'<>btrim(p->>'agenda_root_id')
   OR jsonb_typeof(p->'approved_version_no') IS DISTINCT FROM 'number' OR p->>'approved_version_no' !~ '^[1-9][0-9]{0,8}$'
   OR jsonb_typeof(p->'approved_content_sha256') IS DISTINCT FROM 'string' OR p->>'approved_content_sha256' !~ '^[0-9a-f]{64}$'
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('agenda_root_id','approved_version_no','approved_content_sha256')))
   OR (SELECT count(DISTINCT p->>'agenda_root_id') FROM jsonb_array_elements(pins) p)<>jsonb_array_length(pins)
  THEN RAISE EXCEPTION 'Exact, unique agenda pins required' USING ERRCODE='22023'; END IF;
  expected_revision:=convay_private.studio_parse_revision(p_request->'expected_revision');
  input_hash:=encode(sha256(convert_to((jsonb_build_object('meeting_id',meeting_id,'expected_revision',expected_revision::text,'pins',pins)
   ||CASE WHEN schedule_now THEN '{"schedule_now":true}'::jsonb ELSE '{}'::jsonb END)::text,'UTF8')),'hex');
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(tenant::text||':'||actor::text||':meeting_bind_approved_set:'||request::text,0));
 SELECT * INTO saved FROM convay_private.studio_meeting_set_receipts
 WHERE tenant_id=tenant AND actor_id=actor AND request_id=request;
 -- Single-pin operations lock their request before the meeting. Keep that order
 -- even if a caller uses one of the derived identities on the existing route.
 IF NOT is_lookup AND saved.request_id IS NULL THEN
  FOR pin IN SELECT ord FROM jsonb_array_elements(pins) WITH ORDINALITY x(value,ord) ORDER BY ord LOOP
   child_request:=convay_private.studio_meeting_set_child_request(request,pin.ord);
   PERFORM pg_advisory_xact_lock(hashtextextended(tenant::text||':'||actor::text||':meeting_bind_approved:'||child_request::text,0));
  END LOOP;
 END IF;
 SELECT * INTO meeting_row FROM public.convay_entity_records
 WHERE entity_key='bms.meetings' AND tenant_id=tenant AND record_id=meeting_id FOR UPDATE;
 IF NOT FOUND OR meeting_row.created_by IS DISTINCT FROM actor OR meeting_row.payload->>'meeting_id' IS DISTINCT FROM meeting_id
  OR NULLIF(meeting_row.payload->>'archived_at','') IS NOT NULL
 THEN RAISE EXCEPTION 'Authorized owned meeting required' USING ERRCODE='42501'; END IF;
 IF saved.request_id IS NOT NULL THEN
  IF saved.meeting_id IS DISTINCT FROM meeting_id OR (NOT is_lookup AND saved.input_sha256 IS DISTINCT FROM input_hash)
  THEN RAISE EXCEPTION 'Meeting set request identity conflict' USING ERRCODE='40001'; END IF;
  bound_links:=saved.result->'data'->'bindings';
  IF (SELECT count(*) FROM public.convay_entity_records e WHERE e.tenant_id=tenant AND e.entity_key='bms.meetingAgendaLinks' AND e.payload->>'meeting_id'=meeting_id)<>jsonb_array_length(bound_links)
  THEN RAISE EXCEPTION 'Original meeting binding set changed' USING ERRCODE='40001'; END IF;
  FOR pin IN SELECT value,ord FROM jsonb_array_elements(bound_links) WITH ORDINALITY x(value,ord) LOOP
   -- Apply the exact-open integrity check to every historical pin before
   -- returning the set receipt. Current authorization is checked by the projection.
   frozen:=convay_private.studio_project_frozen_snapshot(tenant,pin.value->>'agenda_root_id',(pin.value->>'bound_version_no')::int)->'snapshot';
   IF frozen->>'approval_status' IS DISTINCT FROM 'Approved'
    OR frozen->>'content_sha256' IS DISTINCT FROM pin.value->>'bound_content_sha256'
   THEN RAISE EXCEPTION 'Original frozen meeting set snapshot changed' USING ERRCODE='40001'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.tenant_id=tenant AND e.entity_key='bms.meetingAgendaLinks'
    AND e.record_id=pin.value->>'binding_id' AND e.payload->>'id'=e.record_id AND e.payload->>'meeting_id'=meeting_id
    AND e.payload->>'agenda_id'=pin.value->>'agenda_root_id' AND e.payload->'display_order'=to_jsonb(pin.ord)
    AND e.payload->'approved_version_no'=pin.value->'bound_version_no'
    AND e.payload->>'approved_content_sha256'=pin.value->>'bound_content_sha256'
    AND e.payload->>'snapshot_sha256'=pin.value->>'bound_content_sha256')
   THEN RAISE EXCEPTION 'Original meeting pin changed' USING ERRCODE='40001'; END IF;
  END LOOP;
  RETURN saved.result;
 END IF;
 IF is_lookup THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT',
  'request_id',request,'operation','meeting_bind_approved_set','tenant_id',tenant,'actor_id',actor,'retryable',true); END IF;
 IF meeting_row.revision IS DISTINCT FROM expected_revision THEN RAISE EXCEPTION 'Meeting revision conflict' USING ERRCODE='40001'; END IF;
 IF meeting_row.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.tenant_id=tenant AND e.entity_key='bms.meetingAgendaLinks' AND e.payload->>'meeting_id'=meeting_id)
 THEN RAISE EXCEPTION 'An empty planning draft is required' USING ERRCODE='23514'; END IF;
 IF schedule_now AND NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_schedule_enabled AND phase3_meeting_binding_enabled)
 THEN RAISE EXCEPTION 'C15 scheduling unavailable' USING ERRCODE='42501';END IF;
 -- Ordered root locks avoid conflicting lock orders across different drafts;
 -- the submitted array's order is still the persisted board-pack display order.
 PERFORM 1 FROM public.convay_entity_records e
  WHERE e.tenant_id=tenant AND e.entity_key='bms.agenda'
  AND e.record_id IN (SELECT p->>'agenda_root_id' FROM jsonb_array_elements(pins) p)
  ORDER BY e.record_id COLLATE "C" FOR UPDATE;
 current_revision:=expected_revision;
 FOR pin IN SELECT value,ord FROM jsonb_array_elements(pins) WITH ORDINALITY x(value,ord) ORDER BY ord LOOP
  child_request:=convay_private.studio_meeting_set_child_request(request,pin.ord);
  child_result:=convay_private.studio_bind_approved_meeting('meeting_bind_approved',jsonb_build_object(
   'request_id',child_request,'tenant_id',tenant,'root_id',pin.value->>'agenda_root_id','version_no',pin.value->'approved_version_no',
   'expected_revision',current_revision::text,'args',pin.value||jsonb_build_object('meeting_id',meeting_id,'expected_meeting_revision',current_revision::text)));
  binding:=child_result->'data';
  current_revision:=current_revision+1;
  IF child_result->'committed' IS DISTINCT FROM 'true'::jsonb OR binding->>'meeting_revision' IS DISTINCT FROM current_revision::text
  THEN RAISE EXCEPTION 'Meeting set write did not advance revision' USING ERRCODE='40001'; END IF;
  bound_links:=bound_links||jsonb_build_array(binding);
 END LOOP;
 IF schedule_now THEN
  current_revision:=convay_private.studio_schedule_bound_draft(tenant,meeting_id,current_revision);
 END IF;
 result:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status','committed','operation','meeting_bind_approved_set',
  'request_id',request,'tenant_id',tenant,'actor_id',actor,'revision',current_revision::text,'server_time',statement_timestamp(),
  'data',jsonb_build_object('meeting_id',meeting_id,'meeting_revision',current_revision::text,'bindings',bound_links)
   ||CASE WHEN schedule_now THEN '{"scheduled":true,"meeting_status":"Scheduled"}'::jsonb ELSE '{}'::jsonb END);
 INSERT INTO convay_private.studio_meeting_set_receipts VALUES(tenant,actor,request,meeting_id,input_hash,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_bind_approved_meeting_set(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid() THEN
   DELETE FROM convay_private.studio_meeting_link_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN
    PERFORM convay_private.studio_validate_meeting_pin(NEW);
    RETURN NEW;
   END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;


CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- These phase flags remain false until the missing certified send/storage and
  -- consumer integration exists. Operation names never confer action authority.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false);
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 IF op='meeting_bind_approved' THEN RETURN convay_private.studio_bind_approved_meeting(p_operation,p_request);END IF;
 IF op='meeting_bind_approved_set' THEN RETURN convay_private.studio_bind_approved_meeting_set(p_operation,p_request);END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 -- Exact frozen reads use participant authorization, never maker draft scope.
 IF p_operation='attachment_read' AND EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.root_id=p_request->>'root_id' AND s.version_no::text=p_request->>'version_no') THEN
  RETURN convay_private.studio_frozen_attachment_read(p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;



-- C12 archive/restore of the current unsubmitted draft under the existing
-- approver archive grant, maker privacy, and exact revision. No hard deletion.
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_outcome_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_outcome_round CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND
 CASE WHEN operation='comment_post' THEN result->>'status' IN ('Pending Approval','Partially Approved')
 WHEN operation IN ('send_submit','review_decision') THEN result->>'status' IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 WHEN operation IN ('version_archive','version_restore') THEN result->>'status' IN ('Draft','Approved','Rejected','Revision Requested')
 ELSE result->>'status'='Draft' END ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE);
CREATE FUNCTION convay_private.studio_lock_archived_draft_tree(p_tenant uuid,p_root text,p_version int,p_expected jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; o jsonb; actor uuid; root public.convay_entity_records;
BEGIN
 actor:=convay_private.studio_require_maker(p_tenant);
 SELECT * INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND OR root.created_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Archived draft unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM actor OR v.state<>'Draft' OR v.archived_at IS NULL OR v.revision<>root.revision
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions x WHERE x.tenant_id=p_tenant AND x.root_id=p_root AND x.version_no>p_version)
 THEN RAISE EXCEPTION 'Archived draft unavailable' USING ERRCODE='42501';END IF;
 IF p_expected IS NOT NULL AND convay_private.studio_parse_revision(p_expected)<>v.revision THEN RAISE EXCEPTION 'Archived draft revision conflict' USING ERRCODE='40001';END IF;
 -- Scope markers are server-assigned on Studio-created rows; legacy rows are never imported implicitly.
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root ORDER BY e.record_id COLLATE "C" FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root AND (e.created_by IS DISTINCT FROM actor OR e.payload->>'id' IS DISTINCT FROM e.record_id
 OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR e.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(e.payload->>'archived_at','')::timestamptz IS DISTINCT FROM v.archived_at)) THEN RAISE EXCEPTION 'Invalid Studio row identity' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.record_id,'parent',NULLIF(e.payload->>'parent_agenda_id',''),'level',e.payload->'agenda_level','order',e.payload->'display_order','title',e.payload->>'agenda_title','revision',e.revision::text) ORDER BY e.record_id COLLATE "C"),'[]') INTO o
 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant AND e.payload->>'studio_root_id'=p_root;
 IF NOT convay_private.studio_tree_valid(p_root,o) THEN RAISE EXCEPTION 'Incomplete or invalid Studio tree' USING ERRCODE='23514'; END IF;
 -- Never hide an attached row that lacks the expected marker/version or belongs to a foreign tenant.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.payload->>'parent_agenda_id' IN (SELECT x->>'id' FROM jsonb_array_elements(o) x)
 AND (e.tenant_id IS DISTINCT FROM p_tenant OR e.payload->>'studio_root_id' IS DISTINCT FROM p_root OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text)) THEN RAISE EXCEPTION 'Unscoped descendant detected' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version ORDER BY l.link_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(o) x WHERE x->>'id'=l.item_id)) THEN RAISE EXCEPTION 'Orphan attachment pin' USING ERRCODE='23514'; END IF;
 -- Existing generic link rows cannot silently disappear in the new projection.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agendaDocumentLinks' AND e.payload->>'agenda_id' IN(SELECT x->>'id' FROM jsonb_array_elements(o) x)) THEN RAISE EXCEPTION 'Legacy attachment reconciliation required' USING ERRCODE='23503'; END IF;
 RETURN o;
END $$;

CREATE FUNCTION convay_private.studio_read_archived_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb; h record; p jsonb; meta jsonb; snaps jsonb:='[]'; comments jsonb:='[]'; timeline jsonb:='[]';
BEGIN
 tree:=convay_private.studio_lock_archived_draft_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 meta:=root->'agenda_studio';
 FOR h IN SELECT version_no FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<p_version ORDER BY version_no LOOP
  p:=convay_private.studio_project_frozen_tree(p_tenant,p_root,h.version_no);
  snaps:=snaps||(p->'root'->'agenda_studio'->'snapshots');
  comments:=comments||(p->'root'->'agenda_studio'->'comments');
  timeline:=timeline||(p->'root'->'agenda_studio'->'timeline');
 END LOOP;
 root:=root||jsonb_build_object('agenda_studio',meta||jsonb_build_object('staged_attachments',staged,'snapshots',snaps,'comments',comments,'timeline',timeline));
 IF meta->'lifecycle_reopened'='true'::jsonb THEN root:=root||jsonb_build_object('approval_status','Reopened'); END IF;
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version,'read_only',true);
END $$;


REVOKE ALL ON FUNCTION convay_private.studio_lock_archived_draft_tree(uuid,text,int,jsonb),convay_private.studio_read_archived_draft(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_archived_draft_read_entry(p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; t uuid; r text; ver int; candidates uuid[]; d jsonb;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Exact archived draft read required' USING ERRCODE='22023';END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
 SELECT array_agg(z.tenant_id) INTO candidates FROM convay_private.studio_versions z WHERE z.root_id=r AND z.state='Draft' AND z.archived_at IS NOT NULL AND z.created_by=a
 AND (ver IS NULL OR z.version_no=ver) AND (p_request->>'tenant_id' IS NULL OR z.tenant_id::text=p_request->>'tenant_id')
 AND convay_private.studio_user_has_grant(z.tenant_id,a,'agd_view') AND convay_private.studio_user_has_grant(z.tenant_id,a,'agd_submit')
 AND NOT EXISTS(SELECT 1 FROM convay_private.studio_versions newer WHERE newer.tenant_id=z.tenant_id AND newer.root_id=r AND newer.version_no>z.version_no);
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Archived draft unavailable' USING ERRCODE='42501';END IF;
 t:=candidates[1];
 IF NOT convay_private.studio_tenant_enabled(t) THEN RAISE EXCEPTION 'Studio unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=r AND state='Draft' AND archived_at IS NOT NULL AND created_by=a AND (ver IS NULL OR version_no=ver) ORDER BY version_no DESC LIMIT 1;
 d:=convay_private.studio_read_archived_draft(t,r,v.version_no);
 RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',p_request->>'request_id','operation','draft_read','root_id',r,'version_no',v.version_no,'revision',d->'revisions'->>r,'status','Draft','server_time',statement_timestamp(),'data',d);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_archived_draft_read_entry(jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_dispatch_draft_archive(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions;
 prior convay_private.studio_requests; e public.convay_entity_records;
 op text; exp bigint; hash text; marker timestamptz; actor_name text; reason text; payload_next jsonb; o jsonb; tree jsonb;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing archive authority required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('version_archive','version_restore','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid archive envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'Authorized archive scope required' USING ERRCODE='42501'; END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 op:=CASE WHEN p_operation='result' THEN args->>'expected_operation' ELSE p_operation END;
 IF op IS NULL OR op NOT IN ('version_archive','version_restore') THEN RAISE EXCEPTION 'Exact archive operation required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_require_maker(p_tenant) IS DISTINCT FROM a OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no=ver AND z.state='Draft' AND z.created_by=a) THEN RAISE EXCEPTION 'Authorized draft required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||op||':'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation=op AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact archive receipt required' USING ERRCODE='22023'; END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation',op,'root_id',r,'version_no',ver,'retryable',true); END IF;
 ELSE
  exp:=convay_private.studio_parse_revision(p_request->'expected_revision');
  IF op='version_archive' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('soft_archive','reason')) OR args->'soft_archive' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(args->'reason') IS DISTINCT FROM 'string'
    OR length(convay_private.studio_js_trim(args->>'reason')) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Archive reason required' USING ERRCODE='22023'; END IF;
   reason:=convay_private.studio_js_trim(args->>'reason');
  ELSE
   IF args IS DISTINCT FROM '{"restore":true}'::jsonb THEN RAISE EXCEPTION 'Explicit restore required' USING ERRCODE='22023'; END IF;
  END IF;
  hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL THEN
  IF prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR (p_operation<>'result' AND prior.input_hash IS DISTINCT FROM hash)
  THEN RAISE EXCEPTION 'Archive receipt identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result||jsonb_build_object('status','committed');
 END IF;
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current registry unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver FOR UPDATE;
 IF v.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Archive revision conflict' USING ERRCODE='40001'; END IF;
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled)
 OR v.state<>'Draft' OR v.created_by IS DISTINCT FROM a OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 OR (op='version_archive') IS DISTINCT FROM (v.archived_at IS NULL) THEN RAISE EXCEPTION 'Current inactive-round draft required' USING ERRCODE='23514';END IF;
 IF NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing archive grant required' USING ERRCODE='42501';END IF;
 tree:=CASE WHEN v.archived_at IS NULL THEN convay_private.studio_lock_tree(p_tenant,r,ver,p_request->'expected_revision') ELSE convay_private.studio_lock_archived_draft_tree(p_tenant,r,ver,p_request->'expected_revision') END;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records link WHERE link.entity_key='bms.meetingAgendaLinks' AND link.payload->>'agenda_id' IN (SELECT x->>'id' FROM jsonb_array_elements(tree) x))
 THEN RAISE EXCEPTION 'Bound draft cannot be archived or restored' USING ERRCODE='23514';END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current actor required' USING ERRCODE='42501'; END IF;
 marker:=CASE WHEN op='version_archive' THEN statement_timestamp() END;
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  IF e.created_by IS DISTINCT FROM a OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL
   OR NULLIF(e.payload->>'archived_at','')::timestamptz IS DISTINCT FROM v.archived_at THEN RAISE EXCEPTION 'Draft scope changed' USING ERRCODE='23514';END IF;
  payload_next:=e.payload||jsonb_build_object('archived_at',marker,'archived_by',CASE WHEN marker IS NOT NULL THEN actor_name END,'updated_at',statement_timestamp(),'updated_by',actor_name);
  -- A lifecycle mutation invalidates confirmation by advancing revision.
  -- Keep all content, IDs, recipients and pins exactly as stored.
  INSERT INTO convay_private.studio_archive_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,r,ver,e.record_id,e.revision,encode(sha256(convert_to(payload_next::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=payload_next WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_archive_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Archive authority not consumed' USING ERRCODE='40001'; END IF;
 END LOOP;
 UPDATE convay_private.studio_versions SET archived_at=marker,revision=revision+1 WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver RETURNING * INTO v;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status',v.state,'request_id',req,'operation',op,'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,'server_time',statement_timestamp(),'data',jsonb_build_object('approval_status',v.state,'archived_at',marker,'committed',true));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,op,req,r,ver,hash,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,r,ver,a,op,jsonb_build_object('request_id',req,'status_from',v.state,'status_to',v.state,'archived_at',marker,'reason',reason));
 RETURN o||jsonb_build_object('status','committed');
END $$;

REVOKE ALL ON FUNCTION convay_private.studio_dispatch_draft_archive(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false; review_token convay_private.studio_review_write_authority; archive_token convay_private.studio_archive_write_authority; revision_target bigint;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 -- Only the exact C15 path may introduce a Studio meeting link. All legacy
 -- link constraints, registry RLS and existing meeting guards remain active.
 IF TG_OP='INSERT' AND NEW.entity_key='bms.meetingAgendaLinks' AND
  (protected OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  PERFORM convay_private.studio_validate_meeting_pin(NEW);
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (OLD.entity_key='bms.meetingAgendaLinks' OR NEW.entity_key='bms.meetingAgendaLinks') AND
  (protected OR OLD.payload ? 'approved_version_no' OR OLD.payload ? 'approved_content_sha256' OR OLD.payload ? 'snapshot_sha256'
   OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  RAISE EXCEPTION 'Existing immutable Studio link cannot be rebound' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND OLD.entity_key='bms.meetingAgendaLinks' AND protected THEN
  -- Only the existing draft owner with a current edit grant may unlink an
  -- unsubmitted planning record. Published/live/closed pins remain immutable.
  IF a IS NULL OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'mtg_update')
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records m WHERE m.entity_key='bms.meetings'
    AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.payload->>'meeting_id'
    AND m.created_by=a AND m.payload->>'approval_status'='Draft' FOR SHARE)
  THEN RAISE EXCEPTION 'Frozen meeting link cannot be removed' USING ERRCODE='42501'; END IF;
  RETURN OLD;
 END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;

 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  revision_target:=convay_private.studio_revision_intent_target(OLD,NEW);
  IF revision_target IS NOT NULL THEN
   IF NEW.revision IS DISTINCT FROM revision_target THEN RAISE EXCEPTION 'Revision tracker did not record exact version advance' USING ERRCODE='40001'; END IF;
   DELETE FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.record_id=OLD.record_id;
   RETURN NEW;
  END IF;
 END IF;
 -- C12 never changes content or review decisions; consume a one-row intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_archive_write_authority m
  WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
  RETURNING * INTO archive_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['archived_at','archived_by','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['archived_at','archived_by','updated_at','updated_by'])
    OR OLD.payload->>'approval_status' NOT IN ('Draft','Approved','Rejected','Revision Requested')
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
    OR NOT (CASE WHEN OLD.payload->>'approval_status'='Draft' THEN OLD.created_by=a AND convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') AND convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit')
     AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=OLD.tenant_id AND v.root_id=archive_token.root_id AND v.version_no=archive_token.version_no AND v.state='Draft' AND v.created_by=a)
    ELSE convay_private.studio_frozen_capacity(OLD.tenant_id,archive_token.root_id,archive_token.version_no,a) IS NOT NULL END)
   THEN RAISE EXCEPTION 'Invalid exact archive authority' USING ERRCODE='42501'; END IF;
   RETURN NEW;
  END IF;
 END IF;
 -- Review authority is separate from the Phase 1 maker-only write intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.state_from=OLD.payload->>'approval_status' AND m.state_to=NEW.payload->>'approval_status'
   AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex') RETURNING * INTO review_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by'])
    OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=review_token.tenant_id AND v.root_id=review_token.root_id AND v.version_no=review_token.version_no AND v.state=review_token.state_from AND v.archived_at IS NULL)
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') THEN RAISE EXCEPTION 'Invalid exact review write authority' USING ERRCODE='42501'; END IF;
   IF review_token.state_from='Draft' THEN
    IF review_token.state_to<>'Pending Approval' OR OLD.created_by IS DISTINCT FROM a OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit') THEN RAISE EXCEPTION 'Invalid submission authority' USING ERRCODE='42501'; END IF;
   ELSE
    IF review_token.state_from NOT IN ('Pending Approval','Partially Approved') OR review_token.state_to NOT IN ('Partially Approved','Approved','Rejected','Revision Requested')
     OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
     OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=review_token.tenant_id AND r.root_id=review_token.root_id AND r.version_no=review_token.version_no AND r.user_id=a AND r.kind='to')
     OR convay_private.studio_frozen_capacity(review_token.tenant_id,review_token.root_id,review_token.version_no,a) IS NULL
     OR (review_token.state_to='Revision Requested' AND NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_review')) THEN RAISE EXCEPTION 'Invalid checker authority' USING ERRCODE='42501'; END IF;
   END IF;
   RETURN NEW;
  END IF;
 END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_registry_mutation() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- The final release capability helper is installed after all dependent
  -- contracts. Partial installations stay fail-closed.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false,'phase3_meeting_schedule_enabled',false,'atomic_self_approval',false);
  IF to_regprocedure('convay_private.studio_release_capabilities(uuid,uuid,jsonb)') IS NOT NULL THEN
   cap:=convay_private.studio_release_capabilities(t,a,cap);
  END IF;
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 IF op IN ('version_archive','version_restore') AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=p_request->>'root_id' AND v.version_no::text=p_request->>'version_no' AND v.state='Draft' AND v.created_by=a) THEN
  t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
  RETURN convay_private.studio_dispatch_draft_archive(t,p_operation,p_request);
 END IF;
 IF p_operation='draft_read' AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=p_request->>'root_id' AND v.state='Draft' AND v.archived_at IS NOT NULL AND v.created_by=a AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) THEN
  RETURN convay_private.studio_archived_draft_read_entry(p_request);
 END IF;
 IF op='meeting_bind_approved' THEN RETURN convay_private.studio_bind_approved_meeting(p_operation,p_request);END IF;
 IF op='meeting_bind_approved_set' THEN RETURN convay_private.studio_bind_approved_meeting_set(p_operation,p_request);END IF;
 IF op='temp_agenda_promote' THEN RETURN convay_private.studio_promote_temporary(p_operation,p_request);END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 -- Exact frozen reads use participant authorization, never maker draft scope.
 IF p_operation='attachment_read' AND EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.root_id=p_request->>'root_id' AND s.version_no::text=p_request->>'version_no') THEN
  RETURN convay_private.studio_frozen_attachment_read(p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;




-- C07: trusted render preparation and immutable verified artifact commit.
-- The renderer and its assets must be independently certified before activation.
-- This migration never enables a renderer, advertises send_submit, or grants browser access.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_submission_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE convay_private.studio_render_certifications(
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id), locale text NOT NULL CHECK(locale IN ('en','bn')),
 renderer_revision text NOT NULL CHECK(length(renderer_revision) BETWEEN 1 AND 180),
 organization jsonb NOT NULL CHECK(jsonb_typeof(organization)='object'),
 assets jsonb NOT NULL CHECK(jsonb_typeof(assets)='object'),
 enabled boolean NOT NULL DEFAULT false, PRIMARY KEY(tenant_id,locale)
);
CREATE TABLE convay_private.studio_submission_claims(
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL, request_id uuid NOT NULL,
 root_id text NOT NULL, version_no int NOT NULL, locale text NOT NULL,
 input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[0-9a-f]{64}$'),
 render_sha256 text NOT NULL CHECK(render_sha256 ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,actor_id,request_id)
);
ALTER TABLE convay_private.studio_render_certifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_submission_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_render_certifications,convay_private.studio_submission_claims FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_prepare_render(p_tenant uuid,p_request jsonb,p_locale text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); req uuid; r text; ver int; exp jsonb; args jsonb; d jsonb; v convay_private.studio_versions; mode text; k text; expected jsonb; got jsonb;
 root jsonb; meta jsonb; rec jsonb; cover jsonb; actual text; p record; config convay_private.studio_render_certifications; names jsonb;
BEGIN
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k1 WHERE k1 NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid submission wire envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized submission required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;exp:=p_request->'expected_revision';args:=p_request->'args';mode:=args->>'self_approve_mode';
 PERFORM convay_private.studio_parse_revision(exp);
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k1 WHERE k1 NOT IN ('to_user_ids','cc_user_ids','subject','message','template_key','template_revision','content_sha256','item_ids','library_link_ids','staged_upload_ids','self_approve_mode'))
 OR NOT (args ? 'self_approve_mode') OR (mode IS NOT NULL AND (jsonb_typeof(args->'self_approve_mode') IS DISTINCT FROM 'string' OR mode NOT IN ('sole','partial')))
 THEN RAISE EXCEPTION 'Invalid submission wire arguments' USING ERRCODE='22023'; END IF;
 FOREACH k IN ARRAY ARRAY['to_user_ids','cc_user_ids','item_ids','library_link_ids','staged_upload_ids'] LOOP
  IF jsonb_typeof(args->k) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Missing submission manifest' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(args->k) x WHERE jsonb_typeof(x) IS DISTINCT FROM 'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 180)
  THEN RAISE EXCEPTION 'Invalid submission manifest identity' USING ERRCODE='22023'; END IF;
 END LOOP;
 IF mode IS NOT NULL AND (NOT (args->'to_user_ids' ? a::text) OR (mode='sole') IS DISTINCT FROM (jsonb_array_length(args->'to_user_ids')=1))
 THEN RAISE EXCEPTION 'Self approval mode does not match exact To set' USING ERRCODE='22023'; END IF;
 -- Same lock order as the underlying immutable request transaction.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':send_submit:'||req::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND created_by=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 IF v.state='Draft' THEN
  d:=convay_private.studio_read_draft(p_tenant,r,ver);
 ELSE
  IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL OR NOT EXISTS(SELECT 1 FROM convay_private.studio_requests z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no=ver AND z.actor_id=a AND z.operation='send_submit' AND z.request_id=req)
  THEN RAISE EXCEPTION 'Exact original submission required' USING ERRCODE='42501'; END IF;
  SELECT content INTO STRICT d FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 END IF;
 FOREACH k IN ARRAY ARRAY['item_ids','library_link_ids','staged_upload_ids'] LOOP
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO got FROM jsonb_array_elements_text(args->k) x;
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO expected FROM (
   SELECT e->>CASE k WHEN 'staged_upload_ids' THEN 'upload_id' ELSE 'id' END AS x
   FROM jsonb_array_elements(CASE k WHEN 'item_ids' THEN d->'items' WHEN 'library_link_ids' THEN d->'links' ELSE d->'staged_attachments' END) e
  ) ids;
  IF got IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Submission manifest changed: %',k USING ERRCODE='40001'; END IF;
 END LOOP;

 IF v.state IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Draft render unavailable' USING ERRCODE='23514';END IF;
 PERFORM convay_private.studio_lock_tree(p_tenant,r,ver,exp);
 d:=convay_private.studio_read_draft(p_tenant,r,ver);root:=d->'root';meta:=root->'agenda_studio';
 PERFORM convay_private.studio_validate_progression(p_tenant,d);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(d->'items') x WHERE x->>'confidentiality' NOT IN ('Public','Internal')) THEN RAISE EXCEPTION 'Classification mapping not certified' USING ERRCODE='23503'; END IF;
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),root->>'confidentiality',args->'to_user_ids',args->'cc_user_ids');
 cover:=convay_private.studio_validate_cover(jsonb_build_object('subject',args->'subject','message',args->'message'));
 IF NULLIF(cover->>'subject','') IS NULL OR cover->>'subject' IS DISTINCT FROM meta->>'subject' OR cover->>'message' IS DISTINCT FROM meta->>'message' OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_to') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_to') x) OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_cc') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_cc') x) THEN RAISE EXCEPTION 'Confirmed cover or recipients changed' USING ERRCODE='40001'; END IF;
 actual:=convay_private.studio_content_hash(root,d->'items',meta,d->'links',d->'staged_attachments');
 IF meta->'template_confirmed' IS DISTINCT FROM 'true'::jsonb OR meta->>'template_confirmed_revision' IS DISTINCT FROM v.revision::text OR meta->>'template_key' IS DISTINCT FROM args->>'template_key' OR
 meta->'template_revision' IS DISTINCT FROM args->'template_revision' OR actual IS DISTINCT FROM meta->>'template_confirmed_sha256' OR actual IS DISTINCT FROM args->>'content_sha256' THEN RAISE EXCEPTION 'Confirmed exact template/content required' USING ERRCODE='40001'; END IF;
 FOR p IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,r,ver,p.item_id,p.link_id);
 END LOOP;

 SELECT * INTO config FROM convay_private.studio_render_certifications WHERE tenant_id=p_tenant AND locale=p_locale AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Certified renderer unavailable' USING ERRCODE='23503';END IF;
 -- Use the same recipient metadata and exact pin metadata as the frozen snapshot.
 meta:=meta||jsonb_build_object('recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb);
 d:=jsonb_set(d,'{root,agenda_studio}',meta,true);
 d:=jsonb_set(d,'{links}',COALESCE((SELECT jsonb_agg(x||jsonb_build_object('sha256',l.sha256,'file_name',l.file_name,'mime_type',l.mime_type,'bytes',l.bytes,
 'version_label',(SELECT 'v'||NULLIF(e.payload->>'version_number','') FROM public.convay_entity_records e WHERE e.entity_key='bms.docversions' AND e.record_id=l.document_version_id AND e.tenant_id=p_tenant)) ORDER BY l.item_id,l.display_order,l.link_id)
 FROM jsonb_array_elements(d->'links') x JOIN convay_private.studio_attachment_link l ON l.link_id::text=x->>'id' AND l.tenant_id=p_tenant AND l.root_id=r AND l.version_no=ver),'[]'),true);
 -- Resolve immutable display identities only for referenced, currently scoped
 -- users; never fetch live names in the private rendering browser.
 SELECT COALESCE(jsonb_object_agg(u.user_id::text,u.display_name),'{}'::jsonb) INTO names
 FROM public.user_profiles u JOIN convay_private.tenant_memberships m ON m.user_id=u.user_id AND m.tenant_id=p_tenant
 WHERE u.account_status='active' AND m.membership_state='active' AND m.revoked_at IS NULL
 AND u.user_id::text IN (SELECT x->>'owner_user_id' FROM (SELECT d->'root' x UNION ALL SELECT value FROM jsonb_array_elements(d->'items')) q
 UNION SELECT x->>'presenter_user_id' FROM (SELECT d->'root' x UNION ALL SELECT value FROM jsonb_array_elements(d->'items')) q);
 IF EXISTS(SELECT 1 FROM (SELECT d->'root' x UNION ALL SELECT value FROM jsonb_array_elements(d->'items')) q
 CROSS JOIN LATERAL (VALUES(x->>'owner_user_id'),(x->>'presenter_user_id')) ids(id)
 WHERE NULLIF(ids.id,'') IS NOT NULL AND NULLIF(names->>ids.id,'') IS NULL)
 THEN RAISE EXCEPTION 'Exact scoped render display identity unavailable' USING ERRCODE='23503';END IF;
 RETURN jsonb_build_object('tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,'content',d,
 'presentation',jsonb_build_object('locale',p_locale,'renderer_revision',config.renderer_revision,'organization',config.organization,'assets',config.assets,'content_sha256',actual,'resolved_user_names',names));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_prepare_render(uuid,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_agenda_submit_verified(p_actor uuid,p_request jsonb,p_locale text,p_stage text,p_render_sha256 text DEFAULT NULL,p_storage_version text DEFAULT NULL,p_bytes_b64 text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_sub text:=current_setting('request.jwt.claim.sub',true); old_claims text:=current_setting('request.jwt.claims',true);
 t uuid; req uuid; r text; ver int; h text; render jsonb; rh text; c convay_private.studio_submission_claims; result jsonb; bytes bytea; ah text; path text;
BEGIN
 IF p_actor IS NULL OR p_locale IS NULL OR p_locale NOT IN ('en','bn') OR p_stage IS NULL OR p_stage NOT IN ('resolve','commit')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 THEN RAISE EXCEPTION 'Invalid trusted submission request' USING ERRCODE='22023';END IF;
 IF p_stage='resolve' AND (p_render_sha256 IS NOT NULL OR p_storage_version IS NOT NULL OR p_bytes_b64 IS NOT NULL)
 OR p_stage='commit' AND (p_render_sha256 IS NULL OR p_render_sha256 !~ '^[0-9a-f]{64}$' OR p_storage_version IS NULL OR length(p_storage_version) NOT BETWEEN 1 AND 180
 OR p_bytes_b64 IS NULL OR length(p_bytes_b64) NOT BETWEEN 4 AND 20971520 OR length(p_bytes_b64)%4<>0 OR p_bytes_b64 !~ '^[A-Za-z0-9+/]+={0,2}$')
 THEN RAISE EXCEPTION 'Invalid trusted artifact evidence' USING ERRCODE='22023';END IF;
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated')::text,true);
 IF auth.uid() IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Verified actor unavailable' USING ERRCODE='42501';END IF;
 t:=convay_private.studio_resolve_tenant_context('send_submit',p_request);
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;
 h:=encode(sha256(convert_to(jsonb_build_object('request',p_request,'locale',p_locale)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||p_actor::text||':send_submit:'||req::text,0));
 SELECT * INTO c FROM convay_private.studio_submission_claims WHERE tenant_id=t AND actor_id=p_actor AND request_id=req FOR UPDATE;
 IF FOUND AND (c.input_sha256 IS DISTINCT FROM h OR c.root_id IS DISTINCT FROM r OR c.version_no IS DISTINCT FROM ver OR c.locale IS DISTINCT FROM p_locale) THEN RAISE EXCEPTION 'Submission request identity conflict' USING ERRCODE='40001';END IF;
 IF c.request_id IS NOT NULL AND EXISTS(SELECT 1 FROM convay_private.studio_requests z WHERE z.tenant_id=t AND z.actor_id=p_actor AND z.request_id=req AND z.operation='send_submit') THEN
  IF p_stage='commit' THEN
   IF p_render_sha256 IS DISTINCT FROM c.render_sha256 THEN RAISE EXCEPTION 'Render identity changed' USING ERRCODE='40001';END IF;
   -- A recovery commit must describe exactly the already committed artifact.
   -- Do not depend on mutable Storage availability for a receipt lookup.
   IF NOT EXISTS(SELECT 1 FROM convay_private.studio_snapshots z
    WHERE z.tenant_id=t AND z.root_id=r AND z.version_no=ver
      AND z.artifact_sha256=encode(sha256(decode(p_bytes_b64,'base64')),'hex')
      AND z.presentation->>'storage_version'=p_storage_version
      AND z.presentation->>'render_sha256'=c.render_sha256)
   THEN RAISE EXCEPTION 'Committed artifact evidence changed' USING ERRCODE='40001';END IF;
  END IF;
  result:=jsonb_build_object('receipt',convay_private.studio_dispatch_submit(t,p_request,NULL,NULL,NULL,NULL));
 ELSE
  IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled AND phase2_submission_enabled)
  THEN RAISE EXCEPTION 'Trusted submission not activated' USING ERRCODE='42501';END IF;
  render:=convay_private.studio_prepare_render(t,p_request,p_locale);
  rh:=encode(sha256(convert_to(render::text,'UTF8')),'hex');
  IF c.request_id IS NOT NULL AND c.render_sha256 IS DISTINCT FROM rh THEN RAISE EXCEPTION 'Render source changed' USING ERRCODE='40001';END IF;
  IF p_stage='resolve' THEN
   INSERT INTO convay_private.studio_submission_claims(tenant_id,actor_id,request_id,root_id,version_no,locale,input_sha256,render_sha256)
   VALUES(t,p_actor,req,r,ver,p_locale,h,rh) ON CONFLICT DO NOTHING;
   result:=jsonb_build_object('claim',render||jsonb_build_object('render_sha256',rh));
  ELSE
   IF c.request_id IS NULL OR p_render_sha256 IS DISTINCT FROM rh THEN RAISE EXCEPTION 'Exact prepared render required' USING ERRCODE='40001';END IF;
   bytes:=decode(p_bytes_b64,'base64');ah:=encode(sha256(bytes),'hex');
   path:=t::text||'/'||encode(convert_to(r,'UTF8'),'hex')||'/'||ver::text||'/'||ah||'/print.pdf';
   result:=jsonb_build_object('receipt',convay_private.studio_dispatch_submit(t,p_request,(render->'presentation')||jsonb_build_object('artifact_sha256',ah,'render_sha256',rh),path,p_storage_version,bytes));
  END IF;
 END IF;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_submit_verified(uuid,jsonb,text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_submit_verified(uuid,jsonb,text,text,text,text,text) TO service_role;

-- The trusted submission transport must re-read the exact private Storage
-- version before and after byte verification. Browser actors cannot call this.
CREATE FUNCTION public.convay_agenda_submit_artifact_version(p_actor uuid,p_request jsonb,p_locale text,p_render_sha256 text,p_artifact_sha256 text,p_bytes bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE x jsonb; c jsonb; path text; o storage.objects;
BEGIN
 IF p_render_sha256 IS NULL OR p_render_sha256 !~ '^[0-9a-f]{64}$' OR p_artifact_sha256 IS NULL OR p_artifact_sha256 !~ '^[0-9a-f]{64}$'
 OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 15728640 THEN RAISE EXCEPTION 'Invalid artifact identity' USING ERRCODE='22023';END IF;
 x:=public.convay_agenda_submit_verified(p_actor,p_request,p_locale,'resolve');
 IF x ? 'receipt' THEN
  RETURN x;
 END IF;
 c:=x->'claim';
 IF c->>'render_sha256' IS DISTINCT FROM p_render_sha256 THEN RAISE EXCEPTION 'Render claim changed' USING ERRCODE='40001';END IF;
 path:=(c->>'tenant_id')||'/'||encode(convert_to(c->>'root_id','UTF8'),'hex')||'/'||(c->>'version_no')||'/'||p_artifact_sha256||'/print.pdf';
 IF NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id='agenda-artifacts' AND NOT b.public FOR SHARE) THEN RAISE EXCEPTION 'Private artifact bucket unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO o FROM storage.objects WHERE bucket_id='agenda-artifacts' AND name=path FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('storage_version',NULL);END IF;
 IF NULLIF(o.version,'') IS NULL OR o.metadata->>'size' IS DISTINCT FROM p_bytes::text OR o.metadata->>'mimetype' IS DISTINCT FROM 'application/pdf'
 THEN RAISE EXCEPTION 'Artifact object metadata changed' USING ERRCODE='40001';END IF;
 RETURN jsonb_build_object('storage_version',o.version);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_submit_artifact_version(uuid,jsonb,text,text,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_submit_artifact_version(uuid,jsonb,text,text,text,bigint) TO service_role;

-- C07/C08: approval-triggered publication into existing Library records.
-- No automatic tenant assignment, new privilege, broader share or activation.
-- Service fetches the immutable staged bytes, writes without overwrite to the
-- deterministic destination, re-reads the stored object, then commits evidence.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_publication_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE convay_private.studio_publication_policy(
 tenant_id uuid PRIMARY KEY REFERENCES convay_private.tenants(id), enabled boolean NOT NULL DEFAULT false,
 doc_type text NOT NULL CHECK(length(btrim(doc_type)) BETWEEN 1 AND 180)
);
CREATE TABLE convay_private.studio_publication_intent(
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,tenant_id uuid NOT NULL,
 entity_key text NOT NULL CHECK(entity_key IN ('bms.documents','bms.docversions','bms.doc.access')),record_id text NOT NULL,
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id)
);
ALTER TABLE convay_private.studio_publication_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_publication_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_publication_policy,convay_private.studio_publication_intent FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE convay_private.studio_publications ADD COLUMN claim_sha256 text,
 ADD COLUMN destination_version text, ADD COLUMN registration_receipt jsonb,
 ADD CONSTRAINT studio_publication_claim_hash CHECK(claim_sha256 IS NULL OR claim_sha256 ~ '^[0-9a-f]{64}$'),
 ADD CONSTRAINT studio_publication_registration_evidence CHECK((state='registered')=(destination_version IS NOT NULL AND registration_receipt IS NOT NULL));
CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid() THEN
   DELETE FROM convay_private.studio_meeting_link_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN
    PERFORM convay_private.studio_validate_meeting_pin(NEW);
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key IN ('bms.documents','bms.docversions','bms.doc.access') AND NEW.created_by=auth.uid()
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_view')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_upload')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_approve')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_share')
   AND convay_private.studio_tenant_enabled(NEW.tenant_id) THEN
   DELETE FROM convay_private.studio_publication_intent i WHERE i.transaction_id=txid_current() AND i.backend_pid=pg_backend_pid()
    AND i.actor_id=auth.uid() AND i.tenant_id=NEW.tenant_id AND i.entity_key=NEW.entity_key AND i.record_id=NEW.record_id
    AND i.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;



CREATE FUNCTION convay_private.studio_publication_owner_allowed(p_tenant uuid,p_root text,p_version int,p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT p_actor IS NOT NULL AND convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,p_actor) IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['doc_view','doc_upload','doc_approve','doc_share']) AS x(code) WHERE NOT convay_private.studio_user_has_grant(p_tenant,p_actor,x.code))
$$;
REVOKE ALL ON FUNCTION convay_private.studio_publication_owner_allowed(uuid,text,int,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_publication_claim(p_tenant uuid,p_upload uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE p convay_private.studio_publications; v convay_private.studio_versions; s convay_private.studio_snapshots; u convay_private.studio_uploads;
 policy convay_private.studio_publication_policy; candidate uuid; owner uuid; owner_name text; conf text; rank int; pins jsonb; viewers jsonb; dest text; to_count int; ok_count int;
BEGIN
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled AND phase2_publication_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO policy FROM convay_private.studio_publication_policy WHERE tenant_id=p_tenant AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Existing Library policy not certified' USING ERRCODE='23503';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approved publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p.root_id AND version_no=p.version_no FOR SHARE;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p.root_id AND version_no=p.version_no FOR SHARE;
 SELECT * INTO STRICT u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND upload_id=p_upload AND root_id=p.root_id FOR SHARE;
 SELECT count(*),count(*) FILTER(WHERE d.decision='approved') INTO to_count,ok_count FROM convay_private.studio_recipients r LEFT JOIN convay_private.studio_decisions d ON d.tenant_id=r.tenant_id AND d.root_id=r.root_id AND d.version_no=r.version_no AND d.user_id=r.user_id WHERE r.tenant_id=p_tenant AND r.root_id=p.root_id AND r.version_no=p.version_no AND r.kind='to';
 IF v.state IS DISTINCT FROM 'Approved' OR v.archived_at IS NOT NULL OR to_count<1 OR to_count<>ok_count OR u.state IS DISTINCT FROM 'verified'
 OR s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(s.content->'root',s.content->'items',s.content->'root'->'agenda_studio',s.content->'links',s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Approved immutable publication unavailable' USING ERRCODE='23514';END IF;
 SELECT jsonb_agg(x ORDER BY x->>'agenda_id',x->>'id') INTO pins FROM jsonb_array_elements(s.content->'staged_attachments') x WHERE x->>'upload_id'=p_upload::text;
 IF pins IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(pins) x WHERE x->>'sha256' IS DISTINCT FROM u.sha256 OR x->>'file_name' IS DISTINCT FROM u.file_name OR x->>'mime_type' IS DISTINCT FROM u.mime_type OR x->>'bytes' IS DISTINCT FROM u.bytes::text)
 THEN RAISE EXCEPTION 'Approved attachment pins differ' USING ERRCODE='23514';END IF;
 SELECT max(convay_private.studio_confidentiality_rank(x->>'confidentiality')) INTO rank FROM (SELECT s.content->'root' x UNION ALL SELECT value FROM jsonb_array_elements(s.content->'items') WHERE value->>'id' IN (SELECT y->>'agenda_id' FROM jsonb_array_elements(pins) y)) rows;
 -- The existing certification covers Public/Internal only; never downgrade.
 conf:=CASE WHEN rank=convay_private.studio_confidentiality_rank('Public') THEN 'Public' WHEN rank=convay_private.studio_confidentiality_rank('Internal') THEN 'Internal' ELSE NULL END;
 IF conf IS NULL THEN RAISE EXCEPTION 'Classification mapping not certified' USING ERRCODE='23503';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id='agenda-staging' AND o.name=u.storage_path AND o.version=u.storage_version AND o.metadata->>'size'=u.bytes::text AND o.metadata->>'mimetype'=u.mime_type FOR SHARE OF o,b)
 OR NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id='convay-documents' AND NOT b.public AND b.file_size_limit>=u.bytes FOR SHARE)
 THEN RAISE EXCEPTION 'Exact private source or destination unavailable' USING ERRCODE='23503';END IF;
 IF s.content->'root'->>'owner_user_id' ~* '^[0-9a-f-]{36}$' THEN candidate:=(s.content->'root'->>'owner_user_id')::uuid;END IF;
 owner:=CASE WHEN convay_private.studio_publication_owner_allowed(p_tenant,p.root_id,p.version_no,candidate) THEN candidate WHEN convay_private.studio_publication_owner_allowed(p_tenant,p.root_id,p.version_no,v.created_by) THEN v.created_by END;
 IF owner IS NULL THEN RAISE EXCEPTION 'No existing authorized Library owner' USING ERRCODE='42501';END IF;
 SELECT display_name INTO STRICT owner_name FROM public.user_profiles WHERE user_id=owner AND account_status='active';
 -- Always include the owner grant. Existing unshared non-sensitive documents
 -- otherwise have tenant-wide access. Only currently eligible frozen users
 -- with existing doc_view can receive a view grant; no invented permissions.
 SELECT COALESCE(jsonb_agg(x ORDER BY x),'[]') INTO viewers FROM (
  SELECT owner x UNION SELECT r.user_id FROM convay_private.studio_recipients r
  WHERE r.tenant_id=p_tenant AND r.root_id=p.root_id AND r.version_no=p.version_no AND convay_private.studio_frozen_capacity(p_tenant,p.root_id,p.version_no,r.user_id) IS NOT NULL AND convay_private.studio_user_has_grant(p_tenant,r.user_id,'doc_view')
 ) members;
 dest:=p.document_id||'/'||p.document_version_id||'/original/'||p_upload::text;
 RETURN jsonb_build_object('tenant_id',p_tenant,'upload_id',p_upload,'root_id',p.root_id,'version_no',p.version_no,'owner_user_id',owner,'owner_name',owner_name,
 'document_id',p.document_id,'document_version_id',p.document_version_id,'doc_type',policy.doc_type,'folder_id',NULL,'confidentiality',conf,'viewers',viewers,
 'source_bucket','agenda-staging','source_path',u.storage_path,'source_version',u.storage_version,'destination_bucket','convay-documents','destination_path',dest,'sha256',u.sha256,'bytes',u.bytes,'file_name',u.file_name,'mime_type',u.mime_type,'pins',pins);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_publication_claim(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_agenda_publication_verified(p_tenant uuid,p_upload uuid,p_stage text,p_claim_sha256 text DEFAULT NULL,p_destination_version text DEFAULT NULL,p_bytes_b64 text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_sub text:=current_setting('request.jwt.claim.sub',true);old_claims text:=current_setting('request.jwt.claims',true);
 p convay_private.studio_publications; c jsonb; hash text; bytes bytea; owner uuid; name text; doc text; ver text; ref text; item jsonb; payload jsonb; key text; id text; viewer text; out jsonb;
BEGIN
 IF p_tenant IS NULL OR p_upload IS NULL OR p_stage IS NULL OR p_stage NOT IN ('resolve','commit','retry')
 OR (p_stage='resolve' AND (p_claim_sha256 IS NOT NULL OR p_destination_version IS NOT NULL OR p_bytes_b64 IS NOT NULL))
 OR (p_stage IN ('commit','retry') AND (p_claim_sha256 IS NULL OR p_claim_sha256 !~ '^[0-9a-f]{64}$'))
 OR (p_stage='commit' AND (p_destination_version IS NULL OR length(p_destination_version) NOT BETWEEN 1 AND 180 OR p_bytes_b64 IS NULL OR length(p_bytes_b64) NOT BETWEEN 4 AND 20971520 OR length(p_bytes_b64)%4<>0 OR p_bytes_b64 !~ '^[A-Za-z0-9+/]+={0,2}$'))
 OR (p_stage='retry' AND (p_destination_version IS NOT NULL OR p_bytes_b64 IS NOT NULL)) THEN RAISE EXCEPTION 'Invalid verified publication request' USING ERRCODE='22023';END IF;
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_publication_enabled AND phase2_workflow_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approved publication unavailable' USING ERRCODE='42501';END IF;
 IF p.state='registered' THEN
  IF p_stage<>'resolve' AND p_claim_sha256 IS DISTINCT FROM p.claim_sha256 THEN RAISE EXCEPTION 'Publication claim changed' USING ERRCODE='40001';END IF;
  IF p_stage='commit' AND (p_destination_version IS DISTINCT FROM p.destination_version OR encode(sha256(decode(p_bytes_b64,'base64')),'hex') IS DISTINCT FROM p.registration_receipt->>'sha256') THEN RAISE EXCEPTION 'Publication receipt evidence changed' USING ERRCODE='40001';END IF;
  RETURN jsonb_build_object('receipt',p.registration_receipt);
 END IF;
 IF p_stage='retry' THEN
  IF p.state<>'processing' OR p.claim_sha256 IS DISTINCT FROM p_claim_sha256 THEN RAISE EXCEPTION 'Exact processing claim required' USING ERRCODE='40001';END IF;
  UPDATE convay_private.studio_publications SET state='retry',next_attempt_at=statement_timestamp()+interval '1 minute'*least(60,greatest(1,p.attempt)),safe_error='Storage or registration retry required' WHERE tenant_id=p_tenant AND upload_id=p_upload;
  RETURN jsonb_build_object('state','retry','upload_id',p_upload);
 END IF;
 c:=convay_private.studio_publication_claim(p_tenant,p_upload);hash:=encode(sha256(convert_to(c::text,'UTF8')),'hex');
 IF p_stage='resolve' THEN
  IF p.state='processing' AND p.next_attempt_at>statement_timestamp() AND p.claim_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Publication claim changed' USING ERRCODE='40001';END IF;
  IF p.state='retry' AND p.next_attempt_at>statement_timestamp() THEN RAISE EXCEPTION 'Publication retry not due' USING ERRCODE='55000';END IF;
  IF p.state<>'processing' OR p.next_attempt_at<=statement_timestamp() THEN UPDATE convay_private.studio_publications SET state='processing',attempt=attempt+1,next_attempt_at=statement_timestamp()+interval '5 minutes',claim_sha256=hash,safe_error=NULL WHERE tenant_id=p_tenant AND upload_id=p_upload;END IF;
  RETURN jsonb_build_object('claim',c||jsonb_build_object('claim_sha256',hash));
 END IF;
 IF p.state<>'processing' OR p.claim_sha256 IS DISTINCT FROM hash OR p_claim_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Exact current publication claim required' USING ERRCODE='40001';END IF;
 bytes:=decode(p_bytes_b64,'base64');
 IF octet_length(bytes)::bigint IS DISTINCT FROM (c->>'bytes')::bigint OR encode(sha256(bytes),'hex') IS DISTINCT FROM c->>'sha256'
 OR NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id='convay-documents' AND o.name=c->>'destination_path' AND o.version=p_destination_version AND o.metadata->>'size'=c->>'bytes' AND o.metadata->>'mimetype'=c->>'mime_type' FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Verified destination bytes or version mismatch' USING ERRCODE='23514';END IF;
 owner:=(c->>'owner_user_id')::uuid;name:=c->>'owner_name';doc:=p.document_id;ver:=p.document_version_id;ref:='file:'||doc||':'||ver;
 PERFORM set_config('request.jwt.claim.sub',owner::text,true);PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner,'role','authenticated')::text,true);
 IF auth.uid() IS DISTINCT FROM owner THEN RAISE EXCEPTION 'Existing Library actor unavailable' USING ERRCODE='42501';END IF;
 -- One transaction, with existing state/ownership triggers and exact scoped
 -- insertion intents. Never use upsert to replace another document or version.
 FOR item IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  jsonb_build_object('key','bms.documents','id',doc,'payload',jsonb_build_object('id',doc,'doc_id',doc,'doc_name',c->>'file_name','doc_number',doc,'doc_type',c->>'doc_type','related_meeting','','related_agenda',p.root_id,'owner',name,'version','1.0','confidentiality',c->>'confidentiality','effective_date','','expiry_date','','acknowledgement_required','No','approval_status','Approved','created_at',statement_timestamp(),'file_name',c->>'file_name','mime_type',c->>'mime_type','file_size',c->'bytes','original_file_ref',ref,'content_type','uploaded','workflow_status','Approved','current_version_id',ver,'folder_id',NULL,'studio_source_upload_id',p_upload,'studio_source_root_id',p.root_id,'studio_source_version_no',p.version_no)),
  jsonb_build_object('key','bms.docversions','id',ver,'payload',jsonb_build_object('id',ver,'version_id',ver,'document_id',doc,'document_name',c->>'file_name','version_number','1.0','change_summary','Approved agenda attachment','created_by',name,'created_at',statement_timestamp(),'approval_status','Approved','original_file_ref',ref,'snapshot_type','publish','file_size',c->'bytes','checksum',c->>'sha256','is_approved',true))
 )) LOOP
  key:=item->>'key';id:=item->>'id';payload:=item->'payload';
  INSERT INTO convay_private.studio_publication_intent VALUES(txid_current(),pg_backend_pid(),owner,p_tenant,key,id,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES(key,id,p_tenant,owner,payload);
  DELETE FROM convay_private.studio_publication_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND entity_key=key AND record_id=id;
 END LOOP;
 FOR viewer IN SELECT value FROM jsonb_array_elements_text(c->'viewers') LOOP
  id:='DA-STUDIO-'||md5(doc||':'||viewer);payload:=jsonb_build_object('id',id,'document_id',doc,'subject_type','user','subject_id',viewer,'permission','view','granted_by',name,'granted_at',statement_timestamp());
  INSERT INTO convay_private.studio_publication_intent VALUES(txid_current(),pg_backend_pid(),owner,p_tenant,'bms.doc.access',id,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES('bms.doc.access',id,p_tenant,owner,payload);
  DELETE FROM convay_private.studio_publication_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND entity_key='bms.doc.access' AND record_id=id;
 END LOOP;
 INSERT INTO public.convay_document_content(id,document_id,version_id,content_type,storage_path,mime_type,file_name,size)
 VALUES(ref,doc,ver,'original_file',c->>'destination_path',c->>'mime_type',c->>'file_name',(c->>'bytes')::bigint);
 IF NOT convay_private.studio_library_actor_allowed(p_tenant,owner,doc) OR NOT COALESCE(convay_private.document_scope_authorized(doc,'view'),false) THEN RAISE EXCEPTION 'Registered Library ownership not confirmed' USING ERRCODE='42501';END IF;
 out:=jsonb_build_object('state','registered','tenant_id',p_tenant,'upload_id',p_upload,'root_id',p.root_id,'version_no',p.version_no,'document_id',doc,'document_version_id',ver,'sha256',c->>'sha256','destination_path',c->>'destination_path','destination_version',p_destination_version,'registered_at',statement_timestamp());
 UPDATE convay_private.studio_publications SET state='registered',registered_at=statement_timestamp(),destination_version=p_destination_version,registration_receipt=out,safe_error=NULL WHERE tenant_id=p_tenant AND upload_id=p_upload;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN jsonb_build_object('receipt',out);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_publication_verified(uuid,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_publication_verified(uuid,uuid,text,text,text,text) TO service_role;

-- Trusted worker reads the exact provider version on both sides of its byte
-- readback. The claim and existing scope are checked again, not client supplied.
CREATE FUNCTION public.convay_agenda_publication_destination_version(p_tenant uuid,p_upload uuid,p_claim_sha256 text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p convay_private.studio_publications; c jsonb; v text;
BEGIN
 IF p_tenant IS NULL OR p_upload IS NULL OR p_claim_sha256 IS NULL OR p_claim_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid publication identity' USING ERRCODE='22023';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND OR p.state<>'processing' OR p.claim_sha256 IS DISTINCT FROM p_claim_sha256 THEN RAISE EXCEPTION 'Exact processing claim required' USING ERRCODE='40001';END IF;
 c:=convay_private.studio_publication_claim(p_tenant,p_upload);
 IF encode(sha256(convert_to(c::text,'UTF8')),'hex') IS DISTINCT FROM p_claim_sha256 THEN RAISE EXCEPTION 'Publication claim changed' USING ERRCODE='40001';END IF;
 SELECT o.version INTO v FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
 WHERE o.bucket_id='convay-documents' AND o.name=c->>'destination_path' AND o.metadata->>'size'=c->>'bytes' AND o.metadata->>'mimetype'=c->>'mime_type' FOR SHARE OF o,b;
 RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_publication_destination_version(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_publication_destination_version(uuid,uuid,text) TO service_role;

-- A bounded service-only queue reader. No activation or scheduled execution
-- is installed here. The verified worker still resolves and rechecks each item.
CREATE FUNCTION public.convay_agenda_publication_due(p_limit int DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 3 THEN RAISE EXCEPTION 'Invalid publication batch limit' USING ERRCODE='22023';END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_publication_enabled AND phase2_workflow_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('tenant_id',q.tenant_id,'upload_id',q.upload_id) ORDER BY q.next_attempt_at,q.tenant_id,q.upload_id),'[]'::jsonb)
 FROM (SELECT p.tenant_id,p.upload_id,p.next_attempt_at FROM convay_private.studio_publications p
 JOIN convay_private.studio_publication_policy pol ON pol.tenant_id=p.tenant_id AND pol.enabled
 WHERE p.state IN ('queued','retry','processing') AND p.next_attempt_at<=statement_timestamp() AND convay_private.studio_tenant_enabled(p.tenant_id)
 ORDER BY p.next_attempt_at,p.tenant_id,p.upload_id LIMIT p_limit) q);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_publication_due(int) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_publication_due(int) TO service_role;

-- C16: permanent Studio draft from an exact reviewed temporary source.
-- The original temporary row, meeting, sessions and decisions are never rewritten.
-- No automatic recipients, approval, tenant assignment or activation.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase3_temporary_promotion_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE convay_private.studio_temporary_promotions(
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id),
 source_id text NOT NULL, source_meeting_id text NOT NULL, source_revision bigint NOT NULL CHECK(source_revision>0),
 source_sha256 text NOT NULL CHECK(source_sha256~'^[0-9a-f]{64}$'),
 promoted_root_id text NOT NULL UNIQUE, promoted_version_no int NOT NULL DEFAULT 1 CHECK(promoted_version_no=1),
 actor_id uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,source_id),
 FOREIGN KEY(tenant_id,promoted_root_id,promoted_version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT
);
CREATE TABLE convay_private.studio_temporary_promotion_receipts(
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES auth.users(id),request_id uuid NOT NULL,
 source_id text NOT NULL,input_sha256 text NOT NULL CHECK(input_sha256~'^[0-9a-f]{64}$'),result jsonb NOT NULL,
 PRIMARY KEY(tenant_id,actor_id,request_id),
 FOREIGN KEY(tenant_id,source_id) REFERENCES convay_private.studio_temporary_promotions(tenant_id,source_id) ON DELETE RESTRICT
);
ALTER TABLE convay_private.studio_temporary_promotions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_temporary_promotion_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_temporary_promotions,convay_private.studio_temporary_promotion_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_temp_promotion_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_temporary_promotions FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();
CREATE TRIGGER studio_temp_promotion_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_temporary_promotion_receipts FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();

CREATE FUNCTION convay_private.studio_promote_temporary(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();t uuid;req uuid;sid text;mid text;args jsonb;src public.convay_entity_records;m public.convay_entity_records;
 prior convay_private.studio_temporary_promotion_receipts;prom convay_private.studio_temporary_promotions;
 conf text;body_id text;body_name text;session_id text;interaction_id text;source_hash text;input_hash text;expected bigint;
 rid text;root jsonb;meta jsonb;patch jsonb;name text;presenter text;rev bigint;result jsonb;
BEGIN
 IF a IS NULL OR p_operation NOT IN ('temp_agenda_promote','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR p_request->'version_no' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact temporary promotion envelope required' USING ERRCODE='22023';END IF;
 sid:=p_request->>'root_id';req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'expected_operation' IS DISTINCT FROM 'temp_agenda_promote' OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args?'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM '1'::jsonb)
  THEN RAISE EXCEPTION 'Exact promotion receipt required' USING ERRCODE='22023';END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('temp_agenda_id','source_meeting_id')) OR args->>'temp_agenda_id' IS DISTINCT FROM sid
   OR jsonb_typeof(args->'source_meeting_id') IS DISTINCT FROM 'string' OR length(args->>'source_meeting_id') NOT BETWEEN 1 AND 180
  THEN RAISE EXCEPTION 'Exact temporary source required' USING ERRCODE='22023';END IF;
  expected:=convay_private.studio_parse_revision(p_request->'expected_revision');input_hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 -- Resolve the actual source tenant; a client hint never confers membership.
 SELECT tenant_id INTO t FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=sid
 AND tenant_id IS NOT NULL AND (p_request->>'tenant_id' IS NULL OR tenant_id::text=p_request->>'tenant_id');
 IF t IS NULL OR NOT convay_private.studio_user_has_grant(t,a,'agd_view') OR NOT convay_private.studio_user_has_grant(t,a,'agd_submit')
 OR NOT convay_private.studio_user_has_grant(t,a,'agd_approve') OR NOT convay_private.studio_user_has_grant(t,a,'mtg_view')
 THEN RAISE EXCEPTION 'Authorized temporary agenda required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||a::text||':temp_agenda_promote:'||req::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':temp-source:'||sid,0));
 SELECT * INTO src FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t AND record_id=sid FOR SHARE;
 IF NOT FOUND OR src.payload->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR src.payload->>'approval_status' IS DISTINCT FROM 'Approved'
 OR src.payload?'studio_root_id' OR NULLIF(src.payload->>'archived_at','') IS NOT NULL
 OR NULLIF(src.payload->>'parent_agenda_id','') IS NOT NULL OR COALESCE(src.payload->>'agenda_level','1')<>'1'
 OR jsonb_typeof(src.payload->'approval_history') IS DISTINCT FROM 'array'
 OR src.payload->'approval_history'->-1->>'action' IS DISTINCT FROM 'approve'
 OR src.payload->'approval_history'->-1->>'status' IS DISTINCT FROM 'Approved'
 THEN RAISE EXCEPTION 'Reviewed approved temporary source required' USING ERRCODE='23514';END IF;
 mid:=COALESCE(NULLIF(src.payload->>'source_meeting_id',''),NULLIF(src.payload->>'meeting_id',''));
 session_id:=NULLIF(src.payload->>'source_session_id','');interaction_id:=NULLIF(src.payload->>'source_interaction_id','');
 IF mid IS NULL OR session_id IS NULL OR interaction_id IS NULL OR (NULLIF(src.payload->>'meeting_id','') IS NOT NULL AND src.payload->>'meeting_id' IS DISTINCT FROM mid)
 OR (p_operation<>'result' AND args->>'source_meeting_id' IS DISTINCT FROM mid)
 THEN RAISE EXCEPTION 'Exact historical meeting provenance required' USING ERRCODE='23514';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND tenant_id=t AND record_id=mid FOR SHARE;
 IF NOT FOUND OR m.payload->>'meeting_id' IS DISTINCT FROM mid OR COALESCE(m.payload->>'approval_status','') NOT IN
 ('Awaiting Minutes','Completed','Closed','Minutes Under Review','Minutes Approved','Minutes Published','Archived')
 THEN RAISE EXCEPTION 'Closed source meeting required' USING ERRCODE='23514';END IF;
 body_id:=NULLIF(m.payload->>'governance_body_id','');conf:=src.payload->>'confidentiality';
 IF body_id IS NULL OR (NULLIF(src.payload->>'governance_body_id','') IS NOT NULL AND src.payload->>'governance_body_id' IS DISTINCT FROM body_id)
 OR NOT convay_private.studio_recipient_eligible(t,a,a,body_id,conf,'cc') THEN RAISE EXCEPTION 'Current meeting/body/classification scope required' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.liveSessions' AND e.payload->>'meeting_id'=mid ORDER BY e.record_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.liveSessions' AND e.payload->>'meeting_id'=mid AND (e.tenant_id IS DISTINCT FROM t OR e.payload->>'session_status' IS DISTINCT FROM 'ended'))
 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.liveSessions' AND e.tenant_id=t AND e.record_id=session_id AND e.payload->>'meeting_id'=mid AND e.payload->>'session_status'='ended')
 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingInteractions' AND e.tenant_id=t AND e.record_id=interaction_id AND e.created_by=src.created_by AND e.payload->>'meeting_id'=mid AND e.payload->>'agenda_id'=sid AND e.payload->>'interaction_type'='agenda_change' AND e.payload->'metadata'->'is_temporary'='true'::jsonb AND e.payload->'metadata'->>'session_id'=session_id FOR SHARE)
 THEN RAISE EXCEPTION 'Exact closed session and temporary interaction required' USING ERRCODE='23514';END IF;
 source_hash:=encode(sha256(convert_to(src.payload::text,'UTF8')),'hex');
 SELECT * INTO prior FROM convay_private.studio_temporary_promotion_receipts WHERE tenant_id=t AND actor_id=a AND request_id=req;
 SELECT * INTO prom FROM convay_private.studio_temporary_promotions WHERE tenant_id=t AND source_id=sid;
 IF prior.request_id IS NOT NULL AND (prior.source_id IS DISTINCT FROM sid OR (p_operation<>'result' AND prior.input_sha256 IS DISTINCT FROM input_hash)) THEN RAISE EXCEPTION 'Promotion request identity conflict' USING ERRCODE='40001';END IF;
 IF prom.source_id IS NOT NULL THEN
  IF prom.actor_id IS DISTINCT FROM a THEN RAISE EXCEPTION 'Private promoted lineage not available to this actor' USING ERRCODE='42501';END IF;
  IF prom.source_meeting_id IS DISTINCT FROM mid OR prom.source_revision IS DISTINCT FROM src.revision OR prom.source_sha256 IS DISTINCT FROM source_hash
  OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=prom.promoted_root_id AND v.version_no=1 AND v.created_by=a)
  THEN RAISE EXCEPTION 'Original promotion provenance changed' USING ERRCODE='40001';END IF;
 END IF;
 IF prior.request_id IS NOT NULL THEN RETURN prior.result;END IF;
 IF p_operation='result' THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation','temp_agenda_promote','root_id',sid,'version_no',1,'tenant_id',t,'actor_id',a,'retryable',true);END IF;
 IF src.revision IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Temporary source revision changed' USING ERRCODE='40001';END IF;
 IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_temporary_promotion_enabled)
 THEN RAISE EXCEPTION 'Temporary promotion unavailable' USING ERRCODE='42501';END IF;
 IF prom.source_id IS NULL THEN
  SELECT p.display_name INTO name FROM public.user_profiles p WHERE p.user_id=a AND p.account_status='active';
  SELECT e.payload->>'body_name' INTO body_name FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=t AND e.record_id=body_id AND e.payload->>'status'='Active';
  IF name IS NULL OR NULLIF(body_name,'') IS NULL THEN RAISE EXCEPTION 'Actor/body profile unavailable' USING ERRCODE='42501';END IF;
  -- An independently approved permanent agenda cannot inherit approvers, votes,
  -- template confirmation or meeting binding. Maker must explicitly select To.
  SELECT COALESCE(jsonb_object_agg(key,value),'{}') INTO patch FROM jsonb_each(src.payload)
  WHERE key IN ('agenda_title','meeting_type','agenda_category','submitting_division','purpose','priority','confidentiality','estimated_duration','preferred_meeting_date','voting_required','proposed_decision','financial_impact','description','background_summary') AND value<>'null'::jsonb;
  -- Legacy live temporary items store the purpose label in the category field.
  -- Preserve their immutable source. The independent Studio draft keeps its
  -- existing Governance default rather than passing an invalid category value.
  IF patch->>'agenda_category'='For Discussion' AND patch->>'purpose'='For Discussion' THEN patch:=patch-'agenda_category';END IF;
  patch:=convay_private.studio_validate_field_patch(patch,1,conf);
  IF patch->>'agenda_title' IS NULL THEN RAISE EXCEPTION 'Source title unavailable' USING ERRCODE='22023';END IF;
  IF patch?'description' THEN patch:=jsonb_set(patch,'{description}',to_jsonb(convay_private.studio_sanitize_rich_text(patch->>'description')));END IF;
  presenter:=NULLIF(src.payload->>'presenter_user_id','');
  IF presenter=a::text THEN presenter:=NULL;END IF;
  IF presenter IS NOT NULL AND (presenter!~* '^[0-9a-f-]{36}$' OR NOT convay_private.studio_recipient_eligible(t,a,presenter::uuid,body_id,conf,'cc')) THEN RAISE EXCEPTION 'Source presenter scope unavailable' USING ERRCODE='42501';END IF;
  rid:=convay_private.studio_next_root_id();
  meta:=convay_private.studio_clear_template(jsonb_build_object('business_version',1,'approved_version',NULL,'template_key','classic_board','template_revision',1,'recipients_to','[]'::jsonb,'recipients_cc','[]'::jsonb,'subject','','message','','round_version',1,'round_decisions','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'snapshots','[]'::jsonb,'staged_attachments','[]'::jsonb));
  root:=jsonb_build_object('id',rid,'agenda_id',rid,'agenda_reference',rid,'parent_agenda_id',NULL,'agenda_level',1,'display_order',1,'approval_status','Draft','meeting_id','','meeting_title','','committee',body_name,'governance_body_id',body_id,'meeting_type','','agenda_category','Governance','submitted_by',name,'submitting_division','','owner_user_id',a::text,'presenter_user_id',COALESCE(presenter,''),'purpose','For Discussion','proposed_decision','','priority','Normal','confidentiality',conf,'estimated_duration','','voting_required','No','financial_impact','','description','','background_summary','','preferred_meeting_date','','submission_date','','created_at',statement_timestamp(),'studio_root_id',rid,'studio_version_no',1,'agenda_studio',meta,
   'is_temporary',false,'source_temporary_agenda_id',sid,'source_meeting_id',mid,'source_temporary_revision',src.revision::text,'source_temporary_sha256',source_hash)||patch;
  rev:=convay_private.studio_write_agenda_row(t,rid,1,rid,'INSERT',root,NULL);
  INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,state,created_by,revision) VALUES(t,rid,1,'Draft',a,rev);
  PERFORM convay_private.studio_read_draft(t,rid,1);
  INSERT INTO convay_private.studio_temporary_promotions(tenant_id,source_id,source_meeting_id,source_revision,source_sha256,promoted_root_id,actor_id) VALUES(t,sid,mid,src.revision,source_hash,rid,a);
 ELSE
  rid:=prom.promoted_root_id;
  -- A new request is not recovery of the original historical receipt.
  -- Only the same current editable v1 can be acknowledged as an existing
  -- Draft. Do not relabel a submitted, archived or superseded agenda as Draft.
  -- Read through the existing maker-only current-draft authority, with the
  -- same root -> version lock order as C02/C12. No new grants or mutation.
  IF NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=rid
   AND v.version_no=1 AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM convay_private.studio_versions newer WHERE newer.tenant_id=t AND newer.root_id=rid AND newer.version_no>1))
  THEN RAISE EXCEPTION 'Existing permanent lineage is not an editable initial draft; open its authorized history' USING ERRCODE='23514';END IF;
  PERFORM convay_private.studio_lock_tree(t,rid,1,NULL);
  SELECT revision INTO STRICT rev FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=rid AND version_no=1;
 END IF;
 result:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status',CASE WHEN prom.source_id IS NULL THEN 'committed' ELSE 'no_op' END,'operation','temp_agenda_promote','request_id',req,'tenant_id',t,'actor_id',a,'root_id',sid,'version_no',1,'revision',src.revision::text,'server_time',statement_timestamp(),
 'data',jsonb_build_object('promoted_agenda_id',rid,'source_temp_agenda_id',sid,'source_meeting_id',mid,'source_revision',src.revision::text,'source_unchanged',true,'source_sha256',source_hash,'promoted_revision',rev::text,'approval_status','Draft'));
 INSERT INTO convay_private.studio_temporary_promotion_receipts(tenant_id,actor_id,request_id,source_id,input_sha256,result) VALUES(t,a,req,sid,input_hash,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_promote_temporary(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- C16: exact tenant-owned live temporary agenda creation and closed review.
-- Candidate only. No membership creation, backfill, classification downgrade
-- or new activation policy. The existing C16 flag controls this path.
CREATE TABLE convay_private.studio_temporary_write_intent(
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL,entity_key text NOT NULL CHECK(entity_key IN ('bms.agenda','bms.meetingInteractions')),
 record_id text NOT NULL,action text NOT NULL CHECK(action IN ('INSERT','SUBMIT')),
 payload_sha256 text NOT NULL CHECK(payload_sha256~'^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id,action)
);
ALTER TABLE convay_private.studio_temporary_write_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_temporary_write_intent FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid() THEN
   DELETE FROM convay_private.studio_meeting_link_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN
    PERFORM convay_private.studio_validate_meeting_pin(NEW);
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key IN ('bms.documents','bms.docversions','bms.doc.access') AND NEW.created_by=auth.uid()
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_view')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_upload')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_approve')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_share')
   AND convay_private.studio_tenant_enabled(NEW.tenant_id) THEN
   DELETE FROM convay_private.studio_publication_intent i WHERE i.transaction_id=txid_current() AND i.backend_pid=pg_backend_pid()
    AND i.actor_id=auth.uid() AND i.tenant_id=NEW.tenant_id AND i.entity_key=NEW.entity_key AND i.record_id=NEW.record_id
    AND i.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  IF NEW.entity_key IN ('bms.agenda','bms.meetingInteractions') AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND convay_private.studio_tenant_enabled(NEW.tenant_id)
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit') THEN
   DELETE FROM convay_private.studio_temporary_write_intent z WHERE z.transaction_id=txid_current()
    AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id
    AND z.entity_key=NEW.entity_key AND z.record_id=NEW.record_id AND z.action='INSERT'
    AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION convay_private.studio_temporary_source_scope(p_tenant uuid,p_meeting text,p_session text,p_live boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();m public.convay_entity_records;s record;n int:=0;active_count int:=0;open_count int:=0;selected_count int:=0;
BEGIN
 IF a IS NULL OR p_tenant IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') THEN
  RAISE EXCEPTION 'Authorized temporary agenda tenant required' USING ERRCODE='42501';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=p_meeting AND tenant_id=p_tenant FOR SHARE NOWAIT;
 IF NOT FOUND OR m.payload->>'meeting_id' IS DISTINCT FROM p_meeting THEN RAISE EXCEPTION 'Exact source meeting required' USING ERRCODE='23514';END IF;
 FOR s IN SELECT record_id,payload,tenant_id FROM public.convay_entity_records WHERE entity_key='bms.liveSessions'
  AND payload->>'meeting_id'=p_meeting ORDER BY record_id FOR SHARE NOWAIT LOOP
  IF s.tenant_id IS DISTINCT FROM p_tenant THEN RAISE EXCEPTION 'Meeting session tenant mismatch' USING ERRCODE='42501';END IF;
  n:=n+1;
  IF s.payload->>'session_status'='active' THEN active_count:=active_count+1;END IF;
  IF s.payload->>'session_status' IS DISTINCT FROM 'ended' THEN open_count:=open_count+1;END IF;
  IF s.record_id=p_session AND s.payload->>'session_status'=(CASE WHEN p_live THEN 'active' ELSE 'ended' END) THEN selected_count:=selected_count+1;END IF;
 END LOOP;
 IF p_live THEN
  IF NOT convay_private.studio_tenant_enabled(p_tenant)
   OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_temporary_promotion_enabled)
   OR EXISTS(SELECT 1 FROM unnest(ARRAY['agd_submit','mtg_view','mtg_update','mtg_join']) code WHERE NOT convay_private.studio_user_has_grant(p_tenant,a,code))
   OR NOT COALESCE(a::text IN (COALESCE(NULLIF(m.payload->>'chairperson_user_id',''),m.payload->>'chairperson'),COALESCE(NULLIF(m.payload->>'secretary_user_id',''),m.payload->>'secretary')),false)
  THEN RAISE EXCEPTION 'Assigned active meeting leader required' USING ERRCODE='42501';END IF;
  IF m.payload->>'approval_status' IS DISTINCT FROM 'In Progress' OR active_count<>1 OR open_count<>1 OR selected_count<>1 THEN
   RAISE EXCEPTION 'One exact active meeting session required' USING ERRCODE='23514';END IF;
 ELSE
  IF COALESCE(m.payload->>'approval_status','') NOT IN ('Awaiting Minutes','Completed','Closed','Minutes Under Review','Minutes Approved','Minutes Published','Archived')
   OR n=0 OR open_count<>0 OR selected_count<>1 THEN RAISE EXCEPTION 'Source meeting and every session must be closed before temporary review' USING ERRCODE='23514';END IF;
 END IF;
 RETURN m.payload;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_temporary_source_scope(uuid,text,text,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_guard_temporary_lifecycle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();old_temp boolean:=false;new_temp boolean:=false;old_status text;new_status text;old_history jsonb;new_history jsonb;event jsonb;action text;name text;source uuid;mid text;sid text;
BEGIN
 -- Leave existing unscoped legacy records untouched. A temporary tenant row
 -- cannot be converted into another record type or a permanent hierarchy.
 IF TG_OP<>'INSERT' THEN old_temp:=OLD.entity_key='bms.agenda' AND OLD.tenant_id IS NOT NULL AND OLD.payload->'is_temporary'='true'::jsonb;END IF;
 IF TG_OP<>'DELETE' THEN new_temp:=NEW.entity_key='bms.agenda' AND NEW.tenant_id IS NOT NULL AND NEW.payload->'is_temporary'='true'::jsonb;END IF;
 IF TG_OP='DELETE' THEN
  IF old_temp THEN RAISE EXCEPTION 'Preserve temporary source history' USING ERRCODE='42501';END IF;RETURN OLD;
 END IF;
 IF NEW.entity_key IN ('bms.meetingAgendaLinks','bms.agenda') AND NEW.tenant_id IS NOT NULL
  AND EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=NEW.tenant_id AND e.payload->'is_temporary'='true'::jsonb
   AND e.record_id=CASE WHEN NEW.entity_key='bms.agenda' THEN NEW.payload->>'parent_agenda_id' ELSE NEW.payload->>'agenda_id' END)
 THEN RAISE EXCEPTION 'Promote temporary agenda before permanent hierarchy or scheduling' USING ERRCODE='23514';END IF;
 IF TG_OP='INSERT' OR (NOT COALESCE(old_temp,false) AND NOT COALESCE(new_temp,false)) THEN RETURN NEW;END IF;
 IF old_temp IS DISTINCT FROM new_temp OR (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
  OR (NEW.payload - ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by','archived_at','archived_by','agenda_title','description','purpose','proposed_decision','financial_impact','priority','estimated_duration','voting_required','preferred_meeting_date'])
   IS DISTINCT FROM (OLD.payload - ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by','archived_at','archived_by','agenda_title','description','purpose','proposed_decision','financial_impact','priority','estimated_duration','voting_required','preferred_meeting_date'])
 THEN RAISE EXCEPTION 'Temporary source identity is immutable' USING ERRCODE='42501';END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_temporary_promotions p WHERE p.tenant_id=OLD.tenant_id AND p.source_id=OLD.record_id) THEN
  RAISE EXCEPTION 'Promoted temporary source is immutable' USING ERRCODE='42501';END IF;
 source:=OLD.tenant_id;mid:=OLD.payload->>'meeting_id';sid:=OLD.payload->>'source_session_id';
 old_status:=OLD.payload->>'approval_status';new_status:=NEW.payload->>'approval_status';
 old_history:=COALESCE(OLD.payload->'approval_history','[]'::jsonb);new_history:=COALESCE(NEW.payload->'approval_history','[]'::jsonb);
 IF old_status='Draft' AND new_status='Pending Approval' AND old_history='[]'::jsonb THEN
  DELETE FROM convay_private.studio_temporary_write_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()
   AND z.actor_id=a AND z.tenant_id=source AND z.entity_key='bms.agenda' AND z.record_id=OLD.record_id AND z.action='SUBMIT'
   AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
  IF NOT FOUND OR OLD.created_by IS DISTINCT FROM a THEN RAISE EXCEPTION 'Initial temporary submission requires exact transaction' USING ERRCODE='42501';END IF;
  PERFORM convay_private.studio_temporary_source_scope(source,mid,sid,true);
 ELSE
  PERFORM convay_private.studio_temporary_source_scope(source,mid,sid,false);
 END IF;
 IF old_status IS DISTINCT FROM new_status THEN
  IF NOT convay_private.studio_user_has_grant(source,a,CASE new_status WHEN 'Pending Approval' THEN 'agd_submit' WHEN 'Revision Requested' THEN 'agd_review' ELSE 'agd_approve' END) THEN
   RAISE EXCEPTION 'Current tenant lifecycle permission required' USING ERRCODE='42501';END IF;
  action:=CASE new_status WHEN 'Pending Approval' THEN 'submit' WHEN 'Approved' THEN 'approve' WHEN 'Rejected' THEN 'reject'
   WHEN 'Revision Requested' THEN 'request_revision' WHEN 'Reopened' THEN 'reopen' WHEN 'Archived' THEN 'archive' WHEN 'Draft' THEN 'restore' ELSE NULL END;
  IF action IS NULL OR jsonb_typeof(old_history) IS DISTINCT FROM 'array' OR jsonb_typeof(new_history) IS DISTINCT FROM 'array'
   OR jsonb_array_length(new_history)<>jsonb_array_length(old_history)+1 OR new_history-(jsonb_array_length(new_history)-1)<>old_history
  THEN RAISE EXCEPTION 'Append exactly one temporary agenda lifecycle event' USING ERRCODE='23514';END IF;
  event:=new_history->-1;
  IF event->>'action' IS DISTINCT FROM action OR event->>'status' IS DISTINCT FROM new_status OR event->>'prev_status' IS DISTINCT FROM old_status THEN
   RAISE EXCEPTION 'Temporary decision evidence does not match transition' USING ERRCODE='23514';END IF;
  SELECT display_name INTO name FROM public.user_profiles WHERE user_id=a AND account_status='active';
  IF name IS NULL THEN RAISE EXCEPTION 'Active review actor required' USING ERRCODE='42501';END IF;
  NEW.payload:=jsonb_set(NEW.payload,'{approval_history}',old_history||jsonb_build_array(event||jsonb_build_object('by',name,'actor_id',a,'at',statement_timestamp())));
 ELSIF new_history IS DISTINCT FROM old_history THEN RAISE EXCEPTION 'Temporary history is append-only' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_temporary_lifecycle() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_a0_studio_temporary_lifecycle BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_guard_temporary_lifecycle();

-- This narrow definer boundary derives tenant, body, actor and source from the
-- existing meeting. It accepts no arbitrary row/tenant/approval payload.
CREATE FUNCTION public.convay_create_temporary_agenda(p_meeting_id text,p_session_id text,p_agenda_id text,p_interaction_id text,p_title text,p_description text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();t uuid;m jsonb;body text;name text;actor_role text;agenda jsonb;event jsonb;submitted jsonb;existing public.convay_entity_records;interaction public.convay_entity_records;at_time timestamptz:=now();
BEGIN
 IF a IS NULL OR p_meeting_id IS NULL OR p_session_id IS NULL OR p_agenda_id IS NULL OR p_interaction_id IS NULL
  OR p_meeting_id !~ '^[A-Za-z0-9_-]{1,180}$' OR p_session_id !~ '^[A-Za-z0-9_-]{1,180}$'
  OR p_agenda_id !~ '^TAGD-[A-Za-z0-9_-]{1,175}$' OR p_interaction_id !~ '^IA-[A-Za-z0-9_-]{1,177}$'
  OR p_title IS NULL OR p_title<>btrim(p_title) OR length(p_title) NOT BETWEEN 1 AND 250 OR p_description IS NULL OR length(p_description)>100000
 THEN RAISE EXCEPTION 'Exact temporary agenda arguments required' USING ERRCODE='22023';END IF;
 PERFORM convay_private.studio_validate_field_patch(jsonb_build_object('agenda_title',p_title),1,'Confidential');
 SELECT tenant_id INTO t FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=p_meeting_id;
 IF t IS NULL OR NOT convay_private.studio_user_has_grant(t,a,'agd_submit') OR NOT convay_private.studio_user_has_grant(t,a,'agd_view')
  OR NOT convay_private.studio_user_has_grant(t,a,'mtg_view') THEN RAISE EXCEPTION 'Authorized tenant meeting required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':temporary:'||p_agenda_id,0));
 SELECT * INTO existing FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_agenda_id FOR SHARE;
 SELECT * INTO interaction FROM public.convay_entity_records WHERE entity_key='bms.meetingInteractions' AND record_id=p_interaction_id FOR SHARE;
 IF existing.record_id IS NOT NULL OR interaction.record_id IS NOT NULL THEN
  IF existing.tenant_id IS DISTINCT FROM t OR interaction.tenant_id IS DISTINCT FROM t OR existing.created_by IS DISTINCT FROM a OR interaction.created_by IS DISTINCT FROM a
   OR existing.payload->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR existing.payload->>'approval_status' IS DISTINCT FROM 'Pending Approval'
   OR existing.payload->>'meeting_id' IS DISTINCT FROM p_meeting_id OR existing.payload->>'source_session_id' IS DISTINCT FROM p_session_id OR existing.payload->>'source_interaction_id' IS DISTINCT FROM p_interaction_id
   OR existing.payload->>'agenda_title' IS DISTINCT FROM p_title OR existing.payload->>'description' IS DISTINCT FROM p_description
   OR interaction.payload->>'meeting_id' IS DISTINCT FROM p_meeting_id OR interaction.payload->>'agenda_id' IS DISTINCT FROM p_agenda_id
   OR interaction.payload->>'user_id' IS DISTINCT FROM a::text OR interaction.payload->>'interaction_type' IS DISTINCT FROM 'agenda_change'
   OR interaction.payload->'metadata'->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR interaction.payload->'metadata'->>'session_id' IS DISTINCT FROM p_session_id
  THEN RAISE EXCEPTION 'Temporary request identity conflict' USING ERRCODE='40001';END IF;
  RETURN 3;
 END IF;
 m:=convay_private.studio_temporary_source_scope(t,p_meeting_id,p_session_id,true);
 body:=NULLIF(m->>'governance_body_id','');
 IF body IS NULL OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=t AND e.record_id=body AND e.payload->>'status'='Active')
 THEN RAISE EXCEPTION 'Existing active governance body required' USING ERRCODE='42501';END IF;
 SELECT display_name INTO name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF name IS NULL THEN RAISE EXCEPTION 'Active author required' USING ERRCODE='42501';END IF;
 actor_role:=CASE WHEN a::text=COALESCE(NULLIF(m->>'chairperson_user_id',''),m->>'chairperson') THEN 'Chairperson' ELSE 'Secretary' END;
 agenda:=jsonb_build_object('id',p_agenda_id,'agenda_id',p_agenda_id,'agenda_reference',p_agenda_id,'agenda_title',p_title,'meeting_id',p_meeting_id,'meeting_title',COALESCE(m->>'meeting_title',''),
  'committee',COALESCE(m->>'committee',''),'meeting_type',COALESCE(m->>'meeting_type',''),'governance_body_id',body,'agenda_category','For Discussion','submitted_by',name,'submitting_division','',
  'owner_user_id',a::text,'purpose','For Discussion','proposed_decision','','priority','Normal','confidentiality','Confidential','estimated_duration','15 min','voting_required','No','financial_impact','None',
  'submission_date',current_date,'approval_status','Draft','meeting_readiness','In Review','description',p_description,'is_temporary',true,'agenda_level',1,'created_at',at_time,'approval_history','[]'::jsonb,
  'source_meeting_id',p_meeting_id,'source_session_id',p_session_id,'source_interaction_id',p_interaction_id);
 event:=jsonb_build_object('id',p_interaction_id,'meeting_id',p_meeting_id,'agenda_id',p_agenda_id,'user_id',a::text,'interaction_type','agenda_change','content','Temporary agenda created: '||p_title,
  'metadata',jsonb_build_object('agenda_id',p_agenda_id,'is_temporary',true,'session_id',p_session_id),'created_at',at_time);
 submitted:=agenda||jsonb_build_object('approval_status','Pending Approval','updated_at',at_time,'updated_by',name,'approval_history',jsonb_build_array(jsonb_build_object('status','Pending Approval','prev_status','Draft','action','submit','by',name,'actor_role',actor_role,'at',at_time,'note','Temporary agenda — post-meeting review','reason','')));
 INSERT INTO convay_private.studio_temporary_write_intent VALUES
  (txid_current(),pg_backend_pid(),a,t,'bms.agenda',p_agenda_id,'INSERT',encode(sha256(convert_to(agenda::text,'UTF8')),'hex')),
  (txid_current(),pg_backend_pid(),a,t,'bms.agenda',p_agenda_id,'SUBMIT',encode(sha256(convert_to(submitted::text,'UTF8')),'hex')),
  (txid_current(),pg_backend_pid(),a,t,'bms.meetingInteractions',p_interaction_id,'INSERT',encode(sha256(convert_to(event::text,'UTF8')),'hex'));
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES('bms.agenda',p_agenda_id,t,a,agenda);
 UPDATE public.convay_entity_records SET payload=submitted WHERE entity_key='bms.agenda' AND record_id=p_agenda_id AND tenant_id=t;
 IF NOT FOUND THEN RAISE EXCEPTION 'Temporary submission did not persist' USING ERRCODE='40001';END IF;
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES('bms.meetingInteractions',p_interaction_id,t,a,event);
 IF EXISTS(SELECT 1 FROM convay_private.studio_temporary_write_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid())
  OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.record_id=p_agenda_id AND e.tenant_id=t AND e.created_by=a AND e.payload->>'approval_status'='Pending Approval' AND e.payload->>'source_interaction_id'=p_interaction_id AND e.payload->>'source_session_id'=p_session_id)
  OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingInteractions' AND e.record_id=p_interaction_id AND e.tenant_id=t AND e.created_by=a AND e.payload->>'meeting_id'=p_meeting_id AND e.payload->>'agenda_id'=p_agenda_id AND e.payload->'metadata'->>'session_id'=p_session_id AND e.payload->'metadata'->'is_temporary'='true'::jsonb)
 THEN RAISE EXCEPTION 'Exact temporary pair was not committed' USING ERRCODE='40001';END IF;
 RETURN 3;
END $$;
REVOKE ALL ON FUNCTION public.convay_create_temporary_agenda(text,text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_create_temporary_agenda(text,text,text,text,text,text) TO authenticated;

-- Final release capability projection. This creates no activation records,
-- does not flip runtime flags, and grants no write authority. Operations are
-- advertised only when the existing authorized tenant/configuration and
-- certified artifact prerequisites have all been independently enabled.
CREATE FUNCTION convay_private.studio_release_capabilities(p_tenant uuid,p_actor uuid,p_cap jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE c convay_private.studio_runtime_contract; ready boolean:=false; binding boolean:=false; scheduling boolean:=false;
 promotion boolean:=false; notifications boolean:=false; ops jsonb;
BEGIN
 IF p_actor IS NULL OR p_actor IS DISTINCT FROM auth.uid() OR NOT convay_private.studio_user_has_grant(p_tenant,p_actor,'agd_view')
 THEN RAISE EXCEPTION 'Exact authorized capability actor required' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT c FROM convay_private.studio_runtime_contract WHERE singleton;
 ops:=COALESCE(p_cap->'operations','[]'::jsonb)-'notifications_resolve';
 IF convay_private.studio_tenant_enabled(p_tenant) AND c.phase2_workflow_enabled AND c.phase2_submission_enabled
  AND c.phase2_publication_enabled AND convay_private.studio_c05_browser_enabled(p_tenant)
  AND (SELECT count(*) FROM convay_private.studio_render_certifications r WHERE r.tenant_id=p_tenant AND r.enabled
   AND r.organization<>'{}'::jsonb
   AND COALESCE(r.assets->>'bundle_sha256','')~'^[0-9a-f]{64}$'
   AND COALESCE(r.assets->>'css_sha256','')~'^[0-9a-f]{64}$'
   AND COALESCE(r.assets->>'font_css_sha256','')~'^[0-9a-f]{64}$'
   AND NULLIF(btrim(r.assets->>'chromium_version'),'') IS NOT NULL)=2
 THEN
  ready:=true;
  ops:=ops||'["send_submit"]'::jsonb;
  notifications:=c.phase2_notification_delivery_enabled;
  IF notifications THEN ops:=ops||'["notifications_resolve"]'::jsonb;END IF;
  binding:=c.phase3_meeting_binding_enabled AND convay_private.studio_user_has_grant(p_tenant,p_actor,'mtg_update');
  IF binding THEN
   ops:=ops||'["meeting_bind_approved","meeting_bind_approved_set"]'::jsonb;
   scheduling:=c.phase3_meeting_schedule_enabled
    AND to_regprocedure('convay_private.premeeting_actor(uuid,text)') IS NOT NULL
    AND to_regprocedure('convay_private.premeeting_manager(public.convay_entity_records)') IS NOT NULL
    AND to_regprocedure('convay_private.premeeting_roster(public.convay_entity_records)') IS NOT NULL
    AND to_regprocedure('convay_private.meeting_window(text,text,text,text)') IS NOT NULL;
  END IF;
  promotion:=c.phase3_temporary_promotion_enabled
    AND convay_private.studio_user_has_grant(p_tenant,p_actor,'agd_submit')
    AND convay_private.studio_user_has_grant(p_tenant,p_actor,'agd_approve')
    AND convay_private.studio_user_has_grant(p_tenant,p_actor,'mtg_view');
  IF promotion THEN ops:=ops||'["temp_agenda_promote"]'::jsonb;END IF;
 END IF;
 RETURN p_cap||jsonb_build_object('operations',ops,'phase2_workflow_enabled',ready,'phase3_lifecycle_enabled',ready,
  'phase3_meeting_schedule_enabled',scheduling,'atomic_self_approval',ready);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_release_capabilities(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

NOTIFY pgrst, 'reload schema';
$convay_package_check$,'UTF8')),'hex') <> '9754b6ad226ba082e061955faef631c20cf18b30f3b8092a6a59c46e620c57d6' THEN RAISE EXCEPTION 'Release package checksum mismatch'; END IF; END $check$;
DO $gate$ BEGIN IF NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND NOT phase1_enabled) OR EXISTS(SELECT 1 FROM convay_private.studio_tenant_activation) OR EXISTS(SELECT 1 FROM convay_private.tenants) OR EXISTS(SELECT 1 FROM public.convay_entity_records WHERE tenant_id IS NOT NULL OR payload ? 'studio_root_id' OR payload ? 'studio_version_no') OR to_regclass('convay_private.studio_snapshots') IS NOT NULL THEN RAISE EXCEPTION 'Production baseline changed'; END IF; END $gate$;
-- Frozen V2.0 A05-A08 / C07-C09: isolated candidate, no public entry or activation.
-- Mutable registry remains authoritative for drafts; these relations hold frozen review history.
CREATE TABLE convay_private.studio_snapshots (
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 frozen_at timestamptz NOT NULL DEFAULT statement_timestamp(), frozen_by uuid NOT NULL REFERENCES auth.users(id),
 content jsonb NOT NULL, template_key text NOT NULL CHECK(template_key IN ('classic_board','modern_corporate','formal_governance','compact_agenda')),
 template_revision integer NOT NULL CHECK(template_revision>0),
 presentation jsonb NOT NULL CHECK(jsonb_typeof(presentation)='object'),
 artifact_path text NOT NULL CHECK(length(btrim(artifact_path))>0 AND artifact_path NOT LIKE '%://%'),
 artifact_sha256 text NOT NULL CHECK(artifact_sha256 ~ '^[0-9a-f]{64}$'),
 content_sha256 text NOT NULL CHECK(content_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(tenant_id,root_id,version_no),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions ON DELETE RESTRICT,
 CHECK ((jsonb_typeof(content)='object' AND content->'root'->>'id'=root_id AND content->>'version_no'=version_no::text
 AND content->>'tenant_id'=tenant_id::text AND jsonb_typeof(content->'items')='array'
 AND jsonb_typeof(content->'links')='array' AND jsonb_typeof(content->'staged_attachments')='array') IS TRUE)
);
CREATE TABLE convay_private.studio_recipients (
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 user_id uuid NOT NULL REFERENCES auth.users(id), kind text NOT NULL CHECK(kind IN ('to','cc')),
 metadata jsonb NOT NULL CHECK(jsonb_typeof(metadata)='object'),
 PRIMARY KEY(tenant_id,root_id,version_no,user_id),
 UNIQUE(tenant_id,root_id,version_no,user_id,kind),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_snapshots ON DELETE RESTRICT
);
CREATE INDEX studio_recipient_actor_idx ON convay_private.studio_recipients(user_id,tenant_id,root_id,version_no);
CREATE TABLE convay_private.studio_decisions (
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL, user_id uuid NOT NULL,
 recipient_kind text GENERATED ALWAYS AS ('to'::text) STORED,
 decision text NOT NULL CHECK(decision IN ('approved','rejected','revision_requested','closed_unvoted')),
 reason text, note text CHECK(note IS NULL OR length(note)<=4000),
 decided_at timestamptz NOT NULL DEFAULT statement_timestamp(), capacity text NOT NULL CHECK(length(btrim(capacity))>0),
 PRIMARY KEY(tenant_id,root_id,version_no,user_id),
 FOREIGN KEY(tenant_id,root_id,version_no,user_id,recipient_kind)
 REFERENCES convay_private.studio_recipients(tenant_id,root_id,version_no,user_id,kind) ON DELETE RESTRICT,
 CHECK (reason IS NULL OR length(reason)<=4000),
 CHECK (decision NOT IN ('rejected','revision_requested') OR NULLIF(convay_private.studio_js_trim(reason),'') IS NOT NULL)
);
CREATE TABLE convay_private.studio_comments (
 comment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 item_id text NOT NULL CHECK(length(item_id) BETWEEN 1 AND 180), parent_comment_id uuid,
 author_id uuid NOT NULL REFERENCES auth.users(id), author_capacity text NOT NULL CHECK(length(btrim(author_capacity))>0),
 body text NOT NULL CHECK(length(body)<=4000 AND NULLIF(convay_private.studio_js_trim(body),'') IS NOT NULL),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 UNIQUE(tenant_id,root_id,version_no,item_id,comment_id),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_snapshots ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,root_id,version_no,item_id,parent_comment_id)
 REFERENCES convay_private.studio_comments(tenant_id,root_id,version_no,item_id,comment_id) ON DELETE RESTRICT,
 CHECK(parent_comment_id IS DISTINCT FROM comment_id)
);
CREATE INDEX studio_comment_thread_idx ON convay_private.studio_comments(tenant_id,root_id,version_no,item_id,created_at,comment_id);
CREATE TABLE convay_private.studio_publications (
 tenant_id uuid NOT NULL, upload_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 document_id text NOT NULL UNIQUE, document_version_id text NOT NULL UNIQUE,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','processing','registered','retry')),
 attempt integer NOT NULL DEFAULT 0 CHECK(attempt>=0), next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(), registered_at timestamptz, safe_error text,
 PRIMARY KEY(tenant_id,upload_id),
 FOREIGN KEY(tenant_id,upload_id) REFERENCES convay_private.studio_uploads ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_snapshots ON DELETE RESTRICT,
 CHECK((state='registered')=(registered_at IS NOT NULL))
);
CREATE INDEX studio_publication_queue_idx ON convay_private.studio_publications(state,next_attempt_at);
CREATE TABLE convay_private.studio_notification_outbox (
 event_id uuid NOT NULL REFERENCES convay_private.studio_events ON DELETE RESTRICT,
 recipient_id uuid NOT NULL REFERENCES auth.users(id), channel text NOT NULL DEFAULT 'in_app' CHECK(channel='in_app'),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sent','retry')), attempt integer NOT NULL DEFAULT 0 CHECK(attempt>=0),
 next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(), inbox_id uuid,
 PRIMARY KEY(event_id,recipient_id,channel), CHECK((state='sent')=(inbox_id IS NOT NULL))
);
CREATE INDEX studio_notification_queue_idx ON convay_private.studio_notification_outbox(state,next_attempt_at);
DO $$
DECLARE n text;
BEGIN
 FOREACH n IN ARRAY ARRAY['studio_snapshots','studio_recipients','studio_decisions','studio_comments','studio_publications','studio_notification_outbox'] LOOP
  EXECUTE format('ALTER TABLE convay_private.%I ENABLE ROW LEVEL SECURITY',n);
  EXECUTE format('REVOKE ALL ON convay_private.%I FROM PUBLIC,anon,authenticated,service_role',n);
 END LOOP;
END $$;
CREATE FUNCTION convay_private.studio_round_insert_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s text; archived timestamptz; snap jsonb;
BEGIN
 SELECT state,archived_at INTO s,archived FROM convay_private.studio_versions
 WHERE tenant_id=NEW.tenant_id AND root_id=NEW.root_id AND version_no=NEW.version_no FOR UPDATE;
 IF NOT FOUND OR archived IS NOT NULL THEN RAISE EXCEPTION 'Exact active version required' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME IN ('studio_snapshots','studio_recipients') THEN
  IF s<>'Draft' THEN RAISE EXCEPTION 'Frozen review data cannot change' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME IN ('studio_decisions','studio_comments') THEN
  IF s NOT IN ('Pending Approval','Partially Approved') THEN RAISE EXCEPTION 'Active review round required' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='studio_comments' THEN
   SELECT content INTO snap FROM convay_private.studio_snapshots
   WHERE tenant_id=NEW.tenant_id AND root_id=NEW.root_id AND version_no=NEW.version_no;
   IF NOT FOUND OR (NEW.item_id<>snap->'root'->>'id' AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(snap->'items') i WHERE i->>'id'=NEW.item_id)) THEN
    RAISE EXCEPTION 'Exact frozen comment anchor required' USING ERRCODE='23514';
   END IF;
  END IF;
 ELSIF TG_TABLE_NAME='studio_publications' THEN
  IF s<>'Approved' OR NEW.state<>'queued' OR NEW.attempt<>0 OR NOT EXISTS(
   SELECT 1 FROM convay_private.studio_snapshots sn
   JOIN convay_private.studio_uploads u ON u.tenant_id=sn.tenant_id AND u.root_id=sn.root_id
   CROSS JOIN LATERAL jsonb_array_elements(sn.content->'staged_attachments') pin
   WHERE sn.tenant_id=NEW.tenant_id AND sn.root_id=NEW.root_id AND sn.version_no=NEW.version_no
   AND u.upload_id=NEW.upload_id AND u.state='verified' AND pin->>'upload_id'=u.upload_id::text
   AND pin->>'sha256'=u.sha256
  ) THEN RAISE EXCEPTION 'Approved verified staged snapshot pin required' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_round_insert_guard() FROM PUBLIC,anon,authenticated,service_role;
DO $$
DECLARE n text;
BEGIN
 FOREACH n IN ARRAY ARRAY['studio_snapshots','studio_recipients','studio_decisions','studio_comments','studio_publications'] LOOP
  EXECUTE format('CREATE TRIGGER studio_round_insert_guard BEFORE INSERT ON convay_private.%I FOR EACH ROW EXECUTE FUNCTION convay_private.studio_round_insert_guard()',n);
 END LOOP;
 FOREACH n IN ARRAY ARRAY['studio_snapshots','studio_recipients','studio_decisions','studio_comments'] LOOP
  EXECUTE format('CREATE TRIGGER studio_round_immutable BEFORE UPDATE OR DELETE ON convay_private.%I FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event()',n);
 END LOOP;
END $$;

-- C08 internal transaction planner: takes a version lock and returns the exact
-- next state and pending slots. Caller must consume in the same transaction
-- with registry status/readiness, immutable receipts and publication/outbox.
-- Not an executable public vote or a claim of submission/approval completion.
CREATE FUNCTION convay_private.studio_plan_round_decision(p_tenant uuid,p_root text,p_version int,p_decision text,p_reason text DEFAULT NULL,p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 to_count int; approved_count int; already_count int; next_state text; closed jsonb; body_id text; conf text; reason text;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN
  RAISE EXCEPTION 'Current checker authority required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review version unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a AND kind='to') THEN
  RAISE EXCEPTION 'Exact frozen To assignment required' USING ERRCODE='42501';
 END IF;
 body_id:=NULLIF(s.content->'root'->>'governance_body_id',''); conf:=s.content->'root'->>'confidentiality';
 IF body_id IS NULL OR NOT convay_private.studio_recipient_eligible(p_tenant,v.created_by,a,body_id,conf,'to')
 OR (a=v.created_by AND NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_submit')) THEN
  RAISE EXCEPTION 'Current scoped eligibility required' USING ERRCODE='42501';
 END IF;
 IF v.archived_at IS NOT NULL OR v.state NOT IN ('Pending Approval','Partially Approved') THEN RAISE EXCEPTION 'Review round closed' USING ERRCODE='23514'; END IF;
 IF p_decision IS NULL OR p_decision NOT IN ('approved','rejected','revision_requested') OR length(COALESCE(p_note,''))>4000 THEN
  RAISE EXCEPTION 'Invalid decision or note' USING ERRCODE='22023';
 END IF;
 reason:=NULLIF(convay_private.studio_js_trim(p_reason),'');
 IF length(COALESCE(reason,''))>4000 OR (p_decision<>'approved' AND reason IS NULL) THEN RAISE EXCEPTION 'Decision reason required' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a) THEN
  RAISE EXCEPTION 'Checker already decided' USING ERRCODE='23505';
 END IF;
 SELECT count(*) INTO to_count FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND kind='to';
 SELECT count(*),count(*) FILTER(WHERE decision='approved') INTO already_count,approved_count
 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF to_count<1 OR already_count<>approved_count OR approved_count>=to_count OR (v.state='Pending Approval')<>(approved_count=0) THEN
  RAISE EXCEPTION 'Review progress inconsistent' USING ERRCODE='23514';
 END IF;
 next_state:=CASE WHEN p_decision='rejected' THEN 'Rejected' WHEN p_decision='revision_requested' THEN 'Revision Requested'
 WHEN approved_count+1=to_count THEN 'Approved' ELSE 'Partially Approved' END;
 SELECT COALESCE(jsonb_agg(r.user_id ORDER BY r.user_id),'[]') INTO closed
 FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND r.kind='to'
 AND r.user_id<>a AND p_decision<>'approved' AND NOT EXISTS(
 SELECT 1 FROM convay_private.studio_decisions d WHERE d.tenant_id=r.tenant_id AND d.root_id=r.root_id AND d.version_no=r.version_no AND d.user_id=r.user_id);
 RETURN jsonb_build_object('actor_id',a,'root_id',p_root,'version_no',p_version,'decision',p_decision,'reason',reason,'note',p_note,
 'status_from',v.state,'status_to',next_state,'total_to',to_count,'approved_count',approved_count+CASE WHEN p_decision='approved' THEN 1 ELSE 0 END,
 'closed_unvoted',closed,'final_approval',next_state='Approved');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_plan_round_decision(uuid,text,int,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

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

-- C11/C14: frozen history, comparison, timeline and private inbox delivery.
-- No public grants, scheduler, provider call or route activation.
CREATE FUNCTION convay_private.studio_list_frozen_versions(p_tenant uuid,p_root text,p_before int DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); rows jsonb; next_version int;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') THEN RAISE EXCEPTION 'Authorized history required' USING ERRCODE='42501'; END IF;
 -- A cursor must itself be visible to this actor, and must be an exact version of the lineage.
 IF p_before IS NOT NULL AND convay_private.studio_frozen_capacity(p_tenant,p_root,p_before,a) IS NULL THEN RAISE EXCEPTION 'History cursor unavailable' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.tenant_id=p_tenant AND s.root_id=p_root AND convay_private.studio_frozen_capacity(p_tenant,p_root,s.version_no,a) IS NOT NULL) THEN RAISE EXCEPTION 'History unavailable' USING ERRCODE='42501'; END IF;
 WITH allowed AS (
  SELECT v.version_no,v.base_version,v.state,v.archived_at,v.revision,s.frozen_at,s.content_sha256,s.artifact_sha256,s.template_key,s.template_revision
  FROM convay_private.studio_versions v JOIN convay_private.studio_snapshots s USING(tenant_id,root_id,version_no)
  WHERE v.tenant_id=p_tenant AND v.root_id=p_root AND (p_before IS NULL OR v.version_no<p_before)
  AND convay_private.studio_frozen_capacity(p_tenant,p_root,v.version_no,a) IS NOT NULL
  ORDER BY v.version_no DESC LIMIT 51
 ), page AS (SELECT * FROM allowed ORDER BY version_no DESC LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('version_no',version_no,'base_version_no',CASE WHEN base_version IS NOT NULL AND convay_private.studio_frozen_capacity(p_tenant,p_root,base_version,a) IS NOT NULL THEN base_version END,'status',state,'archived_at',archived_at,'revision',revision::text,'frozen_at',frozen_at,'content_sha256',content_sha256,'artifact_sha256',artifact_sha256,'template_key',template_key,'template_revision',template_revision) ORDER BY version_no DESC) FROM page),'[]'),
 CASE WHEN (SELECT count(*) FROM allowed)>50 THEN (SELECT min(version_no) FROM page) END INTO rows,next_version;
 RETURN jsonb_build_object('root_id',p_root,'versions',rows,'cursor',next_version);
END $$;

-- Use only exact authorized frozen projections. Diff stable item IDs rather than
-- titles/indices, and include both source projections for consumer rendering.
CREATE FUNCTION convay_private.studio_compare_frozen_versions(p_tenant uuid,p_root text,p_a int,p_b int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE x jsonb; y jsonb; changes jsonb;
BEGIN
 IF p_a IS NULL OR p_b IS NULL OR p_a=p_b THEN RAISE EXCEPTION 'Two distinct exact versions required' USING ERRCODE='22023'; END IF;
 x:=convay_private.studio_read_frozen_version(p_tenant,p_root,p_a);
 y:=convay_private.studio_read_frozen_version(p_tenant,p_root,p_b);
 WITH before_rows AS (SELECT e->>'id' id,convay_private.studio_hash_row(e) row FROM jsonb_array_elements(x->'content'->'items') e),
 after_rows AS (SELECT e->>'id' id,convay_private.studio_hash_row(e) row FROM jsonb_array_elements(y->'content'->'items') e),
 diff AS (SELECT COALESCE(b.id,a.id) id,CASE WHEN b.id IS NULL THEN 'added' WHEN a.id IS NULL THEN 'removed' ELSE 'changed' END kind,b.row old_row,a.row new_row
 FROM before_rows b FULL JOIN after_rows a USING(id) WHERE b.row IS DISTINCT FROM a.row)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('item_id',id,'kind',kind,'before',old_row,'after',new_row) ORDER BY id),'[]') INTO changes FROM diff;
 RETURN jsonb_build_object('version_a',p_a,'version_b',p_b,'before',x,'after',y,'item_changes',changes,
 'root_changed',convay_private.studio_hash_row(x->'content'->'root') IS DISTINCT FROM convay_private.studio_hash_row(y->'content'->'root'),
 'recipients_changed',x->'recipients' IS DISTINCT FROM y->'recipients','library_pins_changed',x->'content'->'links' IS DISTINCT FROM y->'content'->'links',
 'staged_pins_changed',x->'content'->'staged_attachments' IS DISTINCT FROM y->'content'->'staged_attachments',
 'template_changed',(x->'template_key',x->'template_revision') IS DISTINCT FROM (y->'template_key',y->'template_revision'),
 'cover_changed',(x->'content'->'root'->'agenda_studio'->'subject',x->'content'->'root'->'agenda_studio'->'message') IS DISTINCT FROM (y->'content'->'root'->'agenda_studio'->'subject',y->'content'->'root'->'agenda_studio'->'message'));
END $$;

CREATE FUNCTION convay_private.studio_read_version_timeline(p_tenant uuid,p_root text,p_version int,p_after uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); at_time timestamptz; rows jsonb; next_id uuid;
BEGIN
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Exact authorized timeline required' USING ERRCODE='42501'; END IF;
 IF p_after IS NOT NULL THEN
  SELECT occurred_at INTO at_time FROM convay_private.studio_events WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND event_id=p_after;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid timeline cursor' USING ERRCODE='22023'; END IF;
 END IF;
 WITH ordered AS (SELECT e.* FROM convay_private.studio_events e WHERE e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version
 AND (p_after IS NULL OR (e.occurred_at,e.event_id)>(at_time,p_after)) ORDER BY e.occurred_at,e.event_id LIMIT 51),
 page AS (SELECT * FROM ordered ORDER BY occurred_at,event_id LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('event_id',event_id,'actor_id',actor_id,'action',action,'occurred_at',occurred_at,'data',data) ORDER BY occurred_at,event_id) FROM page),'[]'),
 CASE WHEN (SELECT count(*) FROM ordered)>50 THEN (SELECT event_id FROM page ORDER BY occurred_at DESC,event_id DESC LIMIT 1) END INTO rows,next_id;
 RETURN jsonb_build_object('version_no',p_version,'events',rows,'cursor',next_id);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_list_frozen_versions(uuid,text,int),convay_private.studio_compare_frozen_versions(uuid,text,int,int),convay_private.studio_read_version_timeline(uuid,text,int,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- C14 use existing inbox, deterministic identity and one transaction. Denied or
-- revoked recipients are terminally suppressed, never sent. Frontend exact
-- deep-link consumption is a release condition; this worker stays private.
ALTER TABLE convay_private.studio_notification_outbox ADD COLUMN suppressed_at timestamptz;
ALTER TABLE convay_private.studio_notification_outbox ADD CONSTRAINT studio_outbox_suppression CHECK(suppressed_at IS NULL OR (state='retry' AND inbox_id IS NULL));
CREATE FUNCTION convay_private.studio_deliver_round_notification(p_event uuid,p_recipient uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE q convay_private.studio_notification_outbox; e convay_private.studio_events; deterministic uuid; dest jsonb; event_title text; event_message text; anchor text;
BEGIN
 SELECT * INTO q FROM convay_private.studio_notification_outbox WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Notification queue entry unavailable' USING ERRCODE='22023'; END IF;
 IF q.state='sent' THEN RETURN jsonb_build_object('state','sent','inbox_id',q.inbox_id); END IF;
 IF q.suppressed_at IS NOT NULL THEN RETURN jsonb_build_object('state','suppressed','inbox_id',NULL); END IF;
 IF q.next_attempt_at>statement_timestamp() THEN RETURN jsonb_build_object('state','retry','inbox_id',NULL); END IF;
 SELECT * INTO STRICT e FROM convay_private.studio_events WHERE event_id=p_event;
 IF e.action NOT IN ('comment_post','send_submit','review_decision') OR (e.actor_id=p_recipient AND e.action<>'send_submit') THEN RAISE EXCEPTION 'Unsupported notification event' USING ERRCODE='23514'; END IF;
 -- Lock the membership that authorizes the recipient until this transaction
 -- commits. No client-provided recipient or destination is trusted.
 PERFORM 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=e.tenant_id AND m.user_id=p_recipient FOR SHARE;
 IF convay_private.studio_frozen_capacity(e.tenant_id,e.root_id,e.version_no,p_recipient) IS NULL THEN
  UPDATE convay_private.studio_notification_outbox SET state='retry',suppressed_at=statement_timestamp() WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app';
  RETURN jsonb_build_object('state','suppressed','inbox_id',NULL);
 END IF;
 IF e.action='comment_post' THEN
  IF NULLIF(e.data->>'item_id','') IS NULL OR NULLIF(e.data->>'comment_id','') IS NULL THEN RAISE EXCEPTION 'Event has no exact comment anchor' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM convay_private.studio_comments c WHERE c.tenant_id=e.tenant_id AND c.root_id=e.root_id AND c.version_no=e.version_no AND c.item_id=e.data->>'item_id' AND c.comment_id::text=e.data->>'comment_id' AND c.author_id=e.actor_id) THEN RAISE EXCEPTION 'Event anchor unavailable' USING ERRCODE='23514'; END IF;
  anchor:=e.data->>'item_id'; event_title:='Agenda comment'; event_message:='A new comment is available in your assigned agenda version.';
 ELSIF e.action='send_submit' THEN
  IF e.data->>'status_to' IS DISTINCT FROM 'Pending Approval' OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v JOIN convay_private.studio_snapshots sn USING(tenant_id,root_id,version_no) WHERE v.tenant_id=e.tenant_id AND v.root_id=e.root_id AND v.version_no=e.version_no AND v.created_by=e.actor_id AND sn.content_sha256=e.data->>'content_sha256')
   OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=e.tenant_id AND r.root_id=e.root_id AND r.version_no=e.version_no AND r.user_id=p_recipient) THEN RAISE EXCEPTION 'Submission event anchor unavailable' USING ERRCODE='23514'; END IF;
  anchor:=e.root_id; event_title:='Agenda submitted'; event_message:='An agenda version has been submitted for your review or information.';
 ELSE
  IF COALESCE(e.data->>'status_to','') NOT IN ('Partially Approved','Approved','Rejected','Revision Requested') OR NOT EXISTS(SELECT 1 FROM convay_private.studio_decisions d WHERE d.tenant_id=e.tenant_id AND d.root_id=e.root_id AND d.version_no=e.version_no AND d.user_id=e.actor_id AND d.decision=e.data->>'decision') THEN RAISE EXCEPTION 'Decision event anchor unavailable' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=e.tenant_id AND v.root_id=e.root_id AND v.version_no=e.version_no AND v.created_by=p_recipient)
   AND NOT (e.data->>'status_to' IN ('Approved','Rejected','Revision Requested') AND EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=e.tenant_id AND r.root_id=e.root_id AND r.version_no=e.version_no AND r.user_id=p_recipient)) THEN RAISE EXCEPTION 'Decision recipient unavailable' USING ERRCODE='23514'; END IF;
  anchor:=e.root_id; event_title:='Agenda decision'; event_message:='A review decision is available in your assigned agenda version.';
 END IF;
 deterministic:=md5('convay-agenda-studio-in-app:'||p_event::text||':'||p_recipient::text)::uuid;
 dest:=jsonb_build_object('main','agenda-documents','sub','agenda-management','agenda_id',e.root_id,'version_no',e.version_no,'item_id',anchor);
 BEGIN
  INSERT INTO public.convay_user_notifications(id,recipient_user_id,type,priority,title,message,module,destination)
  VALUES(deterministic,p_recipient,'status','medium',event_title,event_message,'Board Meeting',dest)
  ON CONFLICT(id) DO NOTHING;
  IF NOT EXISTS(SELECT 1 FROM public.convay_user_notifications n WHERE n.id=deterministic AND n.recipient_user_id=p_recipient AND n.destination=dest) THEN RAISE EXCEPTION 'Inbox identity conflict' USING ERRCODE='23514'; END IF;
  UPDATE convay_private.studio_notification_outbox SET state='sent',inbox_id=deterministic,attempt=attempt+1 WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app';
  RETURN jsonb_build_object('state','sent','inbox_id',deterministic);
 EXCEPTION WHEN integrity_constraint_violation OR insufficient_privilege OR undefined_table THEN
  UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,next_attempt_at=statement_timestamp()+make_interval(secs=>least(3600,60*power(2,least(attempt,6))::int))
  WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app';
  RETURN jsonb_build_object('state','retry','inbox_id',NULL);
 END;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_deliver_round_notification(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- Preserve the prior private entry point and its authorization behavior.
CREATE FUNCTION convay_private.studio_deliver_comment_notification(p_event uuid,p_recipient uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_events WHERE event_id=p_event AND action='comment_post') THEN RAISE EXCEPTION 'Unsupported notification event' USING ERRCODE='23514'; END IF;
 RETURN convay_private.studio_deliver_round_notification(p_event,p_recipient);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_deliver_comment_notification(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- C14 exact-version notification navigation. Private until the public
-- review boundary and current-session role checks are integrated.
-- A delivered notification is not authorization: recheck current scope
-- and frozen item identity on every navigation, including after revocation.
CREATE FUNCTION convay_private.studio_resolve_notification_target(
 p_tenant uuid,p_root text,p_version int,p_round int,p_item text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 anchor text:=COALESCE(p_item,p_root); historical boolean;
BEGIN
 IF a IS NULL OR p_tenant IS NULL OR p_root IS NULL OR p_version IS NULL OR p_version<1
 OR p_round IS DISTINCT FROM p_version
 OR convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN
  RAISE EXCEPTION 'Notification target unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF anchor<>p_root AND NOT EXISTS(
  SELECT 1 FROM jsonb_array_elements(s.content->'items') i WHERE i->>'id'=anchor
 ) THEN RAISE EXCEPTION 'Notification target unavailable' USING ERRCODE='42501'; END IF;
 -- Only the recipient's actual delivered event may resolve. An omitted item
 -- means the root; it must never silently select an unrelated anchor.
 IF NOT EXISTS(
  SELECT 1 FROM convay_private.studio_notification_outbox q
  JOIN convay_private.studio_events e USING(event_id)
  JOIN public.convay_user_notifications n ON n.id=q.inbox_id AND n.recipient_user_id=q.recipient_id
  WHERE q.recipient_id=a AND q.channel='in_app' AND q.state='sent'
   AND e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version
   AND e.action IN ('comment_post','send_submit','review_decision')
   AND CASE WHEN e.action='comment_post' THEN e.data->>'item_id' ELSE e.root_id END=anchor
   AND n.destination->>'main'='agenda-documents' AND n.destination->>'sub'='agenda-management'
   AND n.destination->>'agenda_id'=p_root AND n.destination->>'version_no'=p_version::text
   AND n.destination->>'item_id'=anchor
 ) THEN RAISE EXCEPTION 'Notification target unavailable' USING ERRCODE='42501'; END IF;
 historical:=v.archived_at IS NOT NULL OR v.state NOT IN ('Pending Approval','Partially Approved')
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions newer
 WHERE newer.tenant_id=p_tenant AND newer.root_id=p_root AND newer.version_no>p_version);
 RETURN jsonb_build_object('allowed',true,'root_id',p_root,'version_no',p_version,
 'round_no',p_round,'item_id',anchor,'stage','review','is_historical_only',historical);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_notification_target(uuid,text,int,int,text) FROM PUBLIC,anon,authenticated,service_role;

-- C11 consumer projection, matching the current typed version_read_exact
-- contract. Stored snapshots are immutable; approval status and the pending
-- matrix are derived solely from the frozen To set and recorded decisions.
-- Do not use mutable registry data, client hashes or synthetic historical rows.
CREATE FUNCTION convay_private.studio_project_frozen_snapshot(p_tenant uuid,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 meta jsonb; rt jsonb; cc jsonb; votes jsonb; root jsonb; items jsonb; pins jsonb;
 total int; approved int; pending int; rejected int; revised int; closed int;
BEGIN
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN
  RAISE EXCEPTION 'Exact authorized frozen version required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 meta:=s.content->'root'->'agenda_studio';
 IF jsonb_typeof(meta) IS DISTINCT FROM 'object'
 OR meta->>'business_version' IS DISTINCT FROM p_version::text
 OR meta->>'template_key' IS DISTINCT FROM s.template_key
 OR meta->>'template_revision' IS DISTINCT FROM s.template_revision::text
 OR s.presentation->>'content_sha256' IS DISTINCT FROM s.content_sha256
 OR s.presentation->>'artifact_sha256' IS DISTINCT FROM s.artifact_sha256
 OR s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(
  s.content->'root',s.content->'items',meta,s.content->'links',s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Invalid frozen content identity' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(r.metadata||jsonb_build_object('user_id',r.user_id,'kind',r.kind)
 ORDER BY r.user_id) FILTER(WHERE r.kind='to'),'[]'),
 COALESCE(jsonb_agg(r.metadata||jsonb_build_object('user_id',r.user_id,'kind',r.kind)
 ORDER BY r.user_id) FILTER(WHERE r.kind='cc'),'[]') INTO rt,cc
 FROM convay_private.studio_recipients r
 WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version;
 IF (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rt) x)
 IS DISTINCT FROM (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_to') x)
 OR (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(cc) x)
 IS DISTINCT FROM (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_cc') x)
 THEN RAISE EXCEPTION 'Invalid frozen recipients' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('user_id',r.user_id,
  'name',r.metadata->>'name','role',r.metadata->>'role','round_version',p_version,
  'decision',COALESCE(d.decision,'pending'),'reason',d.reason,'note',d.note,
  'decided_at',CASE WHEN d.decision='closed_unvoted' THEN NULL ELSE d.decided_at END,
  'capacity',CASE d.capacity WHEN 'admin_maker' THEN 'admin_self_approval' WHEN 'checker' THEN 'approver' ELSE NULL END
 )) ORDER BY r.user_id),'[]'),count(*),count(*) FILTER(WHERE d.decision='approved'),
 count(*) FILTER(WHERE d.decision IS NULL),count(*) FILTER(WHERE d.decision='rejected'),
 count(*) FILTER(WHERE d.decision='revision_requested'),count(*) FILTER(WHERE d.decision='closed_unvoted')
 INTO votes,total,approved,pending,rejected,revised,closed
 FROM convay_private.studio_recipients r LEFT JOIN convay_private.studio_decisions d
 ON (d.tenant_id,d.root_id,d.version_no,d.user_id)=(r.tenant_id,r.root_id,r.version_no,r.user_id)
 WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND r.kind='to';
 IF total=0 OR NOT COALESCE(CASE v.state
  WHEN 'Pending Approval' THEN pending=total
  WHEN 'Partially Approved' THEN approved>0 AND pending>0 AND approved+pending=total
  WHEN 'Approved' THEN approved=total
  WHEN 'Rejected' THEN rejected=1 AND pending=0 AND revised=0 AND approved+rejected+closed=total
  WHEN 'Revision Requested' THEN revised=1 AND pending=0 AND rejected=0 AND approved+revised+closed=total
  ELSE false END,false) THEN RAISE EXCEPTION 'Invalid frozen decision matrix' USING ERRCODE='23514'; END IF;
 root:=s.content->'root'||jsonb_build_object('approval_status',v.state);
 SELECT COALESCE(jsonb_agg(x.value||jsonb_build_object('approval_status',v.state) ORDER BY x.ord),'[]') INTO items
 FROM jsonb_array_elements(s.content->'items') WITH ORDINALITY x(value,ord);
 pins:=(s.content->'links')||(s.content->'staged_attachments');
 RETURN jsonb_build_object('read_only',true,'snapshot',jsonb_build_object(
 'tenant_id',p_tenant,'version_number',p_version,'version_label','v'||p_version::text,
 'round_version',p_version,'template_key',s.template_key,'template_revision',s.template_revision,
 'frozen_at',s.frozen_at,'frozen_by',s.frozen_by,'approval_status',v.state,
 'subject',meta->>'subject','message',meta->>'message','recipients_to',rt,'recipients_cc',cc,
 'decisions',votes,'root',root,'items',items,'attachment_links',pins,
 'content_sha256',s.content_sha256,'artifact_sha256',s.artifact_sha256));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_frozen_snapshot(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;

-- Current React readback calls draft_read even after a round is frozen.
-- Construct a read-only tree from the exact frozen projection, never the mutable
-- registry. Root revision is the current round revision; child revisions retain
-- their frozen source identities and are not write authorization.
CREATE FUNCTION convay_private.studio_project_frozen_tree(p_tenant uuid,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 snap jsonb; root jsonb; meta jsonb; revs jsonb; comments jsonb; timeline jsonb; staged jsonb;
BEGIN
 snap:=convay_private.studio_project_frozen_snapshot(p_tenant,p_root,p_version)->'snapshot';
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 root:=snap->'root'; meta:=root->'agenda_studio'; revs:=s.content->'revisions'; staged:=s.content->'staged_attachments';
 IF jsonb_typeof(revs) IS DISTINCT FROM 'object' OR NOT (revs ? p_root)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(snap->'items') i WHERE NOT (revs ? (i->>'id')))
 OR EXISTS(SELECT 1 FROM jsonb_each_text(revs) r WHERE r.value IS NULL OR r.value !~ '^[0-9]+$')
 THEN RAISE EXCEPTION 'Invalid frozen tree revision identity' USING ERRCODE='23514'; END IF;
 revs:=revs||jsonb_build_object(p_root,v.revision::text);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.comment_id,'round_version',p_version,
 'version_label','v'||p_version::text,'item_id',NULLIF(c.item_id,p_root),
 'item_title',CASE WHEN c.item_id=p_root THEN NULL ELSE (SELECT i->>'agenda_title' FROM jsonb_array_elements(snap->'items') i WHERE i->>'id'=c.item_id) END,
 'author_id',c.author_id,'author_name',CASE WHEN c.author_id=v.created_by THEN root->>'submitted_by' ELSE r.metadata->>'name' END,
 'author_role',COALESCE(r.metadata->>'role',''),
 'author_capacity',CASE c.author_capacity WHEN 'to' THEN 'approver' ELSE c.author_capacity END,
 'body',c.body,'parent_comment_id',c.parent_comment_id,'created_at',c.created_at) ORDER BY c.created_at,c.comment_id),'[]') INTO comments
 FROM convay_private.studio_comments c LEFT JOIN convay_private.studio_recipients r
 ON (r.tenant_id,r.root_id,r.version_no,r.user_id)=(c.tenant_id,c.root_id,c.version_no,c.author_id)
 WHERE c.tenant_id=p_tenant AND c.root_id=p_root AND c.version_no=p_version;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.event_id,'version_number',p_version,
 'actor_id',e.actor_id,'actor_name',CASE WHEN e.actor_id=v.created_by THEN root->>'submitted_by' ELSE r.metadata->>'name' END,
 'actor_role',COALESCE(r.metadata->>'role',''),
 'actor_capacity',CASE WHEN e.actor_id=v.created_by AND e.action='review_decision' THEN 'admin_dual' WHEN e.actor_id=v.created_by THEN 'maker' WHEN r.kind='to' THEN 'approver' WHEN r.kind='cc' THEN 'cc' ELSE 'system' END,
 'action',e.action,'status_from',COALESCE(e.data->>'status_from',CASE WHEN e.action='send_submit' THEN 'Draft' ELSE '' END),
 'status_to',COALESCE(e.data->>'status_to',''),'reason',d.reason,'note',d.note,'server_time',e.occurred_at) ORDER BY e.occurred_at,e.event_id),'[]') INTO timeline
 FROM convay_private.studio_events e LEFT JOIN convay_private.studio_recipients r
 ON (r.tenant_id,r.root_id,r.version_no,r.user_id)=(e.tenant_id,e.root_id,e.version_no,e.actor_id)
 LEFT JOIN convay_private.studio_decisions d ON (d.tenant_id,d.root_id,d.version_no,d.user_id)=(e.tenant_id,e.root_id,e.version_no,e.actor_id) AND e.action='review_decision'
 WHERE e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version;
 meta:=meta||jsonb_build_object('business_version',p_version,'round_version',p_version,
 'approved_version',CASE WHEN v.state='Approved' THEN to_jsonb(p_version) ELSE meta->'approved_version' END,
 'recipients_to',snap->'recipients_to','recipients_cc',snap->'recipients_cc','round_decisions',snap->'decisions',
 'comments',comments,'timeline',timeline,'snapshots',jsonb_build_array(snap),'staged_attachments',staged);
 root:=root||jsonb_build_object('agenda_studio',meta,'archived_at',v.archived_at);
 RETURN jsonb_build_object('root',root,'items',snap->'items','revisions',revs,'links',s.content->'links',
 'staged_attachments',staged,'read_only',true,'tenant_id',p_tenant,'actor_id',a,'version_no',p_version);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_frozen_tree(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;

-- C11/C14 typed browser wire adapter. Tenant is resolved by the trusted
-- gateway, never by the request hint. No public route or grant is enabled.
CREATE FUNCTION convay_private.studio_dispatch_frozen_read(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); req uuid; r text; ver int; args jsonb; d jsonb; v convay_private.studio_versions; cur uuid; before_no int; other_no int;
BEGIN
 IF a IS NULL OR p_tenant IS NULL THEN RAISE EXCEPTION 'Authorized frozen read required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('version_read_exact','notifications_resolve','draft_read','comments_read','version_list','version_compare')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
 OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string'
 OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR (NOT (p_operation IN ('draft_read','version_list') AND p_request->>'version_no' IS NULL) AND
 (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 OR p_request->>'expected_revision' IS NOT NULL
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid frozen read envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND
  (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized frozen read required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid; r:=p_request->>'root_id'; ver:=(p_request->>'version_no')::int; args:=p_request->'args';
 -- Null version means the current lineage only, never an older authorized fallback.
 IF p_operation='draft_read' AND ver IS NULL THEN
  SELECT max(version_no) INTO ver FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r;
 END IF;
 IF p_operation='version_list' AND ver IS NULL THEN
  -- List only authorized frozen versions; never infer a current draft or
  -- expose the existence of other versions through the envelope.
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>'cursor')
   OR (args->>'cursor' IS NOT NULL AND (jsonb_typeof(args->'cursor') IS DISTINCT FROM 'number' OR args->>'cursor' !~ '^[1-9][0-9]{0,8}$'))
  THEN RAISE EXCEPTION 'Invalid version-list cursor' USING ERRCODE='22023'; END IF;
  before_no:=(args->>'cursor')::int;
  d:=convay_private.studio_list_frozen_versions(p_tenant,r,before_no);
  RETURN jsonb_build_object('ok',true,'request_id',req,'operation',p_operation,'tenant_id',p_tenant,
   'actor_id',a,'root_id',r,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',d);
 END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL THEN RAISE EXCEPTION 'Authorized frozen read required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 IF p_operation='version_list' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>'cursor')
   OR (args->>'cursor' IS NOT NULL AND (jsonb_typeof(args->'cursor') IS DISTINCT FROM 'number' OR args->>'cursor' !~ '^[1-9][0-9]{0,8}$'))
  THEN RAISE EXCEPTION 'Invalid version-list cursor' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_list_frozen_versions(p_tenant,r,(args->>'cursor')::int);
 ELSIF p_operation='version_compare' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('version_a','version_b'))
   OR args->'version_a' IS DISTINCT FROM to_jsonb(ver)
   OR jsonb_typeof(args->'version_b') IS DISTINCT FROM 'number' OR args->>'version_b' !~ '^[1-9][0-9]{0,8}$'
  THEN RAISE EXCEPTION 'Exact comparison versions required' USING ERRCODE='22023'; END IF;
  other_no:=(args->>'version_b')::int;
  -- The comparison exposes both snapshots. Apply the exact-open integrity
  -- gate to each side before returning either source or the computed diff.
  PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
  PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,other_no);
  d:=convay_private.studio_compare_frozen_versions(p_tenant,r,ver,other_no);
 ELSIF p_operation='comments_read' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('item_id','cursor'))
   OR NOT (args ? 'item_id')
   OR (args->>'item_id' IS NOT NULL AND (jsonb_typeof(args->'item_id') IS DISTINCT FROM 'string' OR length(args->>'item_id') NOT BETWEEN 1 AND 180 OR args->>'item_id'<>btrim(args->>'item_id')))
   OR (args->>'cursor' IS NOT NULL AND (jsonb_typeof(args->'cursor') IS DISTINCT FROM 'string' OR args->>'cursor' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
  THEN RAISE EXCEPTION 'Exact thread scope required' USING ERRCODE='22023'; END IF;
  cur:=(args->>'cursor')::uuid;
  d:=convay_private.studio_read_comment_thread(p_tenant,r,ver,COALESCE(args->>'item_id',r),cur);
 ELSIF p_operation='draft_read' THEN
  IF args IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Invalid tree read arguments' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_project_frozen_tree(p_tenant,r,ver);
 ELSIF p_operation='version_read_exact' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>'version_no')
   OR args->'version_no' IS DISTINCT FROM to_jsonb(ver)
  THEN RAISE EXCEPTION 'Exact version argument required' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('root_id','version_no','round_no','item_id'))
   OR args->>'root_id' IS DISTINCT FROM r OR jsonb_typeof(args->'root_id') IS DISTINCT FROM 'string'
   OR args->'version_no' IS DISTINCT FROM to_jsonb(ver)
   OR args->'round_no' IS DISTINCT FROM to_jsonb(ver)
   OR (args->>'item_id' IS NOT NULL AND (jsonb_typeof(args->'item_id') IS DISTINCT FROM 'string' OR length(args->>'item_id') NOT BETWEEN 1 AND 180 OR args->>'item_id'<>btrim(args->>'item_id')))
  THEN RAISE EXCEPTION 'Exact notification root, version, round and anchor required' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_resolve_notification_target(p_tenant,r,ver,ver,args->>'item_id');
 END IF;
 RETURN jsonb_build_object('ok',true,'request_id',req,'operation',p_operation,
  'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,
  'status',v.state,'server_time',statement_timestamp(),'data',d);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_frozen_read(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Derive scope from the authenticated frozen participant, never a caller's
-- tenant hint. This private entry does not advertise or activate workflow.
CREATE FUNCTION convay_private.studio_review_entry(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); hint uuid; r text; ver int; candidates uuid[]; resolved uuid; original_op text;
BEGIN
 IF a IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('draft_read','version_read_exact','version_list','version_compare','comments_read','notifications_resolve','review_decision','comment_post','comment_reply','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR (p_request->>'version_no' IS NULL AND p_operation NOT IN ('draft_read','version_list'))
 OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 THEN RAISE EXCEPTION 'Exact review scope required' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'Invalid tenant context' USING ERRCODE='22023'; END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
 IF p_operation='result' THEN
  original_op:=p_request->'args'->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('send_submit','review_decision','comment_post','comment_reply')
  THEN RAISE EXCEPTION 'Review receipt operation required' USING ERRCODE='22023'; END IF;
 END IF;
 SELECT array_agg(DISTINCT v.tenant_id) INTO candidates FROM convay_private.studio_versions v
 WHERE v.root_id=r AND (hint IS NULL OR v.tenant_id=hint)
 AND (v.version_no=ver OR (ver IS NULL AND (p_operation='version_list'
 OR (p_operation='draft_read' AND v.version_no=(SELECT max(n.version_no) FROM convay_private.studio_versions n WHERE n.tenant_id=v.tenant_id AND n.root_id=r)))))
 AND convay_private.studio_frozen_capacity(v.tenant_id,r,v.version_no,a) IS NOT NULL;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized review required' USING ERRCODE='42501'; END IF;
 resolved:=candidates[1];
 IF p_operation IN ('review_decision','comment_post','comment_reply','result') THEN
  RETURN convay_private.studio_dispatch_review_mutation(resolved,p_operation,p_request);
 END IF;
 RETURN convay_private.studio_dispatch_frozen_read(resolved,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_review_entry(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- C14 bounded recovery worker for the existing in-app notification outbox.
-- Select only due rows from one exact frozen scope; concurrent workers cannot
-- claim the same row. Recipient authorization is rechecked by the delivery
-- transaction, not inferred from an event or the worker's authority.
CREATE FUNCTION convay_private.studio_drain_round_notifications(p_tenant uuid,p_root text,p_version int,p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE q record; out jsonb; sent_count int:=0; retry_count int:=0; suppressed_count int:=0; attempted int:=0;
BEGIN
 IF p_tenant IS NULL OR p_root IS NULL OR p_version IS NULL OR p_version<1 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
 THEN RAISE EXCEPTION 'Exact notification drain scope required' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.tenant_id=p_tenant AND s.root_id=p_root AND s.version_no=p_version)
 THEN RAISE EXCEPTION 'Notification round unavailable' USING ERRCODE='42501'; END IF;
 FOR q IN SELECT n.event_id,n.recipient_id FROM convay_private.studio_notification_outbox n
 JOIN convay_private.studio_events e USING(event_id)
 WHERE e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version
 AND n.channel='in_app' AND n.state IN ('queued','retry') AND n.suppressed_at IS NULL AND n.next_attempt_at<=statement_timestamp()
 ORDER BY n.next_attempt_at,n.event_id,n.recipient_id LIMIT p_limit FOR UPDATE OF n SKIP LOCKED
 LOOP
  attempted:=attempted+1;
  BEGIN
   out:=convay_private.studio_deliver_round_notification(q.event_id,q.recipient_id);
   CASE out->>'state' WHEN 'sent' THEN sent_count:=sent_count+1; WHEN 'suppressed' THEN suppressed_count:=suppressed_count+1;
    WHEN 'retry' THEN retry_count:=retry_count+1; ELSE RAISE EXCEPTION 'Invalid notification result' USING ERRCODE='23514'; END CASE;
  EXCEPTION WHEN OTHERS THEN
   -- The subtransaction rolls back incomplete inbox writes. Retain the
   -- durable job and back off, without exposing internal details or content.
   UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,
    next_attempt_at=statement_timestamp()+make_interval(secs=>least(3600,60*power(2,least(attempt,6))::int))
   WHERE event_id=q.event_id AND recipient_id=q.recipient_id AND channel='in_app' AND state<>'sent' AND suppressed_at IS NULL;
   retry_count:=retry_count+1;
  END;
 END LOOP;
 RETURN jsonb_build_object('attempted',attempted,'sent',sent_count,'retry',retry_count,'suppressed',suppressed_count);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_drain_round_notifications(uuid,text,int,int) FROM PUBLIC,anon,authenticated,service_role;

-- C07/C08 private atomic submission and vote implementation. No public
-- activation, no new grants, and no replacement of legacy lifecycle triggers.
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_operation_phase2;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_operation_round CHECK(operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision'));
ALTER TABLE convay_private.studio_events DROP CONSTRAINT studio_events_action_phase2;
ALTER TABLE convay_private.studio_events ADD CONSTRAINT studio_events_action_round CHECK(action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision'));
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_outcome_phase2;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_outcome_round CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND
 CASE WHEN operation='comment_post' THEN result->>'status' IN ('Pending Approval','Partially Approved')
 WHEN operation IN ('send_submit','review_decision') THEN result->>'status' IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 ELSE result->>'status'='Draft' END
 ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE);
CREATE TABLE convay_private.studio_review_write_authority (
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,tenant_id uuid NOT NULL,root_id text NOT NULL,version_no int NOT NULL,
 record_id text NOT NULL,old_revision bigint NOT NULL,state_from text NOT NULL,state_to text NOT NULL,payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_review_write_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_review_write_authority FROM PUBLIC,anon,authenticated,service_role;

-- C12 authority is scoped to a single exact lifecycle-marker write.
CREATE TABLE convay_private.studio_archive_write_authority (
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,tenant_id uuid NOT NULL,
 root_id text NOT NULL,version_no int NOT NULL,record_id text NOT NULL,old_revision bigint NOT NULL,
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_archive_write_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_archive_write_authority FROM PUBLIC,anon,authenticated,service_role;

-- C10 exact next-version transition authority. No generic write grant.
CREATE TABLE convay_private.studio_revision_write_authority (
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,tenant_id uuid NOT NULL,
 root_id text NOT NULL,source_version int NOT NULL,record_id text NOT NULL,old_revision bigint NOT NULL,
 target_revision bigint NOT NULL CHECK(target_revision>old_revision),payload_sha256 text NOT NULL,
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_revision_write_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_revision_write_authority FROM PUBLIC,anon,authenticated,service_role;

-- Used only by the actual revision tracker and guarded state transition.
-- Return NULL for every ordinary write; the final registry guard consumes
-- the exact token after verifying the audited new row revision.
CREATE FUNCTION convay_private.studio_revision_intent_target(p_old public.convay_entity_records,p_new public.convay_entity_records)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); z convay_private.studio_revision_write_authority; v convay_private.studio_versions;
BEGIN
 IF a IS NULL OR p_old.entity_key<>'bms.agenda' OR p_old.created_by IS DISTINCT FROM a OR NOT (p_old.payload ? 'studio_root_id') THEN RETURN NULL; END IF;
 SELECT * INTO z FROM convay_private.studio_revision_write_authority x WHERE x.transaction_id=txid_current() AND x.backend_pid=pg_backend_pid()
 AND x.actor_id=a AND x.tenant_id=p_old.tenant_id AND x.record_id=p_old.record_id AND x.root_id=p_old.payload->>'studio_root_id'
 AND x.source_version::text=p_old.payload->>'studio_version_no' AND x.old_revision=p_old.revision AND x.payload_sha256=encode(sha256(convert_to(p_new.payload::text,'UTF8')),'hex');
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=z.tenant_id AND root_id=z.root_id AND version_no=z.source_version;
 IF (p_new.entity_key,p_new.record_id,p_new.tenant_id,p_new.created_by) IS DISTINCT FROM (p_old.entity_key,p_old.record_id,p_old.tenant_id,p_old.created_by)
 OR v.state NOT IN ('Approved','Rejected','Revision Requested') OR v.state IS DISTINCT FROM p_old.payload->>'approval_status' OR v.archived_at IS NOT NULL
 OR p_new.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR p_new.payload->>'studio_version_no' IS DISTINCT FROM (z.source_version+1)::text
 OR (p_new.payload-ARRAY['studio_version_no','approval_status','agenda_studio','meeting_readiness','approval_history','updated_at','updated_by']) IS DISTINCT FROM
    (p_old.payload-ARRAY['studio_version_no','approval_status','agenda_studio','meeting_readiness','approval_history','updated_at','updated_by'])
 OR NOT convay_private.studio_user_has_grant(z.tenant_id,a,'agd_submit') OR NOT convay_private.studio_user_has_grant(z.tenant_id,a,'agd_view')
 OR (v.state='Approved' AND NOT convay_private.studio_user_has_grant(z.tenant_id,a,'agd_approve'))
 OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions n WHERE n.tenant_id=z.tenant_id AND n.root_id=z.root_id AND n.version_no=z.source_version+1 AND n.base_version=z.source_version AND n.state='Draft' AND n.created_by=a)
 OR z.target_revision IS DISTINCT FROM (CASE WHEN z.record_id=z.root_id THEN greatest(p_old.revision+1,v.revision+1) ELSE p_old.revision+1 END)
 THEN RAISE EXCEPTION 'Invalid exact revision authority' USING ERRCODE='42501'; END IF;
 RETURN z.target_revision;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_revision_intent_target(public.convay_entity_records,public.convay_entity_records) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false; review_token convay_private.studio_review_write_authority; archive_token convay_private.studio_archive_write_authority; revision_target bigint;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;

 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  revision_target:=convay_private.studio_revision_intent_target(OLD,NEW);
  IF revision_target IS NOT NULL THEN
   IF NEW.revision IS DISTINCT FROM revision_target THEN RAISE EXCEPTION 'Revision tracker did not record exact version advance' USING ERRCODE='40001'; END IF;
   DELETE FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.record_id=OLD.record_id;
   RETURN NEW;
  END IF;
 END IF;
 -- C12 never changes content or review decisions; consume a one-row intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_archive_write_authority m
  WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
  RETURNING * INTO archive_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['archived_at','archived_by','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['archived_at','archived_by','updated_at','updated_by'])
    OR OLD.payload->>'approval_status' NOT IN ('Approved','Rejected','Revision Requested')
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
    OR convay_private.studio_frozen_capacity(OLD.tenant_id,archive_token.root_id,archive_token.version_no,a) IS NULL
   THEN RAISE EXCEPTION 'Invalid exact archive authority' USING ERRCODE='42501'; END IF;
   RETURN NEW;
  END IF;
 END IF;
 -- Review authority is separate from the Phase 1 maker-only write intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.state_from=OLD.payload->>'approval_status' AND m.state_to=NEW.payload->>'approval_status'
   AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex') RETURNING * INTO review_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by'])
    OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=review_token.tenant_id AND v.root_id=review_token.root_id AND v.version_no=review_token.version_no AND v.state=review_token.state_from AND v.archived_at IS NULL)
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') THEN RAISE EXCEPTION 'Invalid exact review write authority' USING ERRCODE='42501'; END IF;
   IF review_token.state_from='Draft' THEN
    IF review_token.state_to<>'Pending Approval' OR OLD.created_by IS DISTINCT FROM a OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit') THEN RAISE EXCEPTION 'Invalid submission authority' USING ERRCODE='42501'; END IF;
   ELSE
    IF review_token.state_from NOT IN ('Pending Approval','Partially Approved') OR review_token.state_to NOT IN ('Partially Approved','Approved','Rejected','Revision Requested')
     OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
     OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=review_token.tenant_id AND r.root_id=review_token.root_id AND r.version_no=review_token.version_no AND r.user_id=a AND r.kind='to')
     OR convay_private.studio_frozen_capacity(review_token.tenant_id,review_token.root_id,review_token.version_no,a) IS NULL
     OR (review_token.state_to='Revision Requested' AND NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_review')) THEN RAISE EXCEPTION 'Invalid checker authority' USING ERRCODE='42501'; END IF;
   END IF;
   RETURN NEW;
  END IF;
 END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_plan_round_decision(p_tenant uuid,p_root text,p_version int,p_decision text,p_reason text DEFAULT NULL,p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 to_count int; approved_count int; already_count int; next_state text; closed jsonb; body_id text; conf text; reason text;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN
  RAISE EXCEPTION 'Current checker authority required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review version unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a AND kind='to') THEN
  RAISE EXCEPTION 'Exact frozen To assignment required' USING ERRCODE='42501';
 END IF;
 body_id:=NULLIF(s.content->'root'->>'governance_body_id',''); conf:=s.content->'root'->>'confidentiality';
 IF body_id IS NULL OR convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL
 OR (a=v.created_by AND (NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_submit') OR NOT EXISTS(
 SELECT 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=p_tenant AND m.user_id=a AND m.membership_role='tenant_admin' AND m.membership_state='active' AND m.revoked_at IS NULL))) THEN
  RAISE EXCEPTION 'Current scoped eligibility required' USING ERRCODE='42501';
 END IF;
 IF v.archived_at IS NOT NULL OR v.state NOT IN ('Pending Approval','Partially Approved') THEN RAISE EXCEPTION 'Review round closed' USING ERRCODE='23514'; END IF;
 IF p_decision IS NULL OR p_decision NOT IN ('approved','rejected','revision_requested') OR length(COALESCE(p_note,''))>4000 THEN
  RAISE EXCEPTION 'Invalid decision or note' USING ERRCODE='22023';
 END IF;
 reason:=NULLIF(convay_private.studio_js_trim(p_reason),'');
 IF length(COALESCE(reason,''))>4000 OR (p_decision<>'approved' AND reason IS NULL) THEN RAISE EXCEPTION 'Decision reason required' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND user_id=a) THEN
  RAISE EXCEPTION 'Checker already decided' USING ERRCODE='23505';
 END IF;
 SELECT count(*) INTO to_count FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND kind='to';
 SELECT count(*),count(*) FILTER(WHERE decision='approved') INTO already_count,approved_count
 FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF to_count<1 OR already_count<>approved_count OR approved_count>=to_count OR (v.state='Pending Approval')<>(approved_count=0) THEN
  RAISE EXCEPTION 'Review progress inconsistent' USING ERRCODE='23514';
 END IF;
 next_state:=CASE WHEN p_decision='rejected' THEN 'Rejected' WHEN p_decision='revision_requested' THEN 'Revision Requested'
 WHEN approved_count+1=to_count THEN 'Approved' ELSE 'Partially Approved' END;
 SELECT COALESCE(jsonb_agg(r.user_id ORDER BY r.user_id),'[]') INTO closed
 FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND r.kind='to'
 AND r.user_id<>a AND p_decision<>'approved' AND NOT EXISTS(
 SELECT 1 FROM convay_private.studio_decisions d WHERE d.tenant_id=r.tenant_id AND d.root_id=r.root_id AND d.version_no=r.version_no AND d.user_id=r.user_id);
 RETURN jsonb_build_object('actor_id',a,'root_id',p_root,'version_no',p_version,'decision',p_decision,'reason',reason,'note',p_note,
 'status_from',v.state,'status_to',next_state,'total_to',to_count,'approved_count',approved_count+CASE WHEN p_decision='approved' THEN 1 ELSE 0 END,
 'closed_unvoted',closed,'final_approval',next_state='Approved');
END $$;

-- Root -> version -> sorted registry rows. Verify every exact frozen row and
-- consume one row authority per transition. Update deepest first for legacy
-- parent approval / deferred ancestor guards.
CREATE FUNCTION convay_private.studio_review_transition(p_tenant uuid,p_root text,p_version int,p_from text,p_to text,p_action text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; sn convay_private.studio_snapshots; e record; frozen_row jsonb; next_payload jsonb; h jsonb; n int; total_to int; approved int; decided int; denied int; actor_name text;
BEGIN
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review registry unavailable' USING ERRCODE='23503'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF v.state IS DISTINCT FROM p_from OR v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Review state conflict' USING ERRCODE='40001'; END IF;
 SELECT count(*) INTO total_to FROM convay_private.studio_recipients WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND kind='to';
 SELECT count(*),count(*) FILTER(WHERE decision='approved'),count(*) FILTER(WHERE decision IN ('rejected','revision_requested')) INTO decided,approved,denied FROM convay_private.studio_decisions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF total_to<1 OR NOT (
  (p_from='Draft' AND p_to='Pending Approval' AND p_action='submit' AND decided=0 AND v.created_by=a)
  OR (p_from IN ('Pending Approval','Partially Approved') AND p_action='approve' AND denied=0 AND approved=decided AND
   ((p_to='Approved' AND approved=total_to) OR (p_to='Partially Approved' AND approved BETWEEN 1 AND total_to-1)))
  OR (p_from IN ('Pending Approval','Partially Approved') AND decided=total_to AND denied=1 AND
   ((p_to='Rejected' AND p_action='reject') OR (p_to='Revision Requested' AND p_action='request_revision')))) THEN
  RAISE EXCEPTION 'Review transition not supported by exact frozen decisions' USING ERRCODE='23514';
 END IF;
 PERFORM 1 FROM public.convay_entity_records locked_row WHERE locked_row.entity_key='bms.agenda' AND locked_row.tenant_id=p_tenant AND locked_row.payload->>'studio_root_id'=p_root ORDER BY locked_row.record_id COLLATE "C" FOR UPDATE;
 SELECT count(*) INTO n FROM public.convay_entity_records counted_row WHERE counted_row.entity_key='bms.agenda' AND counted_row.tenant_id=p_tenant AND counted_row.payload->>'studio_root_id'=p_root;
 IF n<>1+jsonb_array_length(sn.content->'items') THEN RAISE EXCEPTION 'Frozen tree size mismatch' USING ERRCODE='23514'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current actor unavailable' USING ERRCODE='42501'; END IF;
 FOR e IN SELECT r.* FROM public.convay_entity_records r WHERE r.entity_key='bms.agenda' AND r.tenant_id=p_tenant AND r.payload->>'studio_root_id'=p_root ORDER BY (r.payload->>'agenda_level')::int DESC,r.record_id COLLATE "C" LOOP
  frozen_row:=NULL;
  IF e.record_id=p_root THEN frozen_row:=sn.content->'root'; ELSE SELECT x INTO frozen_row FROM jsonb_array_elements(sn.content->'items') x WHERE x->>'id'=e.record_id; END IF;
  IF frozen_row IS NULL OR e.created_by IS DISTINCT FROM v.created_by OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR e.payload->>'approval_status' IS DISTINCT FROM p_from OR
   convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(frozen_row) THEN RAISE EXCEPTION 'Registry differs from exact frozen row' USING ERRCODE='23514'; END IF;
  h:=COALESCE(e.payload->'approval_history','[]'::jsonb);
  IF jsonb_typeof(h)<>'array' THEN RAISE EXCEPTION 'Invalid legacy history' USING ERRCODE='23514'; END IF;
  h:=h||jsonb_build_array(jsonb_build_object('status',p_to,'prev_status',p_from,'action',p_action,'actor',actor_name,'actor_id',a,'at',statement_timestamp()));
  next_payload:=e.payload||jsonb_build_object('approval_status',p_to,'meeting_readiness',CASE WHEN p_to='Approved' THEN 'Meeting Ready' ELSE 'In Review' END,'approval_history',h,'updated_by',actor_name,'updated_at',statement_timestamp());
  INSERT INTO convay_private.studio_review_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,p_root,p_version,e.record_id,e.revision,p_from,p_to,encode(sha256(convert_to(next_payload::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=next_payload WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Review authority not consumed' USING ERRCODE='40001'; END IF;
 END LOOP;
END $$;

CREATE FUNCTION convay_private.studio_apply_review_vote(p_tenant uuid,p_root text,p_version int,p_decision text,p_reason text,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; p jsonb; dest text; action text; closed uuid; ev uuid; sn convay_private.studio_snapshots; u uuid; pub_count int;
BEGIN
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review registry unavailable' USING ERRCODE='23503'; END IF;
 p:=convay_private.studio_plan_round_decision(p_tenant,p_root,p_version,p_decision,p_reason,p_note);
 IF p_decision='revision_requested' AND NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_review') THEN RAISE EXCEPTION 'Existing revision review grant required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 dest:=p->>'status_to';
 action:=CASE p_decision WHEN 'approved' THEN 'approve' WHEN 'rejected' THEN 'reject' ELSE 'request_revision' END;
 INSERT INTO convay_private.studio_decisions(tenant_id,root_id,version_no,user_id,decision,reason,note,capacity)
 VALUES(p_tenant,p_root,p_version,a,p_decision,p->>'reason',p->>'note',CASE WHEN a=v.created_by THEN 'admin_maker' ELSE 'checker' END);
 FOR closed IN SELECT value::text::uuid FROM jsonb_array_elements_text(p->'closed_unvoted') LOOP
  INSERT INTO convay_private.studio_decisions(tenant_id,root_id,version_no,user_id,decision,capacity) VALUES(p_tenant,p_root,p_version,closed,'closed_unvoted','system');
 END LOOP;
 PERFORM convay_private.studio_review_transition(p_tenant,p_root,p_version,v.state,dest,action);
 UPDATE convay_private.studio_versions SET state=dest,revision=revision+1 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version RETURNING * INTO v;
 IF dest='Approved' THEN
  SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
  FOR u IN SELECT DISTINCT (pin->>'upload_id')::uuid FROM jsonb_array_elements(sn.content->'staged_attachments') pin LOOP
   INSERT INTO convay_private.studio_publications(tenant_id,upload_id,root_id,version_no,document_id,document_version_id)
   VALUES(p_tenant,u,p_root,p_version,'DOC-STUDIO-'||u::text,'DV-STUDIO-'||u::text) ON CONFLICT(tenant_id,upload_id) DO NOTHING;
  END LOOP;
 END IF;
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,p_root,p_version,a,'review_decision',
 jsonb_build_object('status_from',p->>'status_from','status_to',dest,'decision',p_decision,'revision',v.revision::text)) RETURNING event_id INTO ev;
 INSERT INTO convay_private.studio_notification_outbox(event_id,recipient_id)
 SELECT ev,u2.user_id FROM (SELECT v.created_by user_id UNION SELECT r.user_id FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND dest IN ('Approved','Rejected','Revision Requested')) u2
 WHERE u2.user_id<>a AND convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,u2.user_id) IS NOT NULL;
 SELECT count(*) INTO pub_count FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 RETURN p||jsonb_build_object('revision',v.revision::text,'publication_count',pub_count,'status',dest);
END $$;

CREATE FUNCTION convay_private.studio_review_decision(p_tenant uuid,p_root text,p_version int,p_request_id uuid,p_expected jsonb,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; prior convay_private.studio_requests; h text; d jsonb; o jsonb;
BEGIN
 IF p_request_id IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_args) AS arg_keys(key) WHERE arg_keys.key NOT IN ('decision','reason','note')) OR jsonb_typeof(p_args->'decision') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid decision envelope' USING ERRCODE='22023'; END IF;
 PERFORM convay_private.studio_parse_revision(p_expected);
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Review unavailable' USING ERRCODE='42501'; END IF;
 h:=encode(sha256(convert_to(jsonb_build_object('root_id',p_root,'version_no',p_version,'expected_revision',p_expected,'args',p_args)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':review_decision:'||p_request_id::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Review registry unavailable' USING ERRCODE='23503'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Checker access revoked' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation='review_decision' AND request_id=p_request_id;
 IF FOUND THEN IF prior.root_id IS DISTINCT FROM p_root OR prior.version_no IS DISTINCT FROM p_version OR prior.input_hash<>h THEN RAISE EXCEPTION 'Request identity conflict' USING ERRCODE='40001'; END IF; RETURN prior.result; END IF;
 IF v.revision<>convay_private.studio_parse_revision(p_expected) THEN RAISE EXCEPTION 'Version revision conflict' USING ERRCODE='40001'; END IF;
 d:=convay_private.studio_apply_review_vote(p_tenant,p_root,p_version,p_args->>'decision',p_args->>'reason',p_args->>'note');
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','operation','review_decision','request_id',p_request_id,'tenant_id',p_tenant,'actor_id',a,'root_id',p_root,'version_no',p_version,'status',d->>'status','revision',d->>'revision','server_time',statement_timestamp(),'data',d);
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,'review_decision',p_request_id,p_root,p_version,h,o);
 RETURN o;
END $$;

-- C07 server-only finalization: artifact bytes and presentation are trusted
-- gateway arguments, NOT part of the browser request. The gateway must use the
-- approved shared renderer and independently fetch the stored object. The
-- database binds its exact content hash/revision and provider object version.
CREATE FUNCTION convay_private.studio_submit_review(p_tenant uuid,p_root text,p_version int,p_request_id uuid,p_expected jsonb,p_args jsonb,p_presentation jsonb,p_artifact_path text,p_storage_version text,p_artifact_bytes bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); v convay_private.studio_versions; prior convay_private.studio_requests; d jsonb; root jsonb; meta jsonb; rec jsonb; cover jsonb; h text; actual text; artifact_hash text; expected_path text; p record; ev uuid; vote jsonb; o jsonb; u jsonb; k text;
BEGIN
 IF p_request_id IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_args) AS arg_keys(key) WHERE arg_keys.key NOT IN ('to_user_ids','cc_user_ids','subject','message','template_key','template_revision','content_sha256','self_approve'))
 OR jsonb_typeof(p_args->'self_approve') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p_args->'template_key') IS DISTINCT FROM 'string'
 OR p_args->'template_revision' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(p_args->'content_sha256') IS DISTINCT FROM 'string' OR p_args->>'content_sha256' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid submission envelope' USING ERRCODE='22023'; END IF;
 PERFORM convay_private.studio_parse_revision(p_expected);
 h:=encode(sha256(convert_to(jsonb_build_object('root_id',p_root,'version_no',p_version,'expected_revision',p_expected,'args',p_args)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':send_submit:'||p_request_id::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND created_by=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation='send_submit' AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.root_id IS DISTINCT FROM p_root OR prior.version_no IS DISTINCT FROM p_version OR prior.input_hash<>h THEN RAISE EXCEPTION 'Request identity conflict' USING ERRCODE='40001'; END IF;
  IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Frozen version unavailable' USING ERRCODE='42501'; END IF;
  RETURN prior.result;
 END IF;
 PERFORM convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 d:=convay_private.studio_read_draft(p_tenant,p_root,p_version);root:=d->'root';meta:=root->'agenda_studio';
 PERFORM convay_private.studio_validate_progression(p_tenant,d);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(d->'items') x WHERE x->>'confidentiality' NOT IN ('Public','Internal')) THEN RAISE EXCEPTION 'Classification mapping not certified' USING ERRCODE='23503'; END IF;
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),root->>'confidentiality',p_args->'to_user_ids',p_args->'cc_user_ids');
 cover:=convay_private.studio_validate_cover(jsonb_build_object('subject',p_args->'subject','message',p_args->'message'));
 IF NULLIF(cover->>'subject','') IS NULL OR cover->>'subject' IS DISTINCT FROM meta->>'subject' OR cover->>'message' IS DISTINCT FROM meta->>'message' OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_to') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_to') x) OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_cc') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_cc') x) THEN RAISE EXCEPTION 'Confirmed cover or recipients changed' USING ERRCODE='40001'; END IF;
 actual:=convay_private.studio_content_hash(root,d->'items',meta,d->'links',d->'staged_attachments');
 IF meta->'template_confirmed' IS DISTINCT FROM 'true'::jsonb OR meta->>'template_confirmed_revision' IS DISTINCT FROM v.revision::text OR meta->>'template_key' IS DISTINCT FROM p_args->>'template_key' OR
 meta->'template_revision' IS DISTINCT FROM p_args->'template_revision' OR actual IS DISTINCT FROM meta->>'template_confirmed_sha256' OR actual IS DISTINCT FROM p_args->>'content_sha256' THEN RAISE EXCEPTION 'Confirmed exact template/content required' USING ERRCODE='40001'; END IF;
 FOR p IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,p_root,p_version,p.item_id,p.link_id);
 END LOOP;
 IF jsonb_typeof(p_presentation) IS DISTINCT FROM 'object' OR p_presentation->>'content_sha256' IS DISTINCT FROM actual OR COALESCE(p_presentation->>'locale','') NOT IN ('en','bn')
 OR NULLIF(p_presentation->>'renderer_revision','') IS NULL OR jsonb_typeof(p_presentation->'organization') IS DISTINCT FROM 'object' OR jsonb_typeof(p_presentation->'assets') IS DISTINCT FROM 'object'
 OR p_artifact_bytes IS NULL OR p_storage_version IS NULL OR p_storage_version='' THEN RAISE EXCEPTION 'Trusted immutable printable artifact required' USING ERRCODE='23503'; END IF;
 artifact_hash:=encode(sha256(p_artifact_bytes),'hex');
 expected_path:=p_tenant::text||'/'||encode(convert_to(p_root,'UTF8'),'hex')||'/'||p_version::text||'/'||artifact_hash||'/print.pdf';
 IF p_artifact_path IS DISTINCT FROM expected_path OR p_presentation->>'artifact_sha256' IS DISTINCT FROM artifact_hash OR NOT EXISTS(
 SELECT 1 FROM storage.objects so JOIN storage.buckets sb ON sb.id=so.bucket_id AND NOT sb.public WHERE so.bucket_id='agenda-artifacts' AND so.name=expected_path
 AND so.version=p_storage_version AND so.metadata->>'size'=octet_length(p_artifact_bytes)::text AND so.metadata->>'mimetype'='application/pdf' FOR SHARE OF so,sb) THEN RAISE EXCEPTION 'Exact private printable object unavailable' USING ERRCODE='23503'; END IF;
 PERFORM convay_private.studio_verify_file_bytes(p_artifact_bytes,'print.pdf','application/pdf',octet_length(p_artifact_bytes),artifact_hash);
 meta:=meta||jsonb_build_object('recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb);
 d:=jsonb_set(d,'{root,agenda_studio}',meta,true);
 -- Include immutable Library pin checksums without exposing provider paths.
 d:=jsonb_set(d,'{links}',COALESCE((SELECT jsonb_agg(x||jsonb_build_object('sha256',l.sha256,'file_name',l.file_name,'mime_type',l.mime_type,'bytes',l.bytes) ORDER BY l.item_id,l.display_order,l.link_id)
 FROM jsonb_array_elements(d->'links') x JOIN convay_private.studio_attachment_link l ON l.link_id::text=x->>'id' AND l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version),'[]'),true);
 INSERT INTO convay_private.studio_snapshots(tenant_id,root_id,version_no,frozen_by,content,template_key,template_revision,presentation,artifact_path,artifact_sha256,content_sha256)
 VALUES(p_tenant,p_root,p_version,a,d,meta->>'template_key',1,p_presentation||jsonb_build_object('storage_version',p_storage_version),expected_path,artifact_hash,actual);
 FOR k,u IN SELECT 'to',value FROM jsonb_array_elements(rec->'recipients_to') UNION ALL SELECT 'cc',value FROM jsonb_array_elements(rec->'recipients_cc') LOOP
  INSERT INTO convay_private.studio_recipients(tenant_id,root_id,version_no,user_id,kind,metadata) VALUES(p_tenant,p_root,p_version,(u->>'user_id')::uuid,k,u);
 END LOOP;
 PERFORM convay_private.studio_review_transition(p_tenant,p_root,p_version,'Draft','Pending Approval','submit');
 UPDATE convay_private.studio_versions SET state='Pending Approval',revision=revision+1 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version RETURNING * INTO v;
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,p_root,p_version,a,'send_submit',jsonb_build_object('status_to','Pending Approval','revision',v.revision::text,'content_sha256',actual)) RETURNING event_id INTO ev;
 INSERT INTO convay_private.studio_notification_outbox(event_id,recipient_id) SELECT ev,r.user_id FROM convay_private.studio_recipients r WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version;
 IF (p_args->>'self_approve')::boolean THEN vote:=convay_private.studio_apply_review_vote(p_tenant,p_root,p_version,'approved',NULL,NULL); END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','operation','send_submit','request_id',p_request_id,'tenant_id',p_tenant,'actor_id',a,'root_id',p_root,'version_no',p_version,'status',v.state,'revision',v.revision::text,'server_time',statement_timestamp(),'data',convay_private.studio_read_frozen_version(p_tenant,p_root,p_version)||jsonb_build_object('self_approval',vote));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,'send_submit',p_request_id,p_root,p_version,h,o);
 RETURN o;
END $$;

CREATE FUNCTION convay_private.studio_lookup_round_receipt(p_tenant uuid,p_root text,p_version int,p_operation text,p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); o jsonb;
BEGIN
 IF p_operation IS NULL OR p_operation NOT IN ('send_submit','review_decision') OR p_request_id IS NULL THEN RAISE EXCEPTION 'Exact receipt identity required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Review unavailable' USING ERRCODE='42501'; END IF;
 SELECT result INTO o FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND actor_id=a AND operation=p_operation AND request_id=p_request_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','UNKNOWN_COMMIT','status','unknown','outcome','unknown','operation',p_operation,'request_id',p_request_id,'root_id',p_root,'version_no',p_version,'tenant_id',p_tenant,'actor_id',a,'retryable',true); END IF;
 RETURN o||jsonb_build_object('status','committed','review_status',o->'status');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_review_transition(uuid,text,int,text,text,text),convay_private.studio_apply_review_vote(uuid,text,int,text,text,text),convay_private.studio_review_decision(uuid,text,int,uuid,jsonb,jsonb),convay_private.studio_submit_review(uuid,text,int,uuid,jsonb,jsonb,jsonb,text,text,bytea),convay_private.studio_lookup_round_receipt(uuid,text,int,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- C08/C09 exact React wire adapter for the existing private transactions.
-- Remains private until authenticated routing, snapshot readback and release
-- gates are complete. No caller-supplied actor or approval count is accepted.
CREATE FUNCTION convay_private.studio_dispatch_review_mutation(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); req uuid; r text; ver int; args jsonb; exp jsonb; op text; o jsonb; d jsonb;
 parent_id uuid; item text; impact text; reason text; suffix text; business_state text;
BEGIN
 IF a IS NULL OR p_tenant IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('review_decision','comment_post','comment_reply','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
 OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid review wire envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND
  (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid; r:=p_request->>'root_id'; ver:=(p_request->>'version_no')::int;
 args:=p_request->'args'; exp:=NULLIF(p_request->'expected_revision','null'::jsonb); op:=p_operation;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF op='result' THEN
  op:=args->>'expected_operation';
  IF exp IS NOT NULL OR op IS NULL OR op NOT IN ('review_decision','comment_post','comment_reply','send_submit')
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text
   OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact original review receipt required' USING ERRCODE='22023'; END IF;
  IF op IN ('review_decision','send_submit') THEN
   o:=convay_private.studio_lookup_round_receipt(p_tenant,r,ver,op,req);
  ELSE
   o:=convay_private.studio_lookup_comment_receipt(p_tenant,r,ver,req);
  END IF;
 ELSE
  PERFORM convay_private.studio_parse_revision(exp);
  IF args->'round_version' IS DISTINCT FROM to_jsonb(ver) THEN RAISE EXCEPTION 'Exact round required' USING ERRCODE='22023'; END IF;
  IF op='review_decision' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('decision','reason','note','impact','round_version'))
    OR jsonb_typeof(args->'decision') IS DISTINCT FROM 'string'
    OR EXISTS(SELECT 1 FROM jsonb_each(args) e WHERE e.key IN ('reason','note','impact') AND jsonb_typeof(e.value) NOT IN ('string','null'))
   THEN RAISE EXCEPTION 'Invalid decision arguments' USING ERRCODE='22023'; END IF;
   -- Current React includes impact in the reason as well as a separate hint.
   -- Confirm the hint is represented rather than silently discarding data.
   impact:=NULLIF(convay_private.studio_js_trim(args->>'impact'),''); reason:=args->>'reason';
   IF impact IS NOT NULL THEN
    suffix:=' | Impact: '||impact;
    IF reason IS NULL OR right(reason,length(suffix)) IS DISTINCT FROM suffix
    OR (args->>'decision'<>'approved' AND NULLIF(convay_private.studio_js_trim(left(reason,length(reason)-length(suffix))),'') IS NULL)
    THEN RAISE EXCEPTION 'Decision impact is not represented in reason' USING ERRCODE='22023'; END IF;
   END IF;
   o:=convay_private.studio_review_decision(p_tenant,r,ver,req,exp,jsonb_build_object('decision',args->>'decision','reason',reason,'note',args->>'note'));
  ELSE
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('body','item_id','item_title','parent_comment_id','round_version'))
    OR jsonb_typeof(args->'body') IS DISTINCT FROM 'string'
    OR EXISTS(SELECT 1 FROM jsonb_each(args) e WHERE e.key IN ('item_id','item_title','parent_comment_id') AND jsonb_typeof(e.value) NOT IN ('string','null'))
   THEN RAISE EXCEPTION 'Invalid comment arguments' USING ERRCODE='22023'; END IF;
   item:=COALESCE(args->>'item_id',r);
   IF length(item) NOT BETWEEN 1 AND 180 OR item<>btrim(item) THEN RAISE EXCEPTION 'Invalid item anchor' USING ERRCODE='22023'; END IF;
   IF args->>'parent_comment_id' IS NOT NULL THEN
    IF args->>'parent_comment_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    THEN RAISE EXCEPTION 'Invalid parent comment identity' USING ERRCODE='22023'; END IF;
    parent_id:=(args->>'parent_comment_id')::uuid;
   END IF;
   IF (op='comment_reply') IS DISTINCT FROM (parent_id IS NOT NULL) THEN RAISE EXCEPTION 'Comment/reply identity mismatch' USING ERRCODE='22023'; END IF;
   -- item_title is display context only; identity is always resolved from the
   -- immutable snapshot by the existing transaction and foreign-key guards.
   o:=convay_private.studio_post_comment(p_tenant,r,ver,req,exp,item,parent_id,args->>'body');
  END IF;
 END IF;
 IF o->>'code'='UNKNOWN_COMMIT' THEN
  RETURN o||jsonb_build_object('operation',op);
 END IF;
 IF o->'ok' IS DISTINCT FROM 'true'::jsonb OR o->'committed' IS DISTINCT FROM 'true'::jsonb
 OR o->>'outcome' IS DISTINCT FROM 'committed' OR o->>'request_id' IS DISTINCT FROM req::text
 OR o->>'root_id' IS DISTINCT FROM r OR o->'version_no' IS DISTINCT FROM to_jsonb(ver)
 OR o->>'tenant_id' IS DISTINCT FROM p_tenant::text OR o->>'actor_id' IS DISTINCT FROM a::text
 OR jsonb_typeof(o->'data') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Review commit identity mismatch' USING ERRCODE='23514'; END IF;
 d:=o->'data'; business_state:=COALESCE(o->>'review_status',o->>'status');
 IF business_state NOT IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 THEN RAISE EXCEPTION 'Invalid committed review state' USING ERRCODE='23514'; END IF;
 IF op IN ('comment_post','comment_reply') THEN
  IF o->>'operation' IS DISTINCT FROM 'comment_post' OR (op='comment_reply') IS DISTINCT FROM (d->>'parent_comment_id' IS NOT NULL)
  THEN RAISE EXCEPTION 'Original comment operation mismatch' USING ERRCODE='40001'; END IF;
 ELSE
  IF o->>'operation' IS DISTINCT FROM op THEN RAISE EXCEPTION 'Original review operation mismatch' USING ERRCODE='40001'; END IF;
 END IF;
 -- Transport status is not an approval status. Preserve original business
 -- state separately and normalize both direct and recovered acknowledgments.
 d:=(d-'status')||jsonb_build_object('approval_status',business_state,'round_version',ver,'committed',true);
 RETURN o||jsonb_build_object('operation',op,'status','committed','review_status',business_state,'data',d);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_review_mutation(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- C07 browser wire contract. The renderer/transport supplies verified bytes
-- outside the browser envelope; this function is never granted to API roles.
-- Validate the full browser manifest before the existing atomic transaction.
CREATE FUNCTION convay_private.studio_dispatch_submit(p_tenant uuid,p_request jsonb,p_presentation jsonb,p_artifact_path text,p_storage_version text,p_artifact_bytes bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); req uuid; r text; ver int; exp jsonb; args jsonb; d jsonb; v convay_private.studio_versions; mode text; k text; expected jsonb; got jsonb; o jsonb; state text;
BEGIN
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k1 WHERE k1 NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid submission wire envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized submission required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;exp:=p_request->'expected_revision';args:=p_request->'args';mode:=args->>'self_approve_mode';
 PERFORM convay_private.studio_parse_revision(exp);
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k1 WHERE k1 NOT IN ('to_user_ids','cc_user_ids','subject','message','template_key','template_revision','content_sha256','item_ids','library_link_ids','staged_upload_ids','self_approve_mode'))
 OR NOT (args ? 'self_approve_mode') OR (mode IS NOT NULL AND (jsonb_typeof(args->'self_approve_mode') IS DISTINCT FROM 'string' OR mode NOT IN ('sole','partial')))
 THEN RAISE EXCEPTION 'Invalid submission wire arguments' USING ERRCODE='22023'; END IF;
 FOREACH k IN ARRAY ARRAY['to_user_ids','cc_user_ids','item_ids','library_link_ids','staged_upload_ids'] LOOP
  IF jsonb_typeof(args->k) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Missing submission manifest' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(args->k) x WHERE jsonb_typeof(x) IS DISTINCT FROM 'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 180)
  THEN RAISE EXCEPTION 'Invalid submission manifest identity' USING ERRCODE='22023'; END IF;
 END LOOP;
 IF mode IS NOT NULL AND (NOT (args->'to_user_ids' ? a::text) OR (mode='sole') IS DISTINCT FROM (jsonb_array_length(args->'to_user_ids')=1))
 THEN RAISE EXCEPTION 'Self approval mode does not match exact To set' USING ERRCODE='22023'; END IF;
 -- Same lock order as the underlying immutable request transaction.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':send_submit:'||req::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND created_by=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 IF v.state='Draft' THEN
  d:=convay_private.studio_read_draft(p_tenant,r,ver);
 ELSE
  IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL OR NOT EXISTS(SELECT 1 FROM convay_private.studio_requests z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no=ver AND z.actor_id=a AND z.operation='send_submit' AND z.request_id=req)
  THEN RAISE EXCEPTION 'Exact original submission required' USING ERRCODE='42501'; END IF;
  SELECT content INTO STRICT d FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 END IF;
 FOREACH k IN ARRAY ARRAY['item_ids','library_link_ids','staged_upload_ids'] LOOP
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO got FROM jsonb_array_elements_text(args->k) x;
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO expected FROM (
   SELECT e->>CASE k WHEN 'staged_upload_ids' THEN 'upload_id' ELSE 'id' END AS x
   FROM jsonb_array_elements(CASE k WHEN 'item_ids' THEN d->'items' WHEN 'library_link_ids' THEN d->'links' ELSE d->'staged_attachments' END) e
  ) ids;
  IF got IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Submission manifest changed: %',k USING ERRCODE='40001'; END IF;
 END LOOP;
 o:=convay_private.studio_submit_review(p_tenant,r,ver,req,exp,(args-ARRAY['item_ids','library_link_ids','staged_upload_ids','self_approve_mode'])||jsonb_build_object('self_approve',mode IS NOT NULL),p_presentation,p_artifact_path,p_storage_version,p_artifact_bytes);
 state:=o->>'status';
 IF o->'ok' IS DISTINCT FROM 'true'::jsonb OR o->'committed' IS DISTINCT FROM 'true'::jsonb OR o->>'outcome' IS DISTINCT FROM 'committed'
 OR o->>'request_id' IS DISTINCT FROM req::text OR o->>'operation' IS DISTINCT FROM 'send_submit'
 OR o->>'root_id' IS DISTINCT FROM r OR o->'version_no' IS DISTINCT FROM to_jsonb(ver)
 OR state NOT IN ('Pending Approval','Partially Approved','Approved') THEN RAISE EXCEPTION 'Submission receipt mismatch' USING ERRCODE='23514'; END IF;
 RETURN o||jsonb_build_object('status','committed','review_status',state,'data',((o->'data')-'status')||jsonb_build_object('approval_status',state,'round_version',ver,'committed',true));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_submit(uuid,jsonb,jsonb,text,text,bytea) FROM PUBLIC,anon,authenticated,service_role;


-- C12 terminal-version archive/restore, separate from revision creation.
-- Preserve immutable snapshots, votes, attachment pins and original status.
-- No public grant or capability activation.
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_operation_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_operation_round CHECK(operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore'));
ALTER TABLE convay_private.studio_events DROP CONSTRAINT studio_events_action_round;
ALTER TABLE convay_private.studio_events ADD CONSTRAINT studio_events_action_round CHECK(action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore'));
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_outcome_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_outcome_round CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND
 CASE WHEN operation='comment_post' THEN result->>'status' IN ('Pending Approval','Partially Approved')
 WHEN operation IN ('send_submit','review_decision') THEN result->>'status' IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 WHEN operation IN ('version_archive','version_restore') THEN result->>'status' IN ('Approved','Rejected','Revision Requested')
 ELSE result->>'status'='Draft' END
 ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE);

CREATE FUNCTION convay_private.studio_dispatch_terminal_archive(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions;
 prior convay_private.studio_requests; sn convay_private.studio_snapshots; e public.convay_entity_records;
 op text; exp bigint; hash text; marker timestamptz; actor_name text; reason text; payload_next jsonb; o jsonb; n int;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing archive authority required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('version_archive','version_restore','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid archive envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'Authorized archive scope required' USING ERRCODE='42501'; END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 op:=CASE WHEN p_operation='result' THEN args->>'expected_operation' ELSE p_operation END;
 IF op IS NULL OR op NOT IN ('version_archive','version_restore') THEN RAISE EXCEPTION 'Exact archive operation required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL THEN RAISE EXCEPTION 'Authorized terminal version required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||op||':'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation=op AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact archive receipt required' USING ERRCODE='22023'; END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation',op,'root_id',r,'version_no',ver,'retryable',true); END IF;
 ELSE
  exp:=convay_private.studio_parse_revision(p_request->'expected_revision');
  IF op='version_archive' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('soft_archive','reason')) OR args->'soft_archive' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(args->'reason') IS DISTINCT FROM 'string'
    OR length(convay_private.studio_js_trim(args->>'reason')) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Archive reason required' USING ERRCODE='22023'; END IF;
   reason:=convay_private.studio_js_trim(args->>'reason');
  ELSE
   IF args IS DISTINCT FROM '{"restore":true}'::jsonb THEN RAISE EXCEPTION 'Explicit restore required' USING ERRCODE='22023'; END IF;
  END IF;
  hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL THEN
  IF prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR (p_operation<>'result' AND prior.input_hash IS DISTINCT FROM hash)
  THEN RAISE EXCEPTION 'Archive receipt identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result||jsonb_build_object('status','committed');
 END IF;
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current registry unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver FOR UPDATE;
 IF v.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Archive revision conflict' USING ERRCODE='40001'; END IF;
 IF v.state NOT IN ('Approved','Rejected','Revision Requested') OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 OR (op='version_archive') IS DISTINCT FROM (v.archived_at IS NULL)
 THEN RAISE EXCEPTION 'Current unbound terminal version required' USING ERRCODE='23514'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Current archive authority required' USING ERRCODE='42501'; END IF;
 PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY x.record_id COLLATE "C" FOR UPDATE;
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r;
 IF n<>1+jsonb_array_length(sn.content->'items') OR EXISTS(SELECT 1 FROM public.convay_entity_records l
 WHERE l.entity_key='bms.meetingAgendaLinks' AND l.payload->>'agenda_id' IN (SELECT x.record_id FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r))
 THEN RAISE EXCEPTION 'Bound agenda or inconsistent tree cannot be archived/restored' USING ERRCODE='23514'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current actor required' USING ERRCODE='42501'; END IF;
 marker:=CASE WHEN op='version_archive' THEN statement_timestamp() END;
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  IF e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM v.state OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL
   OR NULLIF(e.payload->>'archived_at','')::timestamptz IS DISTINCT FROM v.archived_at
   OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(CASE WHEN e.record_id=r THEN sn.content->'root' ELSE (SELECT x FROM jsonb_array_elements(sn.content->'items') x WHERE x->>'id'=e.record_id) END)
  THEN RAISE EXCEPTION 'Registry differs from terminal snapshot' USING ERRCODE='23514'; END IF;
  payload_next:=e.payload||jsonb_build_object('archived_at',marker,'archived_by',CASE WHEN marker IS NOT NULL THEN actor_name END,'updated_at',statement_timestamp(),'updated_by',actor_name);
  INSERT INTO convay_private.studio_archive_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,r,ver,e.record_id,e.revision,encode(sha256(convert_to(payload_next::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=payload_next WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_archive_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Archive authority not consumed' USING ERRCODE='40001'; END IF;
 END LOOP;
 UPDATE convay_private.studio_versions SET archived_at=marker,revision=revision+1 WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver RETURNING * INTO v;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status',v.state,'request_id',req,'operation',op,'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,'server_time',statement_timestamp(),'data',jsonb_build_object('approval_status',v.state,'archived_at',marker,'committed',true));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,op,req,r,ver,hash,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,r,ver,a,op,jsonb_build_object('request_id',req,'status_from',v.state,'status_to',v.state,'archived_at',marker,'reason',reason));
 RETURN o||jsonb_build_object('status','committed');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_terminal_archive(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;


-- Preserve one immutable upload identity across a lineage. Only exact links
-- copied from the immediately preceding version may reuse an older upload.
ALTER TABLE convay_private.studio_uploads ADD CONSTRAINT studio_upload_root_identity UNIQUE(tenant_id,root_id,upload_id);
DO $$ DECLARE k text; n int; BEGIN
 SELECT count(*),min(conname) INTO n,k FROM pg_constraint WHERE contype='f' AND conrelid='convay_private.studio_attachment_link'::regclass AND confrelid='convay_private.studio_uploads'::regclass;
 IF n<>1 THEN RAISE EXCEPTION 'Unexpected attachment source constraint';END IF;
 EXECUTE format('ALTER TABLE convay_private.studio_attachment_link DROP CONSTRAINT %I',k);
END $$;
ALTER TABLE convay_private.studio_attachment_link ADD CONSTRAINT studio_staged_lineage_pin FOREIGN KEY(tenant_id,root_id,upload_id) REFERENCES convay_private.studio_uploads(tenant_id,root_id,upload_id) ON DELETE RESTRICT;
CREATE OR REPLACE FUNCTION convay_private.studio_guard_attachment_pin() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_tenant uuid;v_root text;v_version int;v_state text;v_archived timestamptz;u convay_private.studio_uploads%ROWTYPE;
BEGIN
 v_tenant:=CASE WHEN TG_OP='DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
 v_root:=CASE WHEN TG_OP='DELETE' THEN OLD.root_id ELSE NEW.root_id END;
 v_version:=CASE WHEN TG_OP='DELETE' THEN OLD.version_no ELSE NEW.version_no END;
 SELECT state,archived_at INTO v_state,v_archived FROM convay_private.studio_versions WHERE tenant_id=v_tenant AND root_id=v_root AND version_no=v_version;
 IF NOT FOUND OR v_state<>'Draft' OR v_archived IS NOT NULL THEN RAISE EXCEPTION 'Attachment pin is not editable' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF TG_OP='UPDATE' AND (NEW.link_id,NEW.tenant_id,NEW.root_id,NEW.version_no,NEW.item_id,NEW.origin,NEW.upload_id,NEW.document_id,NEW.document_version_id,NEW.library_storage_path,NEW.library_storage_version,NEW.linked_at,NEW.linked_by,NEW.sha256,NEW.file_name,NEW.mime_type,NEW.bytes)
 IS DISTINCT FROM (OLD.link_id,OLD.tenant_id,OLD.root_id,OLD.version_no,OLD.item_id,OLD.origin,OLD.upload_id,OLD.document_id,OLD.document_version_id,OLD.library_storage_path,OLD.library_storage_version,OLD.linked_at,OLD.linked_by,OLD.sha256,OLD.file_name,OLD.mime_type,OLD.bytes) THEN
 RAISE EXCEPTION 'Attachment pin identity is immutable' USING ERRCODE='23514'; END IF;
 IF NEW.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=v_tenant AND root_id=v_root AND upload_id=NEW.upload_id;
  IF NOT FOUND OR u.version_no>v_version OR (u.version_no<v_version AND NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v JOIN convay_private.studio_attachment_link b ON b.tenant_id=v.tenant_id AND b.root_id=v.root_id AND b.version_no=v.base_version WHERE v.tenant_id=v_tenant AND v.root_id=v_root AND v.version_no=v_version AND b.upload_id=NEW.upload_id AND b.origin='staged')) OR u.state<>'verified' OR (u.sha256,u.file_name,u.mime_type,u.bytes) IS DISTINCT FROM (NEW.sha256,NEW.file_name,NEW.mime_type,NEW.bytes) THEN
   RAISE EXCEPTION 'Verified staged file with matching metadata required' USING ERRCODE='23514'; END IF;
 END IF;
 -- Library origin must additionally pass exact current document/version ACL and checksum
 -- in the guarded dispatcher; this trigger does not establish that authority.
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_attachment_object(p_tenant uuid,p_root text,p_version int,p_item text,p_link uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; l convay_private.studio_attachment_link; u convay_private.studio_uploads; o jsonb;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 PERFORM convay_private.studio_require_item(tree,p_item);
 SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item AND link_id=p_link;
 IF NOT FOUND THEN RAISE EXCEPTION 'Attachment unavailable' USING ERRCODE='42501'; END IF;
 IF l.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<=p_version AND upload_id=l.upload_id AND state='verified' FOR SHARE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM storage.objects x JOIN storage.buckets b ON b.id=x.bucket_id WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.version=u.storage_version AND NOT b.public AND x.metadata->>'size'=l.bytes::text AND x.metadata->>'mimetype'=l.mime_type FOR SHARE OF x,b) THEN RAISE EXCEPTION 'Verified staged object unavailable' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('bucket','agenda-staging','storage_path',u.storage_path,'storage_version',u.storage_version,'sha256',l.sha256,'bytes',l.bytes,'mime_type',l.mime_type,'file_name',l.file_name);
 ELSE
  o:=convay_private.studio_library_resolve(p_tenant,l.document_id,l.document_version_id);
  IF (o->>'storage_path',o->>'storage_version',o->>'sha256',o->>'bytes',o->>'mime_type',o->>'file_name') IS DISTINCT FROM (l.library_storage_path,l.library_storage_version,l.sha256,l.bytes::text,l.mime_type,l.file_name) THEN RAISE EXCEPTION 'Pinned Library object changed' USING ERRCODE='23514'; END IF;
  RETURN o||jsonb_build_object('bucket','convay-documents');
 END IF;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_claim_transfer_ticket(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t convay_private.studio_transfer_tickets; h text; u convay_private.studio_uploads; l convay_private.studio_attachment_link;
 v convay_private.studio_versions; r public.convay_entity_records; now_at timestamptz;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 h:=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=h;
 IF NOT FOUND OR t.expires_at<=clock_timestamp() OR (p_method='PUT')<>(t.kind='upload') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 -- Canonical root -> version -> ticket/pin ordering; lock and re-read scope.
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=t.root_id AND tenant_id=t.tenant_id FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM t.actor_id OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR r.payload->>'studio_root_id' IS DISTINCT FROM t.root_id OR r.payload->>'studio_version_no' IS DISTINCT FROM t.version_no::text
  OR NULLIF(r.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM t.actor_id OR v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>r.revision
  OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_view')
  OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_submit') THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t.tenant_id
  AND e.record_id=t.item_id AND e.created_by=t.actor_id AND e.payload->>'studio_root_id'=t.root_id AND e.payload->>'studio_version_no'=t.version_no::text
  AND e.payload->>'approval_status'='Draft' AND NULLIF(e.payload->>'archived_at','') IS NULL FOR SHARE) THEN
  RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=h FOR UPDATE;
 now_at:=clock_timestamp();
 IF NOT FOUND OR t.expires_at<=now_at OR (t.kind='upload' AND t.consumed_at IS NOT NULL) THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 IF t.kind='upload' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no
   AND upload_id=t.upload_id AND creator_id=t.actor_id AND reserved_item_id=t.item_id AND state='reserved' FOR UPDATE;
  IF NOT FOUND OR (u.storage_path,u.bytes,u.mime_type,u.sha256) IS DISTINCT FROM (t.storage_path,t.bytes,t.mime_type,t.sha256)
   OR NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id=t.bucket AND NOT b.public AND b.file_size_limit BETWEEN t.bytes AND 15728640)
   OR EXISTS(SELECT 1 FROM storage.objects x WHERE x.bucket_id=t.bucket AND x.name=t.storage_path) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
  END IF;
  UPDATE convay_private.studio_transfer_tickets SET consumed_at=now_at WHERE ticket_hash=h;
 ELSE
  SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no
   AND item_id=t.item_id AND link_id=t.link_id FOR SHARE;
  IF NOT FOUND OR (l.bytes,l.mime_type,l.sha256) IS DISTINCT FROM (t.bytes,t.mime_type,t.sha256) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';
  END IF;
  IF l.origin='staged' THEN
   IF t.bucket<>'agenda-staging' OR NOT EXISTS(SELECT 1 FROM convay_private.studio_uploads x WHERE x.tenant_id=t.tenant_id AND x.root_id=t.root_id
    AND x.version_no<=t.version_no AND x.upload_id=l.upload_id AND x.state='verified' AND x.storage_path=t.storage_path AND x.storage_version=t.storage_version FOR SHARE) THEN
    RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
  ELSE
   -- Recheck exact current document ACL for the persisted ticket actor, not
   -- merely their generic doc_view permission. No legacy or foreign grant.
   IF t.bucket<>'convay-documents' OR (l.library_storage_path,l.library_storage_version) IS DISTINCT FROM (t.storage_path,t.storage_version)
    OR NOT convay_private.studio_library_actor_allowed(t.tenant_id,t.actor_id,l.document_id)
    OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records a JOIN public.convay_entity_records b
      ON b.entity_key='bms.docversions' AND b.tenant_id=a.tenant_id AND b.record_id=l.document_version_id
      AND b.payload->>'document_id'=a.record_id AND b.payload->>'version_id'=b.record_id
      WHERE a.entity_key='bms.documents' AND a.tenant_id=t.tenant_id AND a.record_id=l.document_id
       AND a.payload->>'approval_status'='Approved' AND NULLIF(a.payload->>'archived_at','') IS NULL AND COALESCE(a.payload->>'workflow_status','')<>'Archived'
       AND b.payload->>'approval_status'='Approved' AND NULLIF(b.payload->>'archived_at','') IS NULL AND b.payload->>'checksum'=t.sha256 FOR SHARE OF a,b)
    OR NOT EXISTS(SELECT 1 FROM public.convay_document_content c WHERE c.id='file:'||l.document_id||':'||l.document_version_id
      AND c.document_id=l.document_id AND c.version_id=l.document_version_id AND c.content_type='original_file'
      AND c.storage_path=t.storage_path AND c.size=t.bytes AND c.mime_type=t.mime_type FOR SHARE) THEN
    RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM storage.objects x JOIN storage.buckets b ON b.id=x.bucket_id AND NOT b.public
    WHERE x.bucket_id=t.bucket AND x.name=t.storage_path AND x.version=t.storage_version
    AND x.metadata->>'size'=t.bytes::text AND x.metadata->>'mimetype'=t.mime_type FOR SHARE OF x,b) THEN
   RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN jsonb_build_object('tenant_id',t.tenant_id,'actor_id',t.actor_id,'root_id',t.root_id,'version_no',t.version_no,'item_id',t.item_id,
  'kind',t.kind,'upload_id',t.upload_id,'link_id',t.link_id,'bucket',t.bucket,'storage_path',t.storage_path,'storage_version',t.storage_version,
  'bytes',t.bytes,'mime_type',t.mime_type,'sha256',t.sha256,'expires_at',t.expires_at);
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_read_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb; h record; p jsonb; meta jsonb; snaps jsonb:='[]'; comments jsonb:='[]'; timeline jsonb:='[]';
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 meta:=root->'agenda_studio';
 FOR h IN SELECT version_no FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<p_version ORDER BY version_no LOOP
  p:=convay_private.studio_project_frozen_tree(p_tenant,p_root,h.version_no);
  snaps:=snaps||(p->'root'->'agenda_studio'->'snapshots');
  comments:=comments||(p->'root'->'agenda_studio'->'comments');
  timeline:=timeline||(p->'root'->'agenda_studio'->'timeline');
 END LOOP;
 root:=root||jsonb_build_object('agenda_studio',meta||jsonb_build_object('staged_attachments',staged,'snapshots',snaps,'comments',comments,'timeline',timeline));
 IF meta->'lifecycle_reopened'='true'::jsonb THEN root:=root||jsonb_build_object('approval_status','Reopened'); END IF;
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version);
END $$;

ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_operation_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_operation_round CHECK(operation IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore','version_create','version_reopen'));
ALTER TABLE convay_private.studio_events DROP CONSTRAINT studio_events_action_round;
ALTER TABLE convay_private.studio_events ADD CONSTRAINT studio_events_action_round CHECK(action IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm','comment_post','send_submit','review_decision','version_archive','version_restore','version_create','version_reopen'));

CREATE FUNCTION convay_private.studio_dispatch_revision(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions; sn convay_private.studio_snapshots;
 prior convay_private.studio_requests; e public.convay_entity_records; op text; exp bigint; hash text; actor_name text; reason text; payload_next jsonb; meta jsonb; frozen jsonb;
 o jsonb; n int; next_ver int; target bigint; root_rev bigint; pin record; h jsonb; rec jsonb; saved jsonb;
BEGIN
 IF p_operation IS NULL OR p_operation NOT IN ('version_create','version_reopen','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid revision envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'Authorized revision scope required' USING ERRCODE='42501'; END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 op:=CASE WHEN p_operation='result' THEN args->>'expected_operation' ELSE p_operation END;
 IF op IS NULL OR op NOT IN ('version_create','version_reopen') THEN RAISE EXCEPTION 'Exact revision operation required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS DISTINCT FROM 'maker' THEN RAISE EXCEPTION 'Authorized source maker required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||op||':'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation=op AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact source receipt required' USING ERRCODE='22023';END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'code','UNKNOWN_COMMIT','status','unknown','outcome','unknown','request_id',req,'operation',op,'root_id',r,'version_no',ver,'retryable',true); END IF;
 ELSE
  exp:=convay_private.studio_parse_revision(p_request->'expected_revision');
  IF args->'from_version' IS DISTINCT FROM to_jsonb(ver) THEN RAISE EXCEPTION 'Exact source version required' USING ERRCODE='22023'; END IF;
  IF op='version_create' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('from_version','from_status','target_status'))
   OR args->>'from_status' NOT IN ('Approved','Rejected','Revision Requested') OR args->>'target_status' IS DISTINCT FROM (CASE WHEN args->>'from_status'='Revision Requested' THEN 'Revision Requested' ELSE 'Reopened' END)
   THEN RAISE EXCEPTION 'Invalid revision transition' USING ERRCODE='22023'; END IF;
  ELSE
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('from_version','reason')) OR jsonb_typeof(args->'reason') IS DISTINCT FROM 'string'
   OR length(convay_private.studio_js_trim(args->>'reason'))>4000 THEN RAISE EXCEPTION 'Invalid reopen reason' USING ERRCODE='22023';END IF;
   reason:=convay_private.studio_js_trim(args->>'reason');
  END IF;
  hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL THEN
  IF prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR (p_operation<>'result' AND prior.input_hash IS DISTINCT FROM hash)
   THEN RAISE EXCEPTION 'Revision receipt identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result||jsonb_build_object('status','committed','draft_status','Draft');
 END IF;
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current registry unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver FOR UPDATE;
 IF v.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Source revision conflict' USING ERRCODE='40001'; END IF;
 IF v.created_by IS DISTINCT FROM a OR v.archived_at IS NOT NULL OR v.state NOT IN ('Approved','Rejected','Revision Requested')
 OR (op='version_create' AND args->>'from_status' IS DISTINCT FROM v.state)
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 THEN RAISE EXCEPTION 'Current terminal source with no newer draft required' USING ERRCODE='23514'; END IF;
 IF v.state='Approved' AND NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing reopen authority required' USING ERRCODE='42501'; END IF;
 PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 SELECT * INTO STRICT sn FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY x.record_id COLLATE "C" FOR UPDATE;
 SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r;
 IF n<>1+jsonb_array_length(sn.content->'items') OR EXISTS(SELECT 1 FROM public.convay_entity_records z WHERE z.entity_key='bms.meetingAgendaLinks' AND z.payload->>'agenda_id' IN
 (SELECT x.record_id FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r))
 THEN RAISE EXCEPTION 'Bound agenda or inconsistent source tree' USING ERRCODE='23514'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current maker required' USING ERRCODE='42501';END IF;
 next_ver:=ver+1;
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,base_version,state,created_by,revision) VALUES(p_tenant,r,next_ver,ver,'Draft',a,v.revision+1);
 meta:=sn.content->'root'->'agenda_studio';
 -- Revalidate exact frozen recipients under current authorization; never
 -- silently replace a revoked checker or copy a changed Library pin.
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(sn.content->'root'->>'governance_body_id',''),sn.content->'root'->>'confidentiality',
 (SELECT COALESCE(jsonb_agg(x->>'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_to') x),
 (SELECT COALESCE(jsonb_agg(x->>'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_cc') x));
 meta:=convay_private.studio_clear_template(meta||jsonb_build_object('business_version',next_ver,'round_version',next_ver,'round_decisions','[]'::jsonb,
 'recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'staged_attachments','[]'::jsonb,
 'approved_version',NULL,'lifecycle_reopened',op='version_reopen' OR v.state<>'Revision Requested'));
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  frozen:=CASE WHEN e.record_id=r THEN sn.content->'root' ELSE (SELECT x FROM jsonb_array_elements(sn.content->'items') x WHERE x->>'id'=e.record_id) END;
  IF frozen IS NULL OR e.created_by IS DISTINCT FROM a OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM v.state OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL OR NULLIF(e.payload->>'archived_at','') IS NOT NULL
   OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(frozen)
  THEN RAISE EXCEPTION 'Source registry differs from frozen version' USING ERRCODE='23514'; END IF;
  h:=COALESCE(e.payload->'approval_history','[]');
  IF jsonb_typeof(h)<>'array' THEN RAISE EXCEPTION 'Invalid approval history' USING ERRCODE='23514';END IF;
  payload_next:=e.payload||jsonb_build_object('studio_version_no',next_ver,'approval_status','Draft','meeting_readiness','In Review','updated_at',statement_timestamp(),'updated_by',actor_name,
   'approval_history',h||jsonb_build_array(jsonb_build_object('status','Draft','prev_status',v.state,'action','new_version_draft','actor',actor_name,'actor_id',a,'at',statement_timestamp(),'reason',reason)));
  IF e.record_id=r THEN payload_next:=payload_next||jsonb_build_object('agenda_studio',meta);END IF;
  target:=CASE WHEN e.record_id=r THEN greatest(e.revision+1,v.revision+1) ELSE e.revision+1 END;
  INSERT INTO convay_private.studio_revision_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,r,ver,e.record_id,e.revision,target,encode(sha256(convert_to(payload_next::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=payload_next WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Revision authority not consumed' USING ERRCODE='40001'; END IF;
  IF e.record_id=r THEN root_rev:=target;END IF;
 END LOOP;
 UPDATE convay_private.studio_versions SET revision=root_rev WHERE tenant_id=p_tenant AND root_id=r AND version_no=next_ver;
 IF (SELECT count(*) FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver)<>jsonb_array_length(sn.content->'links')+jsonb_array_length(sn.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Frozen attachment associations diverged' USING ERRCODE='23514';END IF;
 INSERT INTO convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes)
 SELECT tenant_id,root_id,next_ver,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes
 FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 FOR pin IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=next_ver ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,r,next_ver,pin.item_id,pin.link_id);
 END LOOP;
 saved:=convay_private.studio_read_draft(p_tenant,r,next_ver);
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status','Draft','request_id',req,'operation',op,'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',root_rev::text,'server_time',statement_timestamp(),
 'data',saved||jsonb_build_object('version_no',next_ver,'base_version_no',ver,'approval_status',saved->'root'->>'approval_status','committed',true));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,op,req,r,ver,hash,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,r,next_ver,a,op,jsonb_build_object('request_id',req,'base_version_no',ver,'status_from',v.state,'status_to','Draft','reason',reason));
 RETURN o||jsonb_build_object('status','committed','draft_status','Draft');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_revision(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;


-- Proposed exact source compatibility for C10. Must be rehearsed against the
-- complete authoritative legacy catalog before release. Ordinary writes keep
-- their original checks and revision rule; only an unforgeable private intent
-- validated against the maker, terminal source and next-version row qualifies.
DO $$
DECLARE f text; s text; old text; replacement text; p regprocedure;
BEGIN
 FOREACH f IN ARRAY ARRAY['guard_agenda_role_and_parent_approval','guard_approved_agenda_content','enforce_entity_state_transition'] LOOP
  p:=to_regprocedure('convay_private.'||f||'()');
  IF p IS NULL THEN RAISE EXCEPTION 'Required legacy guard missing: %',f;END IF;
  s:=pg_get_functiondef(p);
  old:=CASE WHEN f='enforce_entity_state_transition' THEN E'begin\n  if tg_op = \'UPDATE\' then' WHEN f='guard_approved_agenda_content' THEN E'BEGIN\n  IF OLD.entity_key = \'bms.agenda\'' ELSE E'BEGIN\n IF OLD.entity_key <> \'bms.agenda\'' END;
  replacement:=left(old,strpos(old,E'\n'))||E' IF TG_OP=\'UPDATE\' THEN\n  IF OLD.entity_key=\'bms.agenda\' AND OLD.payload ? \'studio_root_id\' THEN\n   IF convay_private.studio_revision_intent_target(OLD,NEW) IS NOT NULL THEN RETURN NEW; END IF;\n  END IF;\n END IF;\n'||substring(old from strpos(old,E'\n')+1);
  IF strpos(s,old)=0 OR length(s)-length(replace(s,old,''))<>length(old) THEN RAISE EXCEPTION 'Legacy guard source mismatch: %',f;END IF;
  EXECUTE replace(s,old,replacement);
 END LOOP;
 p:=to_regprocedure('convay_private.track_entity_change()');IF p IS NULL THEN RAISE EXCEPTION 'Registry tracker missing';END IF;
 s:=pg_get_functiondef(p);old:='new.revision:=old.revision+1;';
 replacement:='new.revision:=COALESCE(convay_private.studio_revision_intent_target(OLD,NEW),old.revision+1);';
 IF strpos(s,old)=0 OR length(s)-length(replace(s,old,''))<>length(old) THEN RAISE EXCEPTION 'Registry tracker source mismatch';END IF;
 EXECUTE replace(s,old,replacement);
END $$;

-- C13: trusted server-only context, provider authorization and request leases.
-- No provider configuration or active grants are seeded. No prompts or outputs
-- are persisted. The Edge gateway authenticates the actual bearer before using
-- the service-only public adapter; all resource checks occur here.
CREATE TABLE convay_private.studio_ai_processing (
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id) ON DELETE RESTRICT,
 provider text NOT NULL CHECK(provider IN ('gemini','openai')),
 model text NOT NULL CHECK(model ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'),
 enabled boolean NOT NULL DEFAULT false,
 attachment_analysis_enabled boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,provider,model)
);
CREATE TABLE convay_private.studio_ai_leases (
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 request_id uuid NOT NULL,
 tenant_id uuid NOT NULL,root_id text NOT NULL,version_no int NOT NULL,item_id text NOT NULL,
 item_revision bigint NOT NULL,root_revision bigint NOT NULL,
 provider text NOT NULL,model text NOT NULL,
 context_scope text NOT NULL CHECK(context_scope IN ('current_item','full_agenda','attachments_authorized')),
 started_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,finished_at timestamptz,
 attachment_ids jsonb, attachment_manifest_sha256 text,
 PRIMARY KEY(actor_id,request_id),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions ON DELETE RESTRICT,
 CHECK(expires_at=started_at+interval '60 seconds'),
 CHECK(finished_at IS NULL OR finished_at>=started_at)
);
CREATE INDEX studio_ai_lease_time_idx ON convay_private.studio_ai_leases(actor_id,started_at);
ALTER TABLE convay_private.studio_ai_processing ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_ai_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_ai_processing,convay_private.studio_ai_leases FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_ai_models(p_actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('provider',p.provider,'model',p.model,'attachment_analysis_enabled',p.attachment_analysis_enabled)),'[]')
 FROM convay_private.studio_ai_processing p
 JOIN convay_private.studio_tenant_activation a ON a.tenant_id=p.tenant_id AND a.enabled
 JOIN convay_private.studio_runtime_contract c ON c.singleton AND c.phase1_enabled
 WHERE p.enabled AND convay_private.studio_user_has_grant(p.tenant_id,p_actor,'agd_view')
 AND convay_private.studio_user_has_grant(p.tenant_id,p_actor,'agd_submit')
$$;
CREATE FUNCTION convay_private.studio_ai_context(p_actor uuid,p_root text,p_version int,p_item text,p_revision bigint,p_provider text,p_model text,p_scope text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tenants uuid[]; t uuid; v convay_private.studio_versions; rr public.convay_entity_records;
 it public.convay_entity_records; ctx jsonb; items jsonb; body_id text; conf text;
BEGIN
 IF p_actor IS NULL OR p_root IS NULL OR length(p_root) NOT BETWEEN 1 AND 180 OR p_item IS NULL OR length(p_item) NOT BETWEEN 1 AND 180
 OR p_version IS NULL OR p_version<1 OR p_revision IS NULL OR p_revision<1 OR p_scope IS NULL OR p_scope NOT IN ('current_item','full_agenda','attachments_authorized')
 OR p_provider IS NULL OR p_provider NOT IN ('gemini','openai') OR p_model IS NULL OR p_model !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'
 THEN RAISE EXCEPTION 'Invalid AI context identity' USING ERRCODE='22023'; END IF;
 SELECT array_agg(DISTINCT z.tenant_id) INTO tenants FROM convay_private.studio_versions z
 JOIN convay_private.studio_ai_processing p ON p.tenant_id=z.tenant_id AND p.enabled AND p.provider=p_provider AND p.model=p_model
 WHERE (p_scope<>'attachments_authorized' OR p.attachment_analysis_enabled) AND z.root_id=p_root AND z.version_no=p_version AND z.created_by=p_actor AND z.state='Draft' AND z.archived_at IS NULL
 AND convay_private.studio_tenant_enabled(z.tenant_id)
 AND convay_private.studio_user_has_grant(z.tenant_id,p_actor,'agd_view') AND convay_private.studio_user_has_grant(z.tenant_id,p_actor,'agd_submit');
 IF COALESCE(cardinality(tenants),0)<>1 THEN RAISE EXCEPTION 'AI context not authorized' USING ERRCODE='42501'; END IF;
 t:=tenants[1];
 SELECT * INTO rr FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t AND record_id=p_root FOR SHARE;
 IF NOT FOUND OR rr.created_by IS DISTINCT FROM p_actor OR rr.payload->>'studio_root_id' IS DISTINCT FROM p_root OR rr.payload->>'studio_version_no' IS DISTINCT FROM p_version::text
 OR rr.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(rr.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'AI draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=p_root AND version_no=p_version FOR SHARE;
 IF v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>rr.revision THEN RAISE EXCEPTION 'AI draft changed' USING ERRCODE='40001'; END IF;
 body_id:=NULLIF(rr.payload->>'governance_body_id','');conf:=rr.payload->>'confidentiality';
 IF conf IS NULL OR conf NOT IN ('Public','Internal')
 OR NOT convay_private.studio_recipient_eligible(t,p_actor,p_actor,body_id,conf,'cc')
 THEN RAISE EXCEPTION 'AI classification/scope denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO it FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t AND record_id=p_item AND created_by=p_actor
 AND payload->>'studio_root_id'=p_root AND payload->>'studio_version_no'=p_version::text AND payload->>'approval_status'='Draft'
 AND NULLIF(payload->>'archived_at','') IS NULL FOR SHARE;
 IF NOT FOUND OR COALESCE(it.payload->>'confidentiality',conf) NOT IN ('Public','Internal') THEN RAISE EXCEPTION 'AI item unavailable' USING ERRCODE='42501'; END IF;
 IF it.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'AI item revision changed' USING ERRCODE='40001'; END IF;
 -- Only approved writing fields are returned. No attachments, URLs, recipient
 -- profiles, email addresses, arbitrary client text, or unrelated records.
 ctx:=jsonb_build_object('title',it.payload->>'agenda_title','purpose',it.payload->>'purpose',
 'priority',it.payload->>'priority','confidentiality',COALESCE(it.payload->>'confidentiality',conf),
 'proposedDecision',it.payload->>'proposed_decision','financialImpact',it.payload->>'financial_impact',
 'currentDescription',COALESCE(it.payload->>'description',''));
 IF p_scope='full_agenda' THEN
  PERFORM 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=t AND x.payload->>'studio_root_id'=p_root ORDER BY x.record_id COLLATE "C" FOR SHARE;
  IF EXISTS(SELECT 1 FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=t AND x.payload->>'studio_root_id'=p_root
    AND (x.created_by IS DISTINCT FROM p_actor OR x.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR x.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(x.payload->>'archived_at','') IS NOT NULL OR COALESCE(x.payload->>'confidentiality',conf) NOT IN ('Public','Internal')))
  THEN RAISE EXCEPTION 'Expanded AI context denied' USING ERRCODE='42501'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('title',x.payload->>'agenda_title','description',x.payload->>'description','purpose',x.payload->>'purpose','level',x.payload->'agenda_level')
   ORDER BY (x.payload->>'agenda_level')::int,x.payload->>'parent_agenda_id',(x.payload->>'display_order')::int,x.record_id),'[]') INTO items
  FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=t AND x.payload->>'studio_root_id'=p_root;
  ctx:=ctx||jsonb_build_object('fullAgenda',items);
 END IF;
 IF length(ctx::text)>24000 THEN RAISE EXCEPTION 'AI context exceeds approved limit' USING ERRCODE='22023'; END IF;
 RETURN jsonb_build_object('tenant_id',t,'root_revision',v.revision::text,'item_revision',it.revision::text,'context',ctx);
END $$;
CREATE FUNCTION convay_private.studio_ai_begin(p_actor uuid,p_request uuid,p_root text,p_version int,p_item text,p_revision bigint,p_provider text,p_model text,p_scope text,p_confirm boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE ctx jsonb; now_at timestamptz:=clock_timestamp();
BEGIN
 IF p_request IS NULL OR p_actor IS NULL OR (p_scope IN ('full_agenda','attachments_authorized') AND p_confirm IS DISTINCT FROM true) THEN RAISE EXCEPTION 'Explicit AI request/consent required' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 IF EXISTS(SELECT 1 FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND request_id=p_request)
 OR EXISTS(SELECT 1 FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND finished_at IS NULL AND expires_at>now_at)
 OR (SELECT count(*) FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND started_at>now_at-interval '60 seconds')>=10
 THEN RAISE EXCEPTION 'AI request limit or replay' USING ERRCODE='P0001'; END IF;
 ctx:=convay_private.studio_ai_context(p_actor,p_root,p_version,p_item,p_revision,p_provider,p_model,p_scope);
 now_at:=clock_timestamp();
 INSERT INTO convay_private.studio_ai_leases(actor_id,request_id,tenant_id,root_id,version_no,item_id,item_revision,root_revision,provider,model,context_scope,started_at,expires_at)
 VALUES(p_actor,p_request,(ctx->>'tenant_id')::uuid,p_root,p_version,p_item,p_revision,(ctx->>'root_revision')::bigint,p_provider,p_model,p_scope,now_at,now_at+interval '60 seconds');
 RETURN ctx;
END $$;
-- The service adapter resolves exact consented links, not browser paths or content.
CREATE FUNCTION convay_private.studio_ai_attachment_claims(p_actor uuid,p_request uuid,p_ids jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE l convay_private.studio_ai_leases; pin convay_private.studio_attachment_link;
 ctx jsonb; claims jsonb:='[]'; o jsonb; ident text; ids jsonb; manifest text; total bigint:=0;
 seen uuid[]:='{}'; old_sub text:=current_setting('request.jwt.claim.sub',true);
 old_claims text:=current_setting('request.jwt.claims',true);
BEGIN
 IF jsonb_typeof(p_ids) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Exact attachment IDs required' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(p_ids) NOT BETWEEN 1 AND 5 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_ids) x WHERE jsonb_typeof(x)<>'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 160)
 OR (SELECT count(DISTINCT x) FROM jsonb_array_elements_text(p_ids) x)<>jsonb_array_length(p_ids)
 THEN RAISE EXCEPTION 'Invalid attachment selection' USING ERRCODE='22023'; END IF;
 SELECT jsonb_agg(x ORDER BY x COLLATE "C") INTO ids FROM jsonb_array_elements_text(p_ids) x;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 SELECT * INTO l FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND request_id=p_request FOR UPDATE;
 IF NOT FOUND OR l.context_scope<>'attachments_authorized' OR l.finished_at IS NOT NULL OR l.expires_at<=clock_timestamp()
 OR (l.attachment_ids IS NOT NULL AND l.attachment_ids IS DISTINCT FROM ids)
 THEN RAISE EXCEPTION 'Attachment lease unavailable' USING ERRCODE='42501'; END IF;
 ctx:=convay_private.studio_ai_context(p_actor,l.root_id,l.version_no,l.item_id,l.item_revision,l.provider,l.model,l.context_scope);
 IF ctx->>'tenant_id' IS DISTINCT FROM l.tenant_id::text OR ctx->>'root_revision' IS DISTINCT FROM l.root_revision::text
 THEN RAISE EXCEPTION 'Attachment context changed' USING ERRCODE='40001'; END IF;
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated')::text,true);
 IF auth.uid() IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Actor unavailable' USING ERRCODE='42501'; END IF;
 FOR ident IN SELECT jsonb_array_elements_text(ids) LOOP
  IF (SELECT count(*) FROM convay_private.studio_attachment_link x WHERE x.tenant_id=l.tenant_id AND x.root_id=l.root_id AND x.version_no=l.version_no AND x.item_id=l.item_id AND (x.link_id::text=ident OR (x.origin='library' AND x.document_id=ident)))<>1
  THEN RAISE EXCEPTION 'Exact attachment unavailable' USING ERRCODE='42501'; END IF;
  SELECT * INTO STRICT pin FROM convay_private.studio_attachment_link x WHERE x.tenant_id=l.tenant_id AND x.root_id=l.root_id AND x.version_no=l.version_no AND x.item_id=l.item_id AND (x.link_id::text=ident OR (x.origin='library' AND x.document_id=ident)) FOR SHARE;
  IF pin.link_id=ANY(seen) OR pin.mime_type NOT IN ('application/pdf','text/plain','text/csv','application/csv','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation') THEN RAISE EXCEPTION 'Attachment extraction unavailable' USING ERRCODE='22023'; END IF;
  seen:=array_append(seen,pin.link_id);total:=total+pin.bytes;
  IF total>15728640 THEN RAISE EXCEPTION 'Attachment byte budget exceeds approved limit' USING ERRCODE='22023'; END IF;
  IF pin.origin='library' AND NOT EXISTS(SELECT 1 FROM public.convay_entity_records d WHERE d.entity_key='bms.documents' AND d.tenant_id=l.tenant_id AND d.record_id=pin.document_id AND d.payload->>'confidentiality' IN ('Public','Internal') FOR SHARE)
  THEN RAISE EXCEPTION 'Attachment classification denied' USING ERRCODE='42501'; END IF;
  o:=convay_private.studio_attachment_object(l.tenant_id,l.root_id,l.version_no,l.item_id,pin.link_id);
  claims:=claims||jsonb_build_array(o||jsonb_build_object('tenant_id',l.tenant_id,'actor_id',p_actor,'root_id',l.root_id,'version_no',l.version_no,'item_id',l.item_id,'kind','verify','upload_id',pin.upload_id,'document_id',pin.document_id,'document_version_id',pin.document_version_id,'expires_at',l.expires_at));
 END LOOP;
 manifest:=encode(sha256(convert_to(claims::text,'UTF8')),'hex');
 IF l.attachment_manifest_sha256 IS NOT NULL AND l.attachment_manifest_sha256 IS DISTINCT FROM manifest THEN RAISE EXCEPTION 'Attachment manifest changed' USING ERRCODE='40001'; END IF;
 UPDATE convay_private.studio_ai_leases SET attachment_ids=ids,attachment_manifest_sha256=manifest WHERE actor_id=p_actor AND request_id=p_request;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN claims;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_ai_attachment_claims(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.convay_agenda_ai_attachment_claims(p_actor uuid,p_request uuid,p_ids jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_attachment_claims(p_actor,p_request,p_ids) $$;
REVOKE ALL ON FUNCTION public.convay_agenda_ai_attachment_claims(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_ai_attachment_claims(uuid,uuid,jsonb) TO service_role;

CREATE FUNCTION convay_private.studio_ai_finish(p_actor uuid,p_request uuid,p_verify boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE l convay_private.studio_ai_leases; ctx jsonb; valid boolean:=false;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL THEN RAISE EXCEPTION 'Exact AI lease required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('studio-ai:'||p_actor::text,0));
 SELECT * INTO l FROM convay_private.studio_ai_leases WHERE actor_id=p_actor AND request_id=p_request FOR UPDATE;
 IF NOT FOUND OR l.finished_at IS NOT NULL THEN RETURN false; END IF;
 IF p_verify IS TRUE AND l.expires_at>clock_timestamp() THEN
  BEGIN
   ctx:=convay_private.studio_ai_context(p_actor,l.root_id,l.version_no,l.item_id,l.item_revision,l.provider,l.model,l.context_scope);
   valid:=(ctx->>'tenant_id')=l.tenant_id::text AND (ctx->>'root_revision')=l.root_revision::text;
   IF valid AND l.context_scope='attachments_authorized' THEN
    IF l.attachment_manifest_sha256 IS NULL THEN valid:=false;
    ELSE PERFORM convay_private.studio_ai_attachment_claims(p_actor,p_request,l.attachment_ids); END IF;
   END IF;
  EXCEPTION WHEN insufficient_privilege OR serialization_failure OR invalid_parameter_value THEN valid:=false;
  END;
 END IF;
 UPDATE convay_private.studio_ai_leases SET finished_at=clock_timestamp() WHERE actor_id=p_actor AND request_id=p_request;
 RETURN valid;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_ai_models(uuid),convay_private.studio_ai_context(uuid,text,int,text,bigint,text,text,text),
 convay_private.studio_ai_begin(uuid,uuid,text,int,text,bigint,text,text,text,boolean),convay_private.studio_ai_finish(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- The Edge server authenticates the bearer with Auth getUser. These private
-- service adapters accept only a server-verified actor, not browser JWT claims.
CREATE FUNCTION public.convay_agenda_ai_models(p_actor uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_models(p_actor) $$;
CREATE FUNCTION public.convay_agenda_ai_begin(p_actor uuid,p_request uuid,p_root text,p_version int,p_item text,p_revision text,p_provider text,p_model text,p_scope text,p_confirm boolean) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_begin(p_actor,p_request,p_root,p_version,p_item,convay_private.studio_parse_revision(to_jsonb(p_revision)),p_provider,p_model,p_scope,p_confirm) $$;
CREATE FUNCTION public.convay_agenda_ai_finish(p_actor uuid,p_request uuid,p_verify boolean) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT convay_private.studio_ai_finish(p_actor,p_request,p_verify) $$;
REVOKE ALL ON FUNCTION public.convay_agenda_ai_models(uuid),public.convay_agenda_ai_begin(uuid,uuid,text,int,text,text,text,text,text,boolean),public.convay_agenda_ai_finish(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_ai_models(uuid),public.convay_agenda_ai_begin(uuid,uuid,text,int,text,text,text,text,text,boolean),public.convay_agenda_ai_finish(uuid,uuid,boolean) TO service_role;

-- Candidate integration of existing Phase 2 private handlers with the exact A09
-- RPC. Keep the existing company activation gate and disable the review phase
-- by default. No claim of full C05/C07 or Phase 3 readiness.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_workflow_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION convay_private.studio_resolve_review_context(p_operation text,p_request jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); hint uuid; r text; ver int; candidates uuid[]; resolved uuid; original_op text;
BEGIN
 IF a IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('draft_read','version_read_exact','version_list','version_compare','comments_read','notifications_resolve','review_decision','comment_post','comment_reply','version_create','version_reopen','version_archive','version_restore','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR (p_request->>'version_no' IS NULL AND p_operation NOT IN ('draft_read','version_list'))
 OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 THEN RAISE EXCEPTION 'Exact review scope required' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'Invalid tenant context' USING ERRCODE='22023'; END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
 IF p_operation='result' THEN
  original_op:=p_request->'args'->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('send_submit','review_decision','comment_post','comment_reply','version_create','version_reopen','version_archive','version_restore')
  THEN RAISE EXCEPTION 'Review receipt operation required' USING ERRCODE='22023'; END IF;
 END IF;
 SELECT array_agg(DISTINCT v.tenant_id) INTO candidates FROM convay_private.studio_versions v
 WHERE v.root_id=r AND (hint IS NULL OR v.tenant_id=hint)
 AND (v.version_no=ver OR (ver IS NULL AND (p_operation='version_list'
 OR (p_operation='draft_read' AND v.version_no=(SELECT max(n.version_no) FROM convay_private.studio_versions n WHERE n.tenant_id=v.tenant_id AND n.root_id=r)))))
 AND convay_private.studio_frozen_capacity(v.tenant_id,r,v.version_no,a) IS NOT NULL;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized review required' USING ERRCODE='42501'; END IF;
 RETURN candidates[1];
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_review_context(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_review_entry(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t uuid; op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
BEGIN
 t:=convay_private.studio_resolve_review_context(p_operation,p_request);
 IF op IN ('version_create','version_reopen') THEN RETURN convay_private.studio_dispatch_revision(t,p_operation,p_request);END IF;
 IF op IN ('version_archive','version_restore') THEN RETURN convay_private.studio_dispatch_terminal_archive(t,p_operation,p_request);END IF;
 IF p_operation IN ('review_decision','comment_post','comment_reply','result') THEN RETURN convay_private.studio_dispatch_review_mutation(t,p_operation,p_request);END IF;
 RETURN convay_private.studio_dispatch_frozen_read(t,p_operation,p_request);
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  -- These phase flags remain false until the missing certified send/storage and
  -- consumer integration exists. Operation names never confer action authority.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false);
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;

-- Candidate C05 signed transfer boundary. No hosted activation, no bucket
-- creation, no public storage grants and no changes to existing wire receipts.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN private_transfer_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION public.convay_agenda_transfer_issue(p_root text,p_version int,p_item text,p_kind text,p_upload uuid DEFAULT NULL,p_link uuid DEFAULT NULL,p_tenant uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 q:=jsonb_build_object('root_id',p_root,'version_no',p_version,'tenant_id',p_tenant);
 t:=convay_private.studio_resolve_tenant_context('attachment_read',q);
 IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Private transfer not activated' USING ERRCODE='42501'; END IF;
 RETURN convay_private.studio_issue_transfer_ticket(t,p_root,p_version,p_item,p_kind,p_upload,p_link);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_transfer_issue(text,int,text,text,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_transfer_issue(text,int,text,text,uuid,uuid,uuid) TO authenticated;

-- A trusted Edge process alone can redeem a ticket. The database derives the
-- actor, tenant, provider path and metadata from the ticket, never browser JSON.
CREATE FUNCTION public.convay_agenda_transfer_claim(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET')
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 SELECT x.tenant_id INTO t FROM convay_private.studio_transfer_tickets x
 WHERE x.ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF t IS NULL OR NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 q:=convay_private.studio_claim_transfer_ticket(p_token,p_method);
 IF q->>'tenant_id' IS DISTINCT FROM t::text OR NOT convay_private.studio_tenant_enabled(t)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 RETURN q;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_transfer_claim(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_transfer_claim(text,text) TO service_role;

-- C15 first consumer slice: enforce exact approved snapshot pins in the
-- existing meeting relationship transaction. No new grant, no public route,
-- no legacy policy replacement and no historical backfill.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase3_meeting_binding_enabled boolean NOT NULL DEFAULT false;

CREATE FUNCTION convay_private.studio_validate_meeting_pin(p_link public.convay_entity_records)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t uuid:=p_link.tenant_id; r text; mid text; ver int; h text;
 root public.convay_entity_records; m public.convay_entity_records; v convay_private.studio_versions;
 s convay_private.studio_snapshots; x jsonb; l convay_private.studio_attachment_link;
 u convay_private.studio_uploads; p convay_private.studio_publications; frozen jsonb;
BEGIN
 IF a IS NULL OR t IS NULL OR p_link.entity_key IS DISTINCT FROM 'bms.meetingAgendaLinks'
 OR p_link.payload->>'id' IS DISTINCT FROM p_link.record_id
 OR NOT convay_private.studio_tenant_enabled(t)
 OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_binding_enabled)
 OR NOT convay_private.studio_user_has_grant(t,a,'agd_view')
 OR NOT (convay_private.studio_user_has_grant(t,a,'mtg_create') OR convay_private.studio_user_has_grant(t,a,'mtg_update'))
 THEN RAISE EXCEPTION 'Authorized meeting binding unavailable' USING ERRCODE='42501';END IF;
 r:=p_link.payload->>'agenda_id';mid:=p_link.payload->>'meeting_id';h:=p_link.payload->>'approved_content_sha256';
 IF r IS NULL OR r='' OR r<>btrim(r) OR mid IS NULL OR mid='' OR mid<>btrim(mid)
 OR jsonb_typeof(p_link.payload->'approved_version_no') IS DISTINCT FROM 'number'
 OR p_link.payload->>'approved_version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_link.payload->'approved_content_sha256') IS DISTINCT FROM 'string' OR h !~ '^[0-9a-f]{64}$'
 OR (p_link.payload ? 'snapshot_sha256' AND p_link.payload->>'snapshot_sha256' IS DISTINCT FROM h)
 THEN RAISE EXCEPTION 'Exact approved version and content checksum required' USING ERRCODE='22023';END IF;
 ver:=(p_link.payload->>'approved_version_no')::int;
 -- Match existing meeting batch's meeting -> agenda lock order. Reopen and
 -- archive both lock the agenda root before checking for bound links.
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=mid AND tenant_id=t FOR UPDATE;
 IF NOT FOUND OR m.payload->>'meeting_id' IS DISTINCT FROM mid OR m.payload->>'approval_status' NOT IN ('Draft','Pending Approval')
 OR (m.created_by IS DISTINCT FROM a AND NOT convay_private.studio_user_has_grant(t,a,'mtg_update'))
 THEN RAISE EXCEPTION 'Authorized editable meeting required' USING ERRCODE='42501';END IF;
 SELECT * INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=r AND tenant_id=t FOR UPDATE;
 IF NOT FOUND OR root.payload->>'studio_root_id' IS DISTINCT FROM r
 OR root.payload->>'studio_version_no' IS DISTINCT FROM ver::text
 OR root.payload->>'approval_status' IS DISTINCT FROM 'Approved'
 OR NULLIF(root.payload->>'parent_agenda_id','') IS NOT NULL OR NULLIF(root.payload->>'archived_at','') IS NOT NULL
 OR root.payload->>'meeting_readiness' IS DISTINCT FROM 'Meeting Ready'
 OR NULLIF(root.payload->>'governance_body_id','') IS NULL
 OR m.payload->>'governance_body_id' IS DISTINCT FROM root.payload->>'governance_body_id'
 THEN RAISE EXCEPTION 'Current approved, ready, same-body Studio root required' USING ERRCODE='23514';END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=r AND version_no=ver FOR SHARE;
 IF NOT FOUND OR v.state IS DISTINCT FROM 'Approved' OR v.archived_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=t AND z.root_id=r AND z.version_no>ver)
 OR convay_private.studio_frozen_capacity(t,r,ver,a) IS NULL
 THEN RAISE EXCEPTION 'Exact eligible approved version required' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=t AND root_id=r AND version_no=ver;
 frozen:=convay_private.studio_project_frozen_snapshot(t,r,ver)->'snapshot';
 IF s.content_sha256 IS DISTINCT FROM h OR frozen->>'approval_status' IS DISTINCT FROM 'Approved'
 OR frozen->>'content_sha256' IS DISTINCT FROM h
 OR convay_private.studio_hash_row(root.payload) IS DISTINCT FROM convay_private.studio_hash_row(s.content->'root')
 THEN RAISE EXCEPTION 'Approved snapshot content mismatch' USING ERRCODE='40001';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
  WHERE o.bucket_id='agenda-artifacts' AND o.name=s.artifact_path AND o.version=s.presentation->>'storage_version'
   AND o.metadata->>'mimetype'='application/pdf' FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Pinned printable artifact unavailable' USING ERRCODE='23503';END IF;
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t AND e.payload->>'studio_root_id'=r ORDER BY e.record_id COLLATE "C" FOR SHARE;
 IF (SELECT count(*) FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t AND e.payload->>'studio_root_id'=r)<>1+jsonb_array_length(s.content->'items')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(s.content->'items') i
  LEFT JOIN public.convay_entity_records e ON e.entity_key='bms.agenda' AND e.tenant_id=t AND e.record_id=i->>'id'
  WHERE e.record_id IS NULL OR e.payload->>'approval_status' IS DISTINCT FROM 'Approved'
   OR e.payload->>'studio_root_id' IS DISTINCT FROM r OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text
   OR NULLIF(e.payload->>'archived_at','') IS NOT NULL OR convay_private.studio_hash_row(e.payload) IS DISTINCT FROM convay_private.studio_hash_row(i))
 THEN RAISE EXCEPTION 'Approved descendant tree changed' USING ERRCODE='23514';END IF;
 -- Publication and provider version must be verified, not inferred from a
 -- queued job or the latest Library version.
 IF (SELECT count(*) FROM convay_private.studio_attachment_link WHERE tenant_id=t AND root_id=r AND version_no=ver)
 <>jsonb_array_length(s.content->'links')+jsonb_array_length(s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Frozen attachment count mismatch' USING ERRCODE='23514';END IF;
 FOR x IN SELECT value FROM jsonb_array_elements((s.content->'links')||(s.content->'staged_attachments')) LOOP
  SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=t AND root_id=r AND version_no=ver AND link_id=(x->>'id')::uuid FOR SHARE;
  IF NOT FOUND OR l.item_id IS DISTINCT FROM x->>'agenda_id' OR l.sha256 IS DISTINCT FROM x->>'sha256' OR l.origin IS DISTINCT FROM x->>'origin'
  THEN RAISE EXCEPTION 'Frozen attachment identity changed' USING ERRCODE='23514';END IF;
  IF l.origin='staged' THEN
   SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t AND root_id=r AND upload_id=l.upload_id AND state='verified' FOR SHARE;
   IF NOT FOUND OR u.upload_id::text IS DISTINCT FROM x->>'upload_id' OR u.sha256 IS DISTINCT FROM l.sha256 OR NOT EXISTS(
    SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    WHERE o.bucket_id='agenda-staging' AND o.name=u.storage_path AND o.version=u.storage_version
    AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type FOR SHARE OF o,b)
   THEN RAISE EXCEPTION 'Staged pin unavailable' USING ERRCODE='23503';END IF;
   SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=t AND upload_id=l.upload_id AND root_id=r AND state='registered' FOR SHARE;
   IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records d JOIN public.convay_entity_records dv
    ON dv.entity_key='bms.docversions' AND dv.tenant_id=d.tenant_id AND dv.record_id=p.document_version_id AND dv.payload->>'document_id'=d.record_id
    JOIN public.convay_document_content c ON c.document_id=d.record_id AND c.version_id=dv.record_id AND c.content_type='original_file'
    JOIN storage.objects o ON o.bucket_id='convay-documents' AND o.name=c.storage_path
    JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    WHERE d.entity_key='bms.documents' AND d.tenant_id=t AND d.record_id=p.document_id
     AND d.payload->>'approval_status'='Approved' AND dv.payload->>'approval_status'='Approved'
     AND NULLIF(d.payload->>'archived_at','') IS NULL AND NULLIF(dv.payload->>'archived_at','') IS NULL
     AND dv.payload->>'checksum'=l.sha256 AND c.size=l.bytes AND c.mime_type=l.mime_type
     AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type AND NULLIF(o.version,'') IS NOT NULL FOR SHARE OF d,dv,c,o,b)
   THEN RAISE EXCEPTION 'Exact approved document publication incomplete' USING ERRCODE='23503';END IF;
  ELSE
   IF (l.document_id,l.document_version_id) IS DISTINCT FROM (x->>'document_id',x->>'document_version_id')
   OR NOT convay_private.studio_library_actor_allowed(t,a,l.document_id)
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records d JOIN public.convay_entity_records dv ON dv.entity_key='bms.docversions' AND dv.tenant_id=d.tenant_id
     AND dv.record_id=l.document_version_id AND dv.payload->>'document_id'=d.record_id
    JOIN public.convay_document_content c ON c.document_id=d.record_id AND c.version_id=dv.record_id AND c.content_type='original_file'
    JOIN storage.objects o ON o.bucket_id='convay-documents' AND o.name=c.storage_path JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
    WHERE d.entity_key='bms.documents' AND d.tenant_id=t AND d.record_id=l.document_id
     AND d.payload->>'approval_status'='Approved' AND dv.payload->>'approval_status'='Approved'
     AND NULLIF(d.payload->>'archived_at','') IS NULL AND NULLIF(dv.payload->>'archived_at','') IS NULL
     AND dv.payload->>'checksum'=l.sha256 AND c.storage_path=l.library_storage_path AND o.version=l.library_storage_version
     AND c.size=l.bytes AND c.mime_type=l.mime_type AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type FOR SHARE OF d,dv,c,o,b)
   THEN RAISE EXCEPTION 'Exact Library pin unavailable' USING ERRCODE='42501';END IF;
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records z WHERE z.entity_key='bms.meetingAgendaLinks' AND z.tenant_id=t
  AND z.payload->>'meeting_id'=mid AND z.payload->>'agenda_id'=r AND z.record_id<>p_link.record_id)
 THEN RAISE EXCEPTION 'Duplicate meeting agenda selection' USING ERRCODE='23505';END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_validate_meeting_pin(public.convay_entity_records) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false; review_token convay_private.studio_review_write_authority; archive_token convay_private.studio_archive_write_authority; revision_target bigint;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 -- Only the exact C15 path may introduce a Studio meeting link. All legacy
 -- link constraints, registry RLS and existing meeting guards remain active.
 IF TG_OP='INSERT' AND NEW.entity_key='bms.meetingAgendaLinks' AND
  (protected OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  PERFORM convay_private.studio_validate_meeting_pin(NEW);
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (OLD.entity_key='bms.meetingAgendaLinks' OR NEW.entity_key='bms.meetingAgendaLinks') AND
  (protected OR OLD.payload ? 'approved_version_no' OR OLD.payload ? 'approved_content_sha256' OR OLD.payload ? 'snapshot_sha256'
   OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  RAISE EXCEPTION 'Existing immutable Studio link cannot be rebound' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND OLD.entity_key='bms.meetingAgendaLinks' AND protected THEN
  -- Only the existing draft owner with a current edit grant may unlink an
  -- unsubmitted planning record. Published/live/closed pins remain immutable.
  IF a IS NULL OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'mtg_update')
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records m WHERE m.entity_key='bms.meetings'
    AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.payload->>'meeting_id'
    AND m.created_by=a AND m.payload->>'approval_status'='Draft' FOR SHARE)
  THEN RAISE EXCEPTION 'Frozen meeting link cannot be removed' USING ERRCODE='42501'; END IF;
  RETURN OLD;
 END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;

 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  revision_target:=convay_private.studio_revision_intent_target(OLD,NEW);
  IF revision_target IS NOT NULL THEN
   IF NEW.revision IS DISTINCT FROM revision_target THEN RAISE EXCEPTION 'Revision tracker did not record exact version advance' USING ERRCODE='40001'; END IF;
   DELETE FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.record_id=OLD.record_id;
   RETURN NEW;
  END IF;
 END IF;
 -- C12 never changes content or review decisions; consume a one-row intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_archive_write_authority m
  WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
  RETURNING * INTO archive_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['archived_at','archived_by','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['archived_at','archived_by','updated_at','updated_by'])
    OR OLD.payload->>'approval_status' NOT IN ('Approved','Rejected','Revision Requested')
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
    OR convay_private.studio_frozen_capacity(OLD.tenant_id,archive_token.root_id,archive_token.version_no,a) IS NULL
   THEN RAISE EXCEPTION 'Invalid exact archive authority' USING ERRCODE='42501'; END IF;
   RETURN NEW;
  END IF;
 END IF;
 -- Review authority is separate from the Phase 1 maker-only write intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.state_from=OLD.payload->>'approval_status' AND m.state_to=NEW.payload->>'approval_status'
   AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex') RETURNING * INTO review_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by'])
    OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=review_token.tenant_id AND v.root_id=review_token.root_id AND v.version_no=review_token.version_no AND v.state=review_token.state_from AND v.archived_at IS NULL)
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') THEN RAISE EXCEPTION 'Invalid exact review write authority' USING ERRCODE='42501'; END IF;
   IF review_token.state_from='Draft' THEN
    IF review_token.state_to<>'Pending Approval' OR OLD.created_by IS DISTINCT FROM a OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit') THEN RAISE EXCEPTION 'Invalid submission authority' USING ERRCODE='42501'; END IF;
   ELSE
    IF review_token.state_from NOT IN ('Pending Approval','Partially Approved') OR review_token.state_to NOT IN ('Partially Approved','Approved','Rejected','Revision Requested')
     OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
     OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=review_token.tenant_id AND r.root_id=review_token.root_id AND r.version_no=review_token.version_no AND r.user_id=a AND r.kind='to')
     OR convay_private.studio_frozen_capacity(review_token.tenant_id,review_token.root_id,review_token.version_no,a) IS NULL
     OR (review_token.state_to='Revision Requested' AND NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_review')) THEN RAISE EXCEPTION 'Invalid checker authority' USING ERRCODE='42501'; END IF;
   END IF;
   RETURN NEW;
  END IF;
 END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_registry_mutation() FROM PUBLIC,anon,authenticated,service_role;

-- C05 exact browser contract: the catalog contains only current authorized
-- approved versions with verified content. Bounded pages preserve exact IDs.
CREATE FUNCTION convay_private.studio_project_library_catalog(p_tenant uuid,p_query text,p_cursor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE page jsonb; items jsonb:='[]'; cursor_id text:=p_cursor; docs jsonb; vers jsonb; iterations int:=0; next_cursor text;
BEGIN
 LOOP
  page:=convay_private.studio_list_library(p_tenant,p_query,cursor_id);
  items:=items||(page->'items');next_cursor:=page->>'cursor';iterations:=iterations+1;
  -- Current React asks for a complete catalog using args={}. Explicit search
  -- and cursor callers get the original page contract. Never truncate silently.
  EXIT WHEN p_cursor IS NOT NULL OR p_query IS NOT NULL OR next_cursor IS NULL;
  IF iterations>=20 THEN RAISE EXCEPTION 'Library exceeds complete-catalog limit; use scoped pagination' USING ERRCODE='22023';END IF;
  IF next_cursor IS NOT DISTINCT FROM cursor_id THEN RAISE EXCEPTION 'Library cursor did not advance' USING ERRCODE='23514';END IF;
  cursor_id:=next_cursor;
 END LOOP;
 SELECT COALESCE(jsonb_agg(z.doc ORDER BY z.doc->>'id'),'[]') INTO docs FROM (
  SELECT DISTINCT jsonb_build_object('id',d.record_id,'doc_id',d.record_id,'doc_name',d.payload->>'doc_name',
   'file_name',d.payload->>'file_name','content_type','file','approval_status','Approved',
   'confidentiality',d.payload->>'confidentiality','workflow_status',d.payload->>'workflow_status','tenant_id',p_tenant) doc
  FROM jsonb_array_elements(items) i JOIN public.convay_entity_records d ON d.entity_key='bms.documents' AND d.tenant_id=p_tenant AND d.record_id=i->>'document_id'
 ) z;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',v.record_id,'version_id',v.record_id,'document_id',v.payload->>'document_id',
  'version_number',v.payload->'version_number','approval_status','Approved','checksum',i->>'sha256','file_name',i->>'file_name',
  'mime_type',i->>'mime_type','size',i->'bytes','has_content',true,'content_missing',false,'tenant_id',p_tenant)
 ORDER BY v.record_id),'[]') INTO vers FROM jsonb_array_elements(items) i
 JOIN public.convay_entity_records v ON v.entity_key='bms.docversions' AND v.tenant_id=p_tenant AND v.record_id=i->>'document_version_id';
 RETURN jsonb_build_object('items',items,'documents',docs,'versions',vers,'cursor',next_cursor);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_library_catalog(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_resolve_tenant_context(p_operation text,p_request jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); hint uuid; result uuid; candidates uuid[];
DECLARE requested_root text; ver int; req uuid; orig_op text;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.user_id=actor AND p.account_status='active') THEN
  RAISE EXCEPTION 'Active authenticated account required' USING ERRCODE='42501';
 END IF;
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR p_operation IS NULL THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 IF p_request ? 'tenant_id' AND p_request->'tenant_id'<>'null'::jsonb THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
   RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023';
  END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 IF p_request->>'root_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
   OR (p_request->>'version_no' IS NULL AND p_operation NOT IN ('draft_read','attachment_list_library'))
   OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$')) THEN
   RAISE EXCEPTION 'Exact root and version required' USING ERRCODE='22023';
  END IF;
  requested_root:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
  SELECT array_agg(v.tenant_id) INTO candidates FROM convay_private.studio_versions v
   WHERE v.root_id=requested_root AND v.created_by=actor AND (hint IS NULL OR v.tenant_id=hint)
   AND (v.version_no=ver OR (ver IS NULL AND p_operation IN ('draft_read','attachment_list_library') AND v.state='Draft' AND v.archived_at IS NULL))
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(v.tenant_id,actor,'agd_submit');
 ELSE
  SELECT array_agg(m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
   WHERE m.user_id=actor AND (hint IS NULL OR m.tenant_id=hint)
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_view')
   AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_submit');
  -- Before root assignment, an exact result lookup can resolve an unambiguous
  -- original receipt for the current actor. It never selects another user's scope.
  IF cardinality(candidates)>1 AND p_operation='result'
   AND p_request->>'request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   AND p_request->'args'->>'expected_operation'='setup_create'
   AND p_request->'args'->>'lookup_request_id'=p_request->>'request_id' THEN
   req:=(p_request->>'request_id')::uuid;orig_op:='setup_create';
   SELECT array_agg(r.tenant_id) INTO candidates FROM convay_private.studio_requests r
    WHERE r.tenant_id=ANY(candidates) AND r.actor_id=actor AND r.operation=orig_op AND r.request_id=req;
  END IF;
 END IF;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company context required' USING ERRCODE='42501'; END IF;
 result:=candidates[1];
 PERFORM convay_private.studio_require_maker(result);
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_dispatch_phase1_internal(p_tenant uuid,p_operation text,p_request jsonb,p_trusted_transfer boolean,p_storage_version text,p_stored_bytes bytea,p_office_proof jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid; req uuid; root text; ver int; exp jsonb; a jsonb; d jsonb; prior jsonb; v convay_private.studio_versions; op text:=p_operation; keys text[]; err text; code text; msg text; mutation boolean; original_op text;
BEGIN
 actor:=convay_private.studio_require_maker(p_tenant);
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','args','tenant_id'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid request envelope' USING ERRCODE='22023'; END IF;
 -- A tenant hint never grants authority; match only the already validated server scope.
 IF p_request ? 'tenant_id' AND p_request->'tenant_id' <> 'null'::jsonb
 AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Tenant context mismatch' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;a:=p_request->'args';root:=p_request->>'root_id';exp:=NULLIF(p_request->'expected_revision','null'::jsonb);
 IF root IS NOT NULL AND (jsonb_typeof(p_request->'root_id')<>'string' OR length(root) NOT BETWEEN 1 AND 180 OR root<>btrim(root)) THEN RAISE EXCEPTION 'Invalid root identity' USING ERRCODE='22023'; END IF;
 IF p_request->>'version_no' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'version_no')<>'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'Invalid version identity' USING ERRCODE='22023'; END IF;
  ver:=(p_request->>'version_no')::int;
 END IF;
 IF op IS NULL THEN RAISE EXCEPTION 'Operation required' USING ERRCODE='22023'; END IF;
 mutation:=op IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm');
 keys:=CASE op
 WHEN 'capabilities' THEN ARRAY[]::text[]
 WHEN 'result' THEN ARRAY['lookup_request_id','expected_operation','expected_version_no']
 WHEN 'setup_create' THEN ARRAY['title','to_user_ids','cc_user_ids']
 WHEN 'setup_update' THEN ARRAY['title','to_user_ids','cc_user_ids']
 WHEN 'draft_read' THEN ARRAY[]::text[]
 WHEN 'draft_list' THEN ARRAY['query','limit','offset']
 WHEN 'draft_save_batch' THEN ARRAY['items','cover']
 WHEN 'item_mutate' THEN ARRAY['action','source_id','target_parent_id','target_order','title','revisions']
 WHEN 'recipients_search' THEN ARRAY['query','body_id','confidentiality','kind','cursor']
 WHEN 'attachment_list_library' THEN ARRAY['query','cursor']
 WHEN 'attachment_reserve' THEN ARRAY['item_id','file_name','mime_type','bytes','sha256']
 WHEN 'attachment_complete' THEN ARRAY['item_id','upload_id','file_name','mime_type','bytes','sha256','storage_path']
 WHEN 'attachment_link' THEN ARRAY['item_id','origin','upload_id','document_id','document_version_id','link_id','linked_at','linked_by','is_primary','display_order','invalidate_template_confirmed']
 WHEN 'attachment_unlink' THEN ARRAY['item_id','link_id','origin','upload_id','document_id','document_version_id','invalidate_template_confirmed']
 WHEN 'attachment_read' THEN ARRAY['item_id','link_id','upload_id']
 WHEN 'template_confirm' THEN ARRAY['template_key','template_revision','content_sha256']
 ELSE NULL END;
 IF keys IS NULL THEN RAISE EXCEPTION 'Operation outside Phase 1' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(a) k WHERE NOT(k=ANY(keys))) THEN RAISE EXCEPTION 'Unknown operation argument' USING ERRCODE='22023'; END IF;
 -- C05: accept the existing React metadata hints without making them
 -- authority. Keep p_request untouched for exact immutable receipt hashing.
 IF op IN ('attachment_link','attachment_unlink') THEN
  IF a ? 'invalidate_template_confirmed' AND a->'invalidate_template_confirmed' IS DISTINCT FROM 'true'::jsonb THEN
   RAISE EXCEPTION 'Template confirmation must be invalidated' USING ERRCODE='22023';END IF;
  IF op='attachment_link' THEN
   IF (a ? 'link_id' AND (jsonb_typeof(a->'link_id') IS DISTINCT FROM 'string' OR length(a->>'link_id') NOT BETWEEN 1 AND 180))
    OR (a ? 'linked_at' AND jsonb_typeof(a->'linked_at') IS DISTINCT FROM 'string')
    OR (a ? 'linked_by' AND jsonb_typeof(a->'linked_by') IS DISTINCT FROM 'string')
    OR (a ? 'is_primary' AND jsonb_typeof(a->'is_primary') IS DISTINCT FROM 'boolean')
    OR (a ? 'display_order' AND (jsonb_typeof(a->'display_order') IS DISTINCT FROM 'number' OR a->>'display_order' !~ '^[1-9][0-9]{0,8}$'))
   THEN RAISE EXCEPTION 'Invalid display-only link metadata' USING ERRCODE='22023';END IF;
   IF NOT (a ? 'origin') AND a ? 'upload_id' THEN a:=a||jsonb_build_object('origin','staged');END IF;
  END IF;
 END IF;
 -- Evidence is an internal argument, never accepted inside the wire envelope.
 IF p_trusted_transfer IS NOT TRUE AND (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='42501';
 END IF;
 IF (p_storage_version IS NOT NULL OR p_stored_bytes IS NOT NULL OR p_office_proof IS NOT NULL) AND NOT (op='attachment_complete' OR (op='attachment_link' AND a->>'origin'='library')) THEN
  RAISE EXCEPTION 'Unexpected private transfer evidence' USING ERRCODE='22023';
 END IF;
 IF op='result' THEN
  original_op:=a->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('setup_create','setup_update','draft_save_batch','item_mutate','attachment_reserve','attachment_complete','attachment_link','attachment_unlink','template_confirm')
  OR a->>'lookup_request_id' IS DISTINCT FROM req::text OR exp IS NOT NULL
  OR ((root IS NULL OR ver IS NULL) AND NOT(original_op='setup_create' AND root IS NULL AND ver IS NULL)) THEN RAISE EXCEPTION 'Exact original request scope required' USING ERRCODE='22023'; END IF;
  IF a ? 'expected_version_no' AND (jsonb_typeof(a->'expected_version_no') IS DISTINCT FROM 'number' OR a->>'expected_version_no' IS DISTINCT FROM ver::text) THEN RAISE EXCEPTION 'Lookup version mismatch' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_lookup_receipt(p_tenant,original_op,req,root,ver);
  IF d->>'code'='UNKNOWN_COMMIT' THEN RETURN d||jsonb_build_object('operation',original_op,'root_id',root,'version_no',ver,'tenant_id',p_tenant,'actor_id',actor,'outcome','unknown','status','unknown'); END IF;
  -- Preserve stored receipt and business state; expose explicit terminal lookup status only on the read adapter.
  IF d->'ok'='true'::jsonb AND d->'committed'='true'::jsonb AND d->>'outcome'='committed' AND d->>'status'='Draft' THEN
   RETURN d||jsonb_build_object('status','committed','draft_status',d->'status');
  END IF;
  -- A definitive rejection must be identical to the original stored failure.
  -- Never turn malformed or unresolved evidence into a terminal outcome.
  RETURN d;
 END IF;
 IF op IN ('capabilities','setup_create') THEN
  IF root IS NOT NULL OR ver IS NOT NULL OR exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected create or capability scope' USING ERRCODE='22023'; END IF;
 ELSIF op IN ('recipients_search','attachment_list_library','draft_list') AND root IS NULL AND ver IS NULL THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
 ELSE
  -- The current React client uses a null version for a fresh working-draft read.
  -- Resolve only the unique active draft owned by this authorized actor. No
  -- historical/latest fallback and no relaxation of mutation/receipt scope.
  IF op IN ('draft_read','attachment_list_library') AND root IS NOT NULL AND ver IS NULL THEN
   SELECT min(version_no) INTO ver FROM convay_private.studio_versions
    WHERE tenant_id=p_tenant AND root_id=root AND created_by=actor AND state='Draft' AND archived_at IS NULL
    HAVING count(*)=1;
   IF ver IS NULL THEN RAISE EXCEPTION 'Draft not available' USING ERRCODE='42501'; END IF;
  END IF;
  IF root IS NULL OR ver IS NULL THEN RAISE EXCEPTION 'Exact draft scope required' USING ERRCODE='22023'; END IF;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
 END IF;
 IF NOT mutation THEN
  IF exp IS NOT NULL THEN RAISE EXCEPTION 'Unexpected read revision' USING ERRCODE='22023'; END IF;
  CASE op
   WHEN 'capabilities' THEN d:=jsonb_build_object('enabled',false,'operations','[]'::jsonb,'reason','Candidate not activated');
   WHEN 'draft_read' THEN d:=convay_private.studio_read_draft(p_tenant,root,ver);
   WHEN 'draft_list' THEN d:=convay_private.studio_list_active_drafts(p_tenant,a);
   WHEN 'recipients_search' THEN d:=convay_private.studio_search_recipients(p_tenant,a->>'body_id',a->>'confidentiality',a->>'kind',a->>'query',NULLIF(a->>'cursor','')::uuid);
   WHEN 'attachment_list_library' THEN d:=convay_private.studio_project_library_catalog(p_tenant,a->>'query',a->>'cursor');
   WHEN 'attachment_read' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    IF a ? 'upload_id' AND NOT (a ? 'item_id' OR a ? 'link_id') THEN
     SELECT jsonb_build_object('item_id',x.item_id,'link_id',x.link_id) INTO d FROM convay_private.studio_attachment_link x
     WHERE x.tenant_id=p_tenant AND x.root_id=root AND x.version_no=ver AND x.origin='staged' AND x.upload_id=(a->>'upload_id')::uuid
     ORDER BY x.link_id LIMIT 1;
     IF d IS NULL THEN RAISE EXCEPTION 'Exact staged attachment unavailable' USING ERRCODE='42501';END IF;
     a:=d;
    ELSIF a ? 'upload_id' OR NOT (a ? 'item_id' AND a ? 'link_id') THEN RAISE EXCEPTION 'Exact attachment pin required' USING ERRCODE='22023';END IF;
    d:=convay_private.studio_attachment_object(p_tenant,root,ver,a->>'item_id',(a->>'link_id')::uuid)||jsonb_build_object('item_id',a->>'item_id','link_id',a->>'link_id');
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  RETURN jsonb_build_object('ok',true,'tenant_id',p_tenant,'actor_id',actor,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'status',v.state,'server_time',statement_timestamp(),'data',d);
 END IF;
 IF op<>'setup_create' THEN PERFORM convay_private.studio_parse_revision(exp); END IF;
 prior:=convay_private.studio_request_replay(p_tenant,op,req,p_request,root,ver);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 BEGIN
  IF op<>'setup_create' THEN v:=convay_private.studio_lock_draft(p_tenant,root,ver,exp); END IF;
  CASE op
   WHEN 'setup_create' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_create_draft(p_tenant,a->>'title',a->'to_user_ids',a->'cc_user_ids');root:=d->'root'->>'id';ver:=1;
   WHEN 'setup_update' THEN
    IF jsonb_typeof(a->'title') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Title required' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_setup_update(p_tenant,root,ver,exp,a->>'title',a->'to_user_ids',a->'cc_user_ids');
   WHEN 'draft_save_batch' THEN d:=convay_private.studio_save_batch(p_tenant,root,ver,exp,a->'items',a->'cover');
   WHEN 'item_mutate' THEN d:=convay_private.studio_apply_hierarchy(p_tenant,root,ver,exp,a);
   WHEN 'attachment_unlink' THEN
    IF NOT EXISTS(SELECT 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=root AND l.version_no=ver
     AND l.item_id=a->>'item_id' AND l.link_id=(a->>'link_id')::uuid
     AND (NOT a ? 'origin' OR a->>'origin'=l.origin) AND (NOT a ? 'upload_id' OR a->>'upload_id'=l.upload_id::text)
     AND (NOT a ? 'document_id' OR a->>'document_id'=l.document_id)
     AND (NOT a ? 'document_version_id' OR a->>'document_version_id'=l.document_version_id))
    THEN RAISE EXCEPTION 'Exact attachment unlink scope mismatch' USING ERRCODE='42501';END IF;
    d:=convay_private.studio_unlink_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'link_id')::uuid);
   WHEN 'attachment_reserve' THEN
    IF p_trusted_transfer IS NOT TRUE THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    IF jsonb_typeof(a->'bytes') IS DISTINCT FROM 'number' OR a->>'bytes' !~ '^[1-9][0-9]{0,7}$' THEN RAISE EXCEPTION 'Invalid attachment size' USING ERRCODE='22023'; END IF;
    -- Store only the reservation identity, not the provider path or bearer token.
    d:=convay_private.studio_reserve_attachment(p_tenant,root,ver,exp,a->>'item_id',a->>'file_name',a->>'mime_type',(a->>'bytes')::bigint,a->>'sha256')-'storage_path';
   WHEN 'attachment_complete' THEN
    IF p_trusted_transfer IS NOT TRUE OR p_storage_version IS NULL OR p_stored_bytes IS NULL THEN RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503'; END IF;
    -- Optional wire metadata is a correlation check, never evidence of provider content.
    IF (a ? 'file_name' OR a ? 'mime_type' OR a ? 'bytes' OR a ? 'sha256' OR a ? 'storage_path') AND NOT EXISTS(
     SELECT 1 FROM convay_private.studio_uploads u WHERE u.tenant_id=p_tenant AND u.root_id=root AND u.version_no=ver AND u.upload_id=(a->>'upload_id')::uuid AND u.reserved_item_id=a->>'item_id' AND u.creator_id=actor
     AND (NOT a ? 'file_name' OR a->>'file_name'=u.file_name)
     AND (NOT a ? 'mime_type' OR a->>'mime_type'=u.mime_type)
     AND (NOT a ? 'bytes' OR (jsonb_typeof(a->'bytes')='number' AND a->>'bytes'=u.bytes::text))
     AND (NOT a ? 'sha256' OR a->>'sha256'=u.sha256)
     AND (NOT a ? 'storage_path' OR a->>'storage_path' IN ('',u.storage_path))
     ) THEN RAISE EXCEPTION 'Reservation metadata mismatch' USING ERRCODE='23514'; END IF;
    d:=convay_private.studio_complete_stored_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid,p_storage_version,p_stored_bytes,p_office_proof);
   WHEN 'attachment_link' THEN
    IF a->>'origin'='staged' AND NOT (a ? 'document_id' OR a ? 'document_version_id') THEN
     d:=convay_private.studio_link_staged_attachment(p_tenant,root,ver,exp,a->>'item_id',(a->>'upload_id')::uuid);
    ELSIF a->>'origin'='library' AND NOT a ? 'upload_id' AND p_trusted_transfer IS TRUE AND p_storage_version IS NOT NULL AND p_stored_bytes IS NOT NULL THEN
     d:=convay_private.studio_link_library_stored(p_tenant,root,ver,exp,a->>'item_id',a->>'document_id',a->>'document_version_id',p_storage_version,p_stored_bytes,p_office_proof);
    ELSE RAISE EXCEPTION 'Certified Library byte transport required' USING ERRCODE='23503'; END IF;
   WHEN 'template_confirm' THEN
    IF jsonb_typeof(a->'template_revision') IS DISTINCT FROM 'number' OR a->>'template_revision' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'Invalid template revision' USING ERRCODE='22023'; END IF;
    d:=convay_private.studio_confirm_template(p_tenant,root,ver,exp,a->>'template_key',1,a->>'content_sha256');
   ELSE RAISE EXCEPTION 'Certified private transfer not enabled' USING ERRCODE='23503';
  END CASE;
  v:=convay_private.studio_lock_draft(p_tenant,root,ver,NULL);
  RETURN convay_private.studio_store_receipt(p_tenant,op,req,p_request,root,ver,v.revision,d);
 EXCEPTION WHEN SQLSTATE '22023' OR SQLSTATE '22P02' OR SQLSTATE '40001' OR SQLSTATE '23503' OR SQLSTATE '23514' OR SQLSTATE '23505' OR SQLSTATE '42501' THEN
  GET STACKED DIAGNOSTICS err=RETURNED_SQLSTATE;
  IF op='setup_create' THEN root:=NULL;ver:=NULL;v:=NULL; END IF;
  code:=CASE err WHEN '40001' THEN 'CONFLICT' WHEN '23503' THEN 'DEPENDENCY_UNAVAILABLE' WHEN '42501' THEN 'FORBIDDEN' WHEN '23514' THEN 'INVALID_STATE' WHEN '23505' THEN 'CONFLICT' ELSE 'VALIDATION' END;
  msg:=CASE code WHEN 'CONFLICT' THEN 'Draft revision conflict' WHEN 'DEPENDENCY_UNAVAILABLE' THEN 'Required dependency unavailable' WHEN 'FORBIDDEN' THEN 'Operation not permitted' WHEN 'INVALID_STATE' THEN 'Operation is not valid for the current draft state' ELSE 'Invalid operation input' END;
  d:=jsonb_build_object('ok',false,'committed',false,'request_id',req,'operation',op,'root_id',root,'version_no',ver,'revision',v.revision::text,'tenant_id',p_tenant,'actor_id',actor,'code',code,'message',msg,'status','rejected','retryable',code IN ('CONFLICT','DEPENDENCY_UNAVAILABLE'),'outcome','definitive_noncommit','server_time',statement_timestamp());
  INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result)
  VALUES(p_tenant,actor,op,req,root,ver,encode(sha256(convert_to(p_request::text,'UTF8')),'hex'),d);
  RETURN d;
 END;
END $$;

REVOKE ALL ON FUNCTION convay_private.studio_resolve_tenant_context(text,jsonb),convay_private.studio_dispatch_phase1_internal(uuid,text,jsonb,boolean,text,bytea,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- C05 trusted byte verification. Service-only RPC, invoked by the Edge API
-- after validating the caller's actual bearer with GoTrue. No browser grant.
-- The original request envelope is retained for exact idempotency.
CREATE FUNCTION public.convay_agenda_transfer_verified_operation(
 p_actor uuid,p_operation text,p_request jsonb,p_stage text,
 p_storage_version text DEFAULT NULL,p_bytes_b64 text DEFAULT NULL,p_office_proof jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_sub text:=current_setting('request.jwt.claim.sub',true); old_claims text:=current_setting('request.jwt.claims',true);
 t uuid; r text; ver int; req uuid; args jsonb; prior jsonb; result jsonb; actor uuid;
BEGIN
 IF p_actor IS NULL OR p_operation IS NULL OR p_operation NOT IN ('attachment_complete','attachment_link')
 OR p_stage IS NULL OR p_stage NOT IN ('resolve','commit') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
 OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 THEN RAISE EXCEPTION 'Invalid trusted verification request' USING ERRCODE='22023';END IF;
 args:=p_request->'args';r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;
 IF p_operation='attachment_link' AND (args->>'origin' IS DISTINCT FROM 'library' OR args ? 'upload_id'
  OR NULLIF(args->>'document_id','') IS NULL OR NULLIF(args->>'document_version_id','') IS NULL)
 OR p_operation='attachment_complete' AND (args->>'upload_id' IS NULL OR args->>'upload_id' !~* '^[0-9a-f-]{36}$')
 OR jsonb_typeof(args->'item_id') IS DISTINCT FROM 'string' OR length(args->>'item_id') NOT BETWEEN 1 AND 180
 THEN RAISE EXCEPTION 'Exact verified attachment operation required' USING ERRCODE='22023';END IF;
 IF p_stage='resolve' AND (p_storage_version IS NOT NULL OR p_bytes_b64 IS NOT NULL OR p_office_proof IS NOT NULL)
 OR p_stage='commit' AND (p_storage_version IS NULL OR length(p_storage_version) NOT BETWEEN 1 AND 180 OR p_bytes_b64 IS NULL
  OR length(p_bytes_b64) NOT BETWEEN 4 AND 20971520 OR p_bytes_b64 !~ '^[A-Za-z0-9+/]+={0,2}$' OR length(p_bytes_b64)%4<>0)
 THEN RAISE EXCEPTION 'Invalid trusted provider evidence' USING ERRCODE='22023';END IF;
 PERFORM convay_private.studio_parse_revision(p_request->'expected_revision');
 -- Only the service-role grant can reach this adapter. Scope the effective
 -- principal to the verified user for existing actor-based SQL checks. Restore
 -- the request GUCs before returning; exceptions rollback the local changes.
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated')::text,true);
 actor:=auth.uid();
 IF actor IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Verified actor context unavailable' USING ERRCODE='42501';END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 -- Original receipts are readable with current authorization even if paused.
 prior:=convay_private.studio_request_replay(t,p_operation,req,p_request,r,ver);
 IF prior IS NOT NULL THEN
  result:=jsonb_build_object('receipt',CASE WHEN prior->'ok'='true'::jsonb AND prior->'committed'='true'::jsonb AND prior->>'outcome'='committed' AND prior->>'status'='Draft'
    THEN prior||jsonb_build_object('status','committed','draft_status','Draft') ELSE prior END);
 ELSE
  IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
   THEN RAISE EXCEPTION 'Verified attachment transfer is not activated' USING ERRCODE='42501';END IF;
  IF p_stage='resolve' THEN
   result:=jsonb_build_object('claim',convay_private.studio_resolve_verification_object(t,r,ver,p_request->'expected_revision',args->>'item_id',
    CASE WHEN p_operation='attachment_complete' THEN (args->>'upload_id')::uuid END,
    CASE WHEN p_operation='attachment_link' THEN args->>'document_id' END,
    CASE WHEN p_operation='attachment_link' THEN args->>'document_version_id' END));
  ELSE
   prior:=convay_private.studio_dispatch_phase1_transfer(t,p_operation,p_request,p_storage_version,decode(p_bytes_b64,'base64'),p_office_proof);
   result:=jsonb_build_object('receipt',CASE WHEN prior->'ok'='true'::jsonb AND prior->'committed'='true'::jsonb AND prior->>'outcome'='committed' AND prior->>'status'='Draft'
    THEN prior||jsonb_build_object('status','committed','draft_status','Draft') ELSE prior END);
  END IF;
 END IF;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_transfer_verified_operation(uuid,text,jsonb,text,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_transfer_verified_operation(uuid,text,jsonb,text,text,text,jsonb) TO service_role;

-- C05 candidate browser entry. The provider URL is server-controlled and
-- disabled by default. No actual origin, bucket or tenant is provisioned.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN private_transfer_origin text
 CHECK(private_transfer_origin IS NULL OR private_transfer_origin ~ '^https://[a-z0-9-]+[.]supabase[.]co$'),
 ADD COLUMN c05_browser_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION convay_private.studio_transfer_origin() RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT private_transfer_origin FROM convay_private.studio_runtime_contract WHERE singleton
$$;
CREATE FUNCTION convay_private.studio_c05_browser_enabled(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.studio_tenant_enabled(p_tenant) AND EXISTS(
 SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled AND c05_browser_enabled AND private_transfer_origin IS NOT NULL)
 AND EXISTS(SELECT 1 FROM storage.buckets WHERE id='agenda-staging' AND NOT public AND file_size_limit=15728640)
$$;
REVOKE ALL ON FUNCTION convay_private.studio_transfer_origin(),convay_private.studio_c05_browser_enabled(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Recovery capabilities are distinct from single-use write capabilities.
-- They can only read and compare the already stored object, never overwrite.
CREATE TABLE convay_private.studio_upload_recovery_tickets (
 ticket_hash text PRIMARY KEY CHECK(ticket_hash ~ '^[0-9a-f]{64}$'),
 tenant_id uuid NOT NULL, root_id text NOT NULL, version_no integer NOT NULL,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 upload_id uuid NOT NULL, storage_version text NOT NULL CHECK(storage_version<>''),
 expires_at timestamptz NOT NULL,
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT
);
ALTER TABLE convay_private.studio_upload_recovery_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_upload_recovery_tickets FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX studio_recovery_expiry_idx ON convay_private.studio_upload_recovery_tickets(expires_at);

CREATE FUNCTION convay_private.studio_claim_upload_recovery(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t convay_private.studio_upload_recovery_tickets; u convay_private.studio_uploads; v convay_private.studio_versions; r public.convay_entity_records;
BEGIN
 IF p_method IS DISTINCT FROM 'PUT' OR p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO t FROM convay_private.studio_upload_recovery_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF NOT FOUND OR t.expires_at<=clock_timestamp() OR NOT convay_private.studio_c05_browser_enabled(t.tenant_id) THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO r FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t.tenant_id AND record_id=t.root_id FOR UPDATE;
 IF NOT FOUND OR r.created_by IS DISTINCT FROM t.actor_id OR r.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR r.payload->>'studio_version_no' IS DISTINCT FROM t.version_no::text OR NULLIF(r.payload->>'archived_at','') IS NOT NULL THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM t.actor_id OR v.state<>'Draft' OR v.archived_at IS NOT NULL OR v.revision<>r.revision
 OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_view')
 OR NOT convay_private.studio_user_has_grant(t.tenant_id,t.actor_id,'agd_submit') THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=t.tenant_id AND root_id=t.root_id AND version_no=t.version_no AND upload_id=t.upload_id AND creator_id=t.actor_id AND state IN ('reserved','verified') FOR SHARE;
 IF NOT FOUND OR (u.state='verified' AND u.storage_version IS DISTINCT FROM t.storage_version)
 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=t.tenant_id AND e.record_id=u.reserved_item_id AND e.created_by=t.actor_id AND e.payload->>'studio_root_id'=t.root_id AND e.payload->>'studio_version_no'=t.version_no::text AND e.payload->>'approval_status'='Draft' AND NULLIF(e.payload->>'archived_at','') IS NULL)
 OR NOT EXISTS(SELECT 1 FROM storage.objects x WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.version=t.storage_version AND x.metadata->>'size'=u.bytes::text AND x.metadata->>'mimetype'=u.mime_type)
 OR t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501';END IF;
 RETURN jsonb_build_object('kind','verify','tenant_id',t.tenant_id,'actor_id',t.actor_id,'root_id',t.root_id,'version_no',t.version_no,'item_id',u.reserved_item_id,'upload_id',u.upload_id,'file_name',u.file_name,'bucket','agenda-staging','storage_path',u.storage_path,'storage_version',t.storage_version,'bytes',u.bytes,'mime_type',u.mime_type,'sha256',u.sha256,'expires_at',t.expires_at);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_claim_upload_recovery(text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_issue_upload_or_recovery(p_tenant uuid,p_root text,p_version int,p_item text,p_upload uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); u convay_private.studio_uploads; tree jsonb; ver text; raw text; expiry timestamptz;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 PERFORM convay_private.studio_require_item(tree,p_item);
 SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND upload_id=p_upload AND creator_id=a AND reserved_item_id=p_item AND state IN ('reserved','verified') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Upload unavailable' USING ERRCODE='42501';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='agenda-staging' AND name=u.storage_path) THEN
  RETURN convay_private.studio_issue_transfer_ticket(p_tenant,p_root,p_version,p_item,'upload',p_upload,NULL);
 END IF;
 SELECT x.version INTO ver FROM storage.objects x WHERE x.bucket_id='agenda-staging' AND x.name=u.storage_path AND x.metadata->>'size'=u.bytes::text AND x.metadata->>'mimetype'=u.mime_type FOR SHARE;
 IF NULLIF(ver,'') IS NULL OR (u.state='verified' AND u.storage_version IS DISTINCT FROM ver) THEN RAISE EXCEPTION 'Stored object mismatch' USING ERRCODE='42501';END IF;
 raw:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');expiry:=clock_timestamp()+interval '5 minutes';
 INSERT INTO convay_private.studio_upload_recovery_tickets VALUES(encode(sha256(convert_to(raw,'UTF8')),'hex'),p_tenant,p_root,p_version,a,p_upload,ver,expiry);
 RETURN jsonb_build_object('token',raw,'expires_at',expiry,'method','PUT');
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_issue_upload_or_recovery(uuid,text,int,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_c05_browser_entry(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); o jsonb; data jsonb; args jsonb:=p_request->'args'; ticket jsonb; r text; ver int; u convay_private.studio_uploads; origin text;
BEGIN
 IF NOT convay_private.studio_c05_browser_enabled(p_tenant) THEN RAISE EXCEPTION 'C05 transport unavailable' USING ERRCODE='23503';END IF;
 origin:=convay_private.studio_transfer_origin();
 IF p_operation='attachment_complete' OR (p_operation='attachment_link' AND args->>'origin'='library') THEN
  -- Raw browser RPC cannot submit byte or Office verification evidence.
  RAISE EXCEPTION 'Authenticated verified-byte Edge route required' USING ERRCODE='23503';
 END IF;
 IF p_operation='result' THEN
  IF args->>'expected_operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Reservation receipt required' USING ERRCODE='22023';END IF;
  o:=convay_private.studio_dispatch_phase1(p_tenant,p_operation,p_request);
 ELSIF p_operation IN ('attachment_reserve','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  o:=convay_private.studio_dispatch_phase1_transfer(p_tenant,p_operation,p_request,NULL,NULL,NULL);
 ELSE RAISE EXCEPTION 'Unsupported C05 browser operation' USING ERRCODE='22023';END IF;
 IF o->'ok' IS DISTINCT FROM 'true'::jsonb THEN RETURN o;END IF;
 r:=o->>'root_id';ver:=(o->>'version_no')::int;data:=o->'data';
 IF p_operation IN ('attachment_reserve','result') THEN
  IF o->'committed' IS DISTINCT FROM 'true'::jsonb OR o->>'operation' IS DISTINCT FROM 'attachment_reserve' THEN RAISE EXCEPTION 'Invalid reservation receipt' USING ERRCODE='23514';END IF;
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND upload_id=(data->>'upload_id')::uuid AND creator_id=a FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation unavailable' USING ERRCODE='42501';END IF;
  -- Expired tickets are replaced, never persisted in the immutable receipt.
  ticket:=convay_private.studio_issue_upload_or_recovery(p_tenant,r,ver,u.reserved_item_id,u.upload_id);
  data:=data||jsonb_build_object('upload_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at');
 ELSIF p_operation='attachment_read' THEN
  ticket:=convay_private.studio_issue_transfer_ticket(p_tenant,r,ver,data->>'item_id','download',NULL,(data->>'link_id')::uuid);
  -- No provider metadata or bearer credential in audit rows.
  data:=jsonb_build_object('download_url',origin||'/functions/v1/convay-agenda-transfer?ticket='||(ticket->>'token'),'expires_at',ticket->'expires_at','link_id',data->'link_id');
 END IF;
 RETURN o||jsonb_build_object('data',data);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_c05_browser_entry(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- These phase flags remain false until the missing certified send/storage and
  -- consumer integration exists. Operation names never confer action authority.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false);
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.convay_agenda_transfer_claim(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET')
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_upload_recovery_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')) THEN
  RETURN convay_private.studio_claim_upload_recovery(p_token,p_method);
 END IF;
 SELECT x.tenant_id INTO t FROM convay_private.studio_transfer_tickets x
 WHERE x.ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF t IS NULL OR NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 q:=convay_private.studio_claim_transfer_ticket(p_token,p_method);
 IF q->>'tenant_id' IS DISTINCT FROM t::text OR NOT convay_private.studio_tenant_enabled(t)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 RETURN q;
END $$;

-- C14: deliver new in-app notifications inside the same business transaction.
-- Failed delivery retains the original outbox row for bounded service retry.
-- No new public inbox or permission; the existing owner-only inbox remains.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_notification_delivery_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION convay_private.studio_deliver_new_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t uuid;
BEGIN
 SELECT tenant_id INTO STRICT t FROM convay_private.studio_events WHERE event_id=NEW.event_id;
 IF convay_private.studio_tenant_enabled(t) AND EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_notification_delivery_enabled) THEN
  BEGIN
   PERFORM convay_private.studio_deliver_round_notification(NEW.event_id,NEW.recipient_id);
  EXCEPTION WHEN OTHERS THEN
   UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,next_attempt_at=statement_timestamp()+interval '1 minute'
   WHERE event_id=NEW.event_id AND recipient_id=NEW.recipient_id AND channel='in_app' AND state<>'sent' AND suppressed_at IS NULL;
  END;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_deliver_new_notification() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_notification_deliver_after_insert AFTER INSERT ON convay_private.studio_notification_outbox
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_deliver_new_notification();

-- Bounded recovery only for the trusted service, with tenant activation and
-- current recipient permissions checked independently for each delivery.
CREATE FUNCTION public.convay_agenda_notification_retry(p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q record; o jsonb; sent int:=0; retries int:=0; suppressed int:=0; attempted int:=0;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid retry limit' USING ERRCODE='22023';END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_notification_delivery_enabled) THEN RAISE EXCEPTION 'Notification delivery not activated' USING ERRCODE='42501';END IF;
 FOR q IN SELECT n.event_id,n.recipient_id FROM convay_private.studio_notification_outbox n JOIN convay_private.studio_events e USING(event_id)
  WHERE n.channel='in_app' AND n.state IN ('queued','retry') AND n.suppressed_at IS NULL AND n.next_attempt_at<=statement_timestamp() AND convay_private.studio_tenant_enabled(e.tenant_id)
  ORDER BY n.next_attempt_at,n.event_id,n.recipient_id LIMIT p_limit FOR UPDATE OF n SKIP LOCKED
 LOOP
  attempted:=attempted+1;
  BEGIN
   o:=convay_private.studio_deliver_round_notification(q.event_id,q.recipient_id);
   CASE o->>'state' WHEN 'sent' THEN sent:=sent+1;WHEN 'suppressed' THEN suppressed:=suppressed+1;WHEN 'retry' THEN retries:=retries+1;ELSE RAISE EXCEPTION 'Invalid result' USING ERRCODE='23514';END CASE;
  EXCEPTION WHEN OTHERS THEN
   UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,next_attempt_at=statement_timestamp()+make_interval(secs=>least(3600,60*power(2,least(attempt,6))::int))
   WHERE event_id=q.event_id AND recipient_id=q.recipient_id AND channel='in_app' AND state<>'sent' AND suppressed_at IS NULL;
   retries:=retries+1;
  END;
 END LOOP;
 RETURN jsonb_build_object('attempted',attempted,'sent',sent,'retry',retries,'suppressed',suppressed);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_notification_retry(int) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_notification_retry(int) TO service_role;

-- C05 frozen attachments: exact version, immutable pin and current participant.
-- Existing draft tickets retain their original semantics and cannot turn into
-- frozen tickets. No public bucket, new role or implicit latest-version lookup.
ALTER TABLE convay_private.studio_transfer_tickets ADD COLUMN frozen_read boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT studio_frozen_ticket_read_only CHECK(NOT frozen_read OR kind='download');

CREATE FUNCTION convay_private.studio_frozen_attachment_claim(p_tenant uuid,p_root text,p_version int,p_actor uuid,p_item text,p_link uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s convay_private.studio_snapshots; l convay_private.studio_attachment_link; u convay_private.studio_uploads; pin jsonb; path text; provider_version text; bucket text;
BEGIN
 IF NOT convay_private.studio_c05_browser_enabled(p_tenant) OR convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,p_actor) IS NULL THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(s.content->'root',s.content->'items',s.content->'root'->'agenda_studio',s.content->'links',s.content->'staged_attachments')
 OR (p_item<>p_root AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.content->'items') x WHERE x->>'id'=p_item)) THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT x INTO pin FROM jsonb_array_elements((s.content->'links')||(s.content->'staged_attachments')) x WHERE x->>'id'=p_link::text AND x->>'agenda_id'=p_item;
 IF NOT FOUND THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO l FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=p_item AND link_id=p_link FOR SHARE;
 IF NOT FOUND OR (l.origin,l.sha256,l.bytes::text,l.mime_type,l.file_name) IS DISTINCT FROM (pin->>'origin',pin->>'sha256',pin->>'bytes',pin->>'mime_type',pin->>'file_name')
 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 IF l.origin='staged' THEN
  SELECT * INTO u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<=p_version AND upload_id=l.upload_id AND state='verified' FOR SHARE;
  IF NOT FOUND OR pin->>'upload_id' IS DISTINCT FROM u.upload_id::text OR (u.sha256,u.bytes,u.mime_type,u.file_name) IS DISTINCT FROM (l.sha256,l.bytes,l.mime_type,l.file_name)
  THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
  bucket:='agenda-staging';path:=u.storage_path;provider_version:=u.storage_version;
 ELSE
  IF (l.document_id,l.document_version_id) IS DISTINCT FROM (pin->>'document_id',pin->>'document_version_id')
   OR NOT convay_private.studio_library_actor_allowed(p_tenant,p_actor,l.document_id)
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records d JOIN public.convay_entity_records dv ON dv.entity_key='bms.docversions' AND dv.tenant_id=d.tenant_id AND dv.record_id=l.document_version_id AND dv.payload->>'document_id'=d.record_id AND dv.payload->>'version_id'=dv.record_id
    JOIN public.convay_document_content c ON c.id='file:'||d.record_id||':'||dv.record_id AND c.document_id=d.record_id AND c.version_id=dv.record_id AND c.content_type='original_file'
    WHERE d.entity_key='bms.documents' AND d.tenant_id=p_tenant AND d.record_id=l.document_id AND d.payload->>'doc_id'=d.record_id
     AND d.payload->>'approval_status'='Approved' AND dv.payload->>'approval_status'='Approved' AND NULLIF(d.payload->>'archived_at','') IS NULL AND COALESCE(d.payload->>'workflow_status','')<>'Archived' AND NULLIF(dv.payload->>'archived_at','') IS NULL
     AND dv.payload->>'checksum'=l.sha256 AND c.storage_path=l.library_storage_path AND c.size=l.bytes AND c.mime_type=l.mime_type AND c.file_name=l.file_name FOR SHARE OF d,dv,c)
  THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
  bucket:='convay-documents';path:=l.library_storage_path;provider_version:=l.library_storage_version;
 END IF;
 IF NULLIF(provider_version,'') IS NULL OR NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id=bucket AND o.name=path AND o.version=provider_version AND o.metadata->>'size'=l.bytes::text AND o.metadata->>'mimetype'=l.mime_type FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 RETURN jsonb_build_object('kind','download','tenant_id',p_tenant,'actor_id',p_actor,'root_id',p_root,'version_no',p_version,'item_id',p_item,'link_id',p_link,'upload_id',NULL,'bucket',bucket,'storage_path',path,'storage_version',provider_version,'bytes',l.bytes,'mime_type',l.mime_type,'sha256',l.sha256);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_frozen_attachment_claim(uuid,text,int,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_frozen_attachment_read(p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t uuid; r text; v int; args jsonb; pin jsonb; s convay_private.studio_snapshots; c jsonb; token text; issued timestamptz; expires timestamptz; candidates uuid[];
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR p_request->>'expected_revision' IS NOT NULL OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact frozen attachment request required' USING ERRCODE='22023';END IF;
 r:=p_request->>'root_id';v:=(p_request->>'version_no')::int;args:=p_request->'args';
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('upload_id','item_id','link_id'))
 OR NOT ((args ? 'upload_id' AND NOT(args ? 'item_id' OR args ? 'link_id') AND jsonb_typeof(args->'upload_id')='string') OR (NOT(args ? 'upload_id') AND jsonb_typeof(args->'item_id')='string' AND jsonb_typeof(args->'link_id')='string'))
 THEN RAISE EXCEPTION 'Exact frozen attachment identity required' USING ERRCODE='22023';END IF;
 SELECT array_agg(z.tenant_id) INTO candidates FROM convay_private.studio_snapshots z WHERE z.root_id=r AND z.version_no=v AND (p_request->>'tenant_id' IS NULL OR z.tenant_id::text=p_request->>'tenant_id') AND convay_private.studio_frozen_capacity(z.tenant_id,r,v,a) IS NOT NULL;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 t:=candidates[1];
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=t AND root_id=r AND version_no=v;
 SELECT x INTO pin FROM jsonb_array_elements((s.content->'links')||(s.content->'staged_attachments')) x WHERE
 CASE WHEN args ? 'upload_id' THEN x->>'origin'='staged' AND x->>'upload_id'=args->>'upload_id' ELSE x->>'id'=args->>'link_id' AND x->>'agenda_id'=args->>'item_id' END ORDER BY x->>'id' LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 c:=convay_private.studio_frozen_attachment_claim(t,r,v,a,pin->>'agenda_id',(pin->>'id')::uuid);
 IF c->>'bucket'='convay-documents' AND NOT COALESCE(convay_private.document_scope_authorized(pin->>'document_id','view'),false) THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');issued:=clock_timestamp();expires:=issued+interval '5 minutes';
 INSERT INTO convay_private.studio_transfer_tickets(ticket_hash,tenant_id,root_id,version_no,actor_id,item_id,kind,link_id,bucket,storage_path,storage_version,bytes,mime_type,sha256,issued_at,expires_at,frozen_read)
 VALUES(encode(sha256(convert_to(token,'UTF8')),'hex'),t,r,v,a,c->>'item_id','download',(c->>'link_id')::uuid,c->>'bucket',c->>'storage_path',c->>'storage_version',(c->>'bytes')::bigint,c->>'mime_type',c->>'sha256',issued,expires,true);
 RETURN jsonb_build_object('ok',true,'operation','attachment_read','request_id',p_request->>'request_id','root_id',r,'version_no',v,'tenant_id',t,'actor_id',a,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',jsonb_build_object('download_url',convay_private.studio_transfer_origin()||'/functions/v1/convay-agenda-transfer?ticket='||token,'expires_at',expires,'link_id',c->>'link_id'));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_frozen_attachment_read(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_claim_frozen_ticket(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t convay_private.studio_transfer_tickets; c jsonb;
BEGIN
 IF p_method IS DISTINCT FROM 'GET' THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO t FROM convay_private.studio_transfer_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') AND frozen_read;
 IF NOT FOUND OR t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 c:=convay_private.studio_frozen_attachment_claim(t.tenant_id,t.root_id,t.version_no,t.actor_id,t.item_id,t.link_id);
 IF (c->>'bucket',c->>'storage_path',c->>'storage_version',c->>'bytes',c->>'mime_type',c->>'sha256') IS DISTINCT FROM (t.bucket,t.storage_path,t.storage_version,t.bytes::text,t.mime_type,t.sha256) OR t.expires_at<=clock_timestamp()
 THEN RAISE EXCEPTION 'Frozen attachment unavailable' USING ERRCODE='42501';END IF;
 RETURN c||jsonb_build_object('expires_at',t.expires_at);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_claim_frozen_ticket(text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- These phase flags remain false until the missing certified send/storage and
  -- consumer integration exists. Operation names never confer action authority.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false);
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 -- Exact frozen reads use participant authorization, never maker draft scope.
 IF p_operation='attachment_read' AND EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.root_id=p_request->>'root_id' AND s.version_no::text=p_request->>'version_no') THEN
  RETURN convay_private.studio_frozen_attachment_read(p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;


CREATE OR REPLACE FUNCTION public.convay_agenda_transfer_claim(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET')
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_transfer_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') AND frozen_read) THEN
  RETURN convay_private.studio_claim_frozen_ticket(p_token,p_method);
 END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_upload_recovery_tickets WHERE ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')) THEN
  RETURN convay_private.studio_claim_upload_recovery(p_token,p_method);
 END IF;
 SELECT x.tenant_id INTO t FROM convay_private.studio_transfer_tickets x
 WHERE x.ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF t IS NULL OR NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 q:=convay_private.studio_claim_transfer_ticket(p_token,p_method);
 IF q->>'tenant_id' IS DISTINCT FROM t::text OR NOT convay_private.studio_tenant_enabled(t)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 RETURN q;
END $$;

-- C15 typed A09 operation for an existing tenant-owned planning meeting.
-- No legacy tenant reassignment and no meeting creation or publication bypass.
-- Keep the existing registry RLS/guard architecture. A private one-row intent
-- allows exactly one derived-tenant relationship insertion, and is consumed.
CREATE TABLE convay_private.studio_meeting_link_intent (
 transaction_id bigint NOT NULL,backend_pid integer NOT NULL,actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL,record_id text NOT NULL,payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,record_id)
);
ALTER TABLE convay_private.studio_meeting_link_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_meeting_link_intent FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE convay_private.studio_meeting_binding_receipts (
 tenant_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES auth.users(id),request_id uuid NOT NULL,
 root_id text NOT NULL,version_no int NOT NULL,meeting_id text NOT NULL,
 link_id text NOT NULL,input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[0-9a-f]{64}$'),
 result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,actor_id,request_id),
 FOREIGN KEY(tenant_id,root_id,version_no) REFERENCES convay_private.studio_versions ON DELETE RESTRICT
);
ALTER TABLE convay_private.studio_meeting_binding_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_meeting_binding_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_binding_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_meeting_binding_receipts FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();

CREATE FUNCTION convay_private.studio_bind_approved_meeting(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); t uuid; r text; ver int; req uuid; args jsonb; mid text; hash text; h text; exp bigint; nextrev bigint;
 prior convay_private.studio_meeting_binding_receipts; m public.convay_entity_records; l public.convay_entity_records; p jsonb; id text; ord int; total int; name text; o jsonb; candidates uuid[]; frozen jsonb;
BEGIN
 IF a IS NULL OR p_operation NOT IN ('meeting_bind_approved','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$' OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact meeting binding envelope required' USING ERRCODE='22023';END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 SELECT array_agg(s.tenant_id) INTO candidates FROM convay_private.studio_snapshots s WHERE s.root_id=r AND s.version_no=ver
 AND (p_request->>'tenant_id' IS NULL OR s.tenant_id::text=p_request->>'tenant_id') AND convay_private.studio_frozen_capacity(s.tenant_id,r,ver,a) IS NOT NULL
 AND convay_private.studio_user_has_grant(s.tenant_id,a,'mtg_update');
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Authorized meeting binding required' USING ERRCODE='42501';END IF;
 t:=candidates[1];
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||a::text||':meeting_bind_approved:'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_meeting_binding_receipts WHERE tenant_id=t AND actor_id=a AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'expected_operation' IS DISTINCT FROM 'meeting_bind_approved' OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact binding receipt required' USING ERRCODE='22023';END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation','meeting_bind_approved','root_id',r,'version_no',ver,'retryable',true);END IF;
  mid:=prior.meeting_id;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('meeting_id','expected_meeting_revision','agenda_root_id','approved_version_no','approved_content_sha256'))
   OR jsonb_typeof(args->'meeting_id') IS DISTINCT FROM 'string' OR length(args->>'meeting_id') NOT BETWEEN 1 AND 180 OR args->>'meeting_id'<>btrim(args->>'meeting_id')
   OR args->>'agenda_root_id' IS DISTINCT FROM r OR args->'approved_version_no' IS DISTINCT FROM to_jsonb(ver) OR args->'expected_meeting_revision' IS DISTINCT FROM p_request->'expected_revision'
   OR jsonb_typeof(args->'approved_content_sha256') IS DISTINCT FROM 'string' OR args->>'approved_content_sha256' !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'Exact meeting binding arguments required' USING ERRCODE='22023';END IF;
  mid:=args->>'meeting_id';h:=args->>'approved_content_sha256';exp:=convay_private.studio_parse_revision(p_request->'expected_revision');hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL AND (prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR prior.meeting_id IS DISTINCT FROM mid OR (p_operation<>'result' AND prior.input_sha256 IS DISTINCT FROM hash)) THEN RAISE EXCEPTION 'Binding request identity conflict' USING ERRCODE='40001';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND tenant_id=t AND record_id=mid FOR UPDATE;
 IF NOT FOUND OR m.created_by IS DISTINCT FROM a OR m.payload->>'meeting_id' IS DISTINCT FROM mid OR NULLIF(m.payload->>'archived_at','') IS NOT NULL
 THEN RAISE EXCEPTION 'Authorized owned meeting required' USING ERRCODE='42501';END IF;
 IF prior.request_id IS NOT NULL THEN
  -- A durable receipt proves what was committed, not that the current frozen
  -- snapshot still passes integrity checks. Revalidate exact historical identity
  -- without imposing the new-bind requirement that the meeting remain a draft.
  frozen:=convay_private.studio_project_frozen_snapshot(t,r,ver)->'snapshot';
  IF frozen->>'approval_status' IS DISTINCT FROM 'Approved'
   OR frozen->>'content_sha256' IS DISTINCT FROM prior.result->'data'->>'bound_content_sha256'
  THEN RAISE EXCEPTION 'Original frozen meeting snapshot changed' USING ERRCODE='40001'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingAgendaLinks' AND e.tenant_id=t AND e.record_id=prior.link_id AND e.payload->>'id'=prior.link_id AND e.payload->>'meeting_id'=mid AND e.payload->>'agenda_id'=r AND e.payload->'approved_version_no'=to_jsonb(ver) AND e.payload->>'approved_content_sha256'=prior.result->'data'->>'bound_content_sha256' AND e.payload->>'snapshot_sha256'=prior.result->'data'->>'bound_content_sha256') THEN RAISE EXCEPTION 'Original link no longer available' USING ERRCODE='40001';END IF;
  RETURN prior.result;
 END IF;
 IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_binding_enabled)
 OR m.payload->>'approval_status' IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Editable meeting binding unavailable' USING ERRCODE='42501';END IF;
 IF m.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Meeting revision conflict' USING ERRCODE='40001';END IF;
 SELECT display_name INTO name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF name IS NULL THEN RAISE EXCEPTION 'Authorized actor required' USING ERRCODE='42501';END IF;
 SELECT COALESCE(max((e.payload->>'display_order')::int),0)+1 INTO ord FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingAgendaLinks' AND e.tenant_id=t AND e.payload->>'meeting_id'=mid;
 id:='MAL-STUDIO-'||md5(t::text||':'||mid||':'||r||':'||ver::text);
 p:=jsonb_build_object('id',id,'meeting_id',mid,'agenda_id',r,'display_order',ord,'added_at',statement_timestamp(),'added_by',name,'approved_version_no',ver,'approved_content_sha256',h,'snapshot_sha256',h);
 l.entity_key:='bms.meetingAgendaLinks';l.record_id:=id;l.tenant_id:=t;l.created_by:=a;l.payload:=p;
 PERFORM convay_private.studio_validate_meeting_pin(l);
 INSERT INTO convay_private.studio_meeting_link_intent VALUES(txid_current(),pg_backend_pid(),a,t,id,encode(sha256(convert_to(p::text,'UTF8')),'hex'));
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES(l.entity_key,id,t,a,p);
 -- The real ownership trigger consumes the intent. Isolated fixtures do not
 -- install it, so clear the unused intent explicitly after the validated write.
 DELETE FROM convay_private.studio_meeting_link_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND record_id=id;
 SELECT count(*) INTO total FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingAgendaLinks' AND e.tenant_id=t AND e.payload->>'meeting_id'=mid;
 UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('agenda_count',total::text,'updated_at',statement_timestamp(),'updated_by',name)
 WHERE entity_key='bms.meetings' AND record_id=mid AND tenant_id=t AND revision=exp RETURNING revision INTO nextrev;
 IF nextrev IS DISTINCT FROM exp+1 THEN RAISE EXCEPTION 'Meeting revision did not advance' USING ERRCODE='40001';END IF;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status','committed','operation','meeting_bind_approved','request_id',req,'tenant_id',t,'actor_id',a,'root_id',r,'version_no',ver,'revision',nextrev::text,'server_time',statement_timestamp(),'data',jsonb_build_object('meeting_id',mid,'agenda_root_id',r,'bound_version_no',ver,'bound_content_sha256',h,'meeting_revision',nextrev::text,'binding_id',id));
 INSERT INTO convay_private.studio_meeting_binding_receipts(tenant_id,actor_id,request_id,root_id,version_no,meeting_id,link_id,input_sha256,result) VALUES(t,a,req,r,ver,mid,id,hash,o);
 RETURN o;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_bind_approved_meeting(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Bind the complete ordered set for an owned, empty planning draft in a single
-- RPC transaction. The optional scheduling path is independently disabled
-- until the canonical Widget authority and mounted consumer are certified.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase3_meeting_schedule_enabled boolean NOT NULL DEFAULT false;

-- Reuse the existing Widget authorization, complete roster, canonical time
-- window and registry triggers. This private helper may only update the
-- exact owned planning row already locked by the C15 set transaction.
-- No arbitrary meeting payload, participant creation, approval or tenant claim.
CREATE FUNCTION convay_private.studio_schedule_bound_draft(p_tenant uuid,p_meeting text,p_revision bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); m public.convay_entity_records; nextrev bigint;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_tenant_enabled(p_tenant)
  OR NOT convay_private.studio_user_has_grant(p_tenant,a,'mtg_update')
  OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_binding_enabled AND phase3_meeting_schedule_enabled)
 THEN RAISE EXCEPTION 'Authorized C15 scheduling unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND tenant_id=p_tenant AND record_id=p_meeting FOR UPDATE;
 IF NOT FOUND OR m.created_by IS DISTINCT FROM a OR m.payload->>'meeting_id' IS DISTINCT FROM p_meeting
  OR NULLIF(m.payload->>'archived_at','') IS NOT NULL
 THEN RAISE EXCEPTION 'Authorized planning draft required' USING ERRCODE='42501';END IF;
 IF m.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Meeting revision conflict' USING ERRCODE='40001';END IF;
 IF m.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR (m.payload ? 'status' AND m.payload->>'status' IS DISTINCT FROM 'Draft')
  OR lower(btrim(COALESCE(m.payload->>'require_pre_schedule_signoff',''))) NOT IN ('false','no','0','off')
 THEN RAISE EXCEPTION 'Existing meeting sign-off workflow must be completed separately' USING ERRCODE='23514';END IF;
 IF to_regprocedure('convay_private.premeeting_actor(uuid,text)') IS NULL
  OR to_regprocedure('convay_private.premeeting_manager(public.convay_entity_records)') IS NULL
  OR to_regprocedure('convay_private.premeeting_roster(public.convay_entity_records)') IS NULL
  OR to_regprocedure('convay_private.meeting_window(text,text,text,text)') IS NULL
 THEN RAISE EXCEPTION 'Canonical Widget scheduling authority unavailable' USING ERRCODE='23503';END IF;
 PERFORM convay_private.premeeting_actor(p_tenant,'mtg_update');
 PERFORM convay_private.premeeting_manager(m);
 IF convay_private.meeting_window(m.payload->>'meeting_date',m.payload->>'start_time',m.payload->>'end_time',m.payload->>'time_zone') IS NULL
 THEN RAISE EXCEPTION 'Valid canonical meeting window required' USING ERRCODE='23514';END IF;
 PERFORM convay_private.premeeting_roster(m);
 -- The ordinary registry state, scheduling, roster and link triggers remain
 -- enabled. A deferred constraint failure rolls back all pins and this state.
 UPDATE public.convay_entity_records SET payload=payload||jsonb_build_object('approval_status','Scheduled','status','Scheduled','updated_at',statement_timestamp())
 WHERE entity_key='bms.meetings' AND tenant_id=p_tenant AND record_id=p_meeting AND revision=p_revision
 RETURNING revision INTO nextrev;
 IF nextrev IS DISTINCT FROM p_revision+1 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetings'
  AND e.tenant_id=p_tenant AND e.record_id=p_meeting AND e.revision=nextrev AND e.payload->>'approval_status'='Scheduled' AND e.payload->>'status'='Scheduled')
 THEN RAISE EXCEPTION 'Exact scheduled meeting readback required' USING ERRCODE='40001';END IF;
 RETURN nextrev;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_schedule_bound_draft(uuid,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE convay_private.studio_meeting_set_receipts (
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES auth.users(id),
 request_id uuid NOT NULL, meeting_id text NOT NULL, input_sha256 text NOT NULL,
 result jsonb NOT NULL,
 PRIMARY KEY(tenant_id,actor_id,request_id)
);
ALTER TABLE convay_private.studio_meeting_set_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_meeting_set_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_meeting_set_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_meeting_set_receipts
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();

CREATE FUNCTION convay_private.studio_meeting_set_child_request(p_request uuid,p_order bigint)
RETURNS uuid LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path='' AS $$
 SELECT (substr(h,1,8)||'-'||substr(h,9,4)||'-5'||substr(h,14,3)||'-8'||substr(h,18,3)||'-'||substr(h,21,12))::uuid
 FROM (SELECT md5('convay/agenda/meeting-set/'||p_request::text||'/'||p_order::text) AS h) d
$$;
REVOKE ALL ON FUNCTION convay_private.studio_meeting_set_child_request(uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_bind_approved_meeting_set(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
 actor uuid:=auth.uid(); tenant uuid; request uuid; meeting_id text;
 args jsonb; pins jsonb; expected_revision bigint; current_revision bigint;
 input_hash text; meeting_row public.convay_entity_records; saved convay_private.studio_meeting_set_receipts;
 pin record; child_request uuid; child_result jsonb; binding jsonb; result jsonb; frozen jsonb;
 bound_links jsonb:='[]'::jsonb; is_lookup boolean:=p_operation='result'; schedule_now boolean:=false;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Authenticated meeting owner required' USING ERRCODE='42501'; END IF;
 IF p_operation NOT IN ('meeting_bind_approved_set','result')
  OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','tenant_id','args','expected_revision','root_id','version_no'))
  OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL
  OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
  OR NOT COALESCE(p_request->>'request_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',false)
  OR jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string'
  OR NOT COALESCE(p_request->>'tenant_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false)
  OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact meeting set envelope required' USING ERRCODE='22023'; END IF;
 tenant:=(p_request->>'tenant_id')::uuid;
 request:=(p_request->>'request_id')::uuid;
 args:=p_request->'args';
 meeting_id:=args->>'meeting_id';
 IF jsonb_typeof(args->'meeting_id') IS DISTINCT FROM 'string' OR length(meeting_id) NOT BETWEEN 1 AND 180 OR meeting_id<>btrim(meeting_id)
 THEN RAISE EXCEPTION 'Exact meeting required' USING ERRCODE='22023'; END IF;
 IF NOT convay_private.studio_user_has_grant(tenant,actor,'mtg_update') OR NOT convay_private.studio_tenant_enabled(tenant)
 THEN RAISE EXCEPTION 'Authorized meeting set required' USING ERRCODE='42501'; END IF;
 IF is_lookup THEN
  IF p_request->>'expected_revision' IS NOT NULL OR args->>'lookup_request_id' IS DISTINCT FROM request::text
   OR args->>'expected_operation' IS DISTINCT FROM 'meeting_bind_approved_set'
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('meeting_id','lookup_request_id','expected_operation'))
  THEN RAISE EXCEPTION 'Exact meeting set lookup required' USING ERRCODE='22023'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('meeting_id','pins','schedule_now'))
   OR jsonb_typeof(args->'pins') IS DISTINCT FROM 'array'
   OR (args ? 'schedule_now' AND jsonb_typeof(args->'schedule_now') IS DISTINCT FROM 'boolean')
  THEN RAISE EXCEPTION 'Ordered agenda pin array required' USING ERRCODE='22023'; END IF;
  schedule_now:=COALESCE((args->>'schedule_now')::boolean,false);
  pins:=args->'pins';
  IF jsonb_array_length(pins)=0 THEN RAISE EXCEPTION 'Invalid number of agenda pins' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(pins) p WHERE jsonb_typeof(p) IS DISTINCT FROM 'object')
  THEN RAISE EXCEPTION 'Invalid agenda pin' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(pins) p WHERE
   jsonb_typeof(p->'agenda_root_id') IS DISTINCT FROM 'string'
   OR length(p->>'agenda_root_id') NOT BETWEEN 1 AND 180 OR p->>'agenda_root_id'<>btrim(p->>'agenda_root_id')
   OR jsonb_typeof(p->'approved_version_no') IS DISTINCT FROM 'number' OR p->>'approved_version_no' !~ '^[1-9][0-9]{0,8}$'
   OR jsonb_typeof(p->'approved_content_sha256') IS DISTINCT FROM 'string' OR p->>'approved_content_sha256' !~ '^[0-9a-f]{64}$'
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('agenda_root_id','approved_version_no','approved_content_sha256')))
   OR (SELECT count(DISTINCT p->>'agenda_root_id') FROM jsonb_array_elements(pins) p)<>jsonb_array_length(pins)
  THEN RAISE EXCEPTION 'Exact, unique agenda pins required' USING ERRCODE='22023'; END IF;
  expected_revision:=convay_private.studio_parse_revision(p_request->'expected_revision');
  input_hash:=encode(sha256(convert_to((jsonb_build_object('meeting_id',meeting_id,'expected_revision',expected_revision::text,'pins',pins)
   ||CASE WHEN schedule_now THEN '{"schedule_now":true}'::jsonb ELSE '{}'::jsonb END)::text,'UTF8')),'hex');
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(tenant::text||':'||actor::text||':meeting_bind_approved_set:'||request::text,0));
 SELECT * INTO saved FROM convay_private.studio_meeting_set_receipts
 WHERE tenant_id=tenant AND actor_id=actor AND request_id=request;
 -- Single-pin operations lock their request before the meeting. Keep that order
 -- even if a caller uses one of the derived identities on the existing route.
 IF NOT is_lookup AND saved.request_id IS NULL THEN
  FOR pin IN SELECT ord FROM jsonb_array_elements(pins) WITH ORDINALITY x(value,ord) ORDER BY ord LOOP
   child_request:=convay_private.studio_meeting_set_child_request(request,pin.ord);
   PERFORM pg_advisory_xact_lock(hashtextextended(tenant::text||':'||actor::text||':meeting_bind_approved:'||child_request::text,0));
  END LOOP;
 END IF;
 SELECT * INTO meeting_row FROM public.convay_entity_records
 WHERE entity_key='bms.meetings' AND tenant_id=tenant AND record_id=meeting_id FOR UPDATE;
 IF NOT FOUND OR meeting_row.created_by IS DISTINCT FROM actor OR meeting_row.payload->>'meeting_id' IS DISTINCT FROM meeting_id
  OR NULLIF(meeting_row.payload->>'archived_at','') IS NOT NULL
 THEN RAISE EXCEPTION 'Authorized owned meeting required' USING ERRCODE='42501'; END IF;
 IF saved.request_id IS NOT NULL THEN
  IF saved.meeting_id IS DISTINCT FROM meeting_id OR (NOT is_lookup AND saved.input_sha256 IS DISTINCT FROM input_hash)
  THEN RAISE EXCEPTION 'Meeting set request identity conflict' USING ERRCODE='40001'; END IF;
  bound_links:=saved.result->'data'->'bindings';
  IF (SELECT count(*) FROM public.convay_entity_records e WHERE e.tenant_id=tenant AND e.entity_key='bms.meetingAgendaLinks' AND e.payload->>'meeting_id'=meeting_id)<>jsonb_array_length(bound_links)
  THEN RAISE EXCEPTION 'Original meeting binding set changed' USING ERRCODE='40001'; END IF;
  FOR pin IN SELECT value,ord FROM jsonb_array_elements(bound_links) WITH ORDINALITY x(value,ord) LOOP
   -- Apply the exact-open integrity check to every historical pin before
   -- returning the set receipt. Current authorization is checked by the projection.
   frozen:=convay_private.studio_project_frozen_snapshot(tenant,pin.value->>'agenda_root_id',(pin.value->>'bound_version_no')::int)->'snapshot';
   IF frozen->>'approval_status' IS DISTINCT FROM 'Approved'
    OR frozen->>'content_sha256' IS DISTINCT FROM pin.value->>'bound_content_sha256'
   THEN RAISE EXCEPTION 'Original frozen meeting set snapshot changed' USING ERRCODE='40001'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.tenant_id=tenant AND e.entity_key='bms.meetingAgendaLinks'
    AND e.record_id=pin.value->>'binding_id' AND e.payload->>'id'=e.record_id AND e.payload->>'meeting_id'=meeting_id
    AND e.payload->>'agenda_id'=pin.value->>'agenda_root_id' AND e.payload->'display_order'=to_jsonb(pin.ord)
    AND e.payload->'approved_version_no'=pin.value->'bound_version_no'
    AND e.payload->>'approved_content_sha256'=pin.value->>'bound_content_sha256'
    AND e.payload->>'snapshot_sha256'=pin.value->>'bound_content_sha256')
   THEN RAISE EXCEPTION 'Original meeting pin changed' USING ERRCODE='40001'; END IF;
  END LOOP;
  RETURN saved.result;
 END IF;
 IF is_lookup THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT',
  'request_id',request,'operation','meeting_bind_approved_set','tenant_id',tenant,'actor_id',actor,'retryable',true); END IF;
 IF meeting_row.revision IS DISTINCT FROM expected_revision THEN RAISE EXCEPTION 'Meeting revision conflict' USING ERRCODE='40001'; END IF;
 IF meeting_row.payload->>'approval_status' IS DISTINCT FROM 'Draft'
  OR EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.tenant_id=tenant AND e.entity_key='bms.meetingAgendaLinks' AND e.payload->>'meeting_id'=meeting_id)
 THEN RAISE EXCEPTION 'An empty planning draft is required' USING ERRCODE='23514'; END IF;
 IF schedule_now AND NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_meeting_schedule_enabled AND phase3_meeting_binding_enabled)
 THEN RAISE EXCEPTION 'C15 scheduling unavailable' USING ERRCODE='42501';END IF;
 -- Ordered root locks avoid conflicting lock orders across different drafts;
 -- the submitted array's order is still the persisted board-pack display order.
 PERFORM 1 FROM public.convay_entity_records e
  WHERE e.tenant_id=tenant AND e.entity_key='bms.agenda'
  AND e.record_id IN (SELECT p->>'agenda_root_id' FROM jsonb_array_elements(pins) p)
  ORDER BY e.record_id COLLATE "C" FOR UPDATE;
 current_revision:=expected_revision;
 FOR pin IN SELECT value,ord FROM jsonb_array_elements(pins) WITH ORDINALITY x(value,ord) ORDER BY ord LOOP
  child_request:=convay_private.studio_meeting_set_child_request(request,pin.ord);
  child_result:=convay_private.studio_bind_approved_meeting('meeting_bind_approved',jsonb_build_object(
   'request_id',child_request,'tenant_id',tenant,'root_id',pin.value->>'agenda_root_id','version_no',pin.value->'approved_version_no',
   'expected_revision',current_revision::text,'args',pin.value||jsonb_build_object('meeting_id',meeting_id,'expected_meeting_revision',current_revision::text)));
  binding:=child_result->'data';
  current_revision:=current_revision+1;
  IF child_result->'committed' IS DISTINCT FROM 'true'::jsonb OR binding->>'meeting_revision' IS DISTINCT FROM current_revision::text
  THEN RAISE EXCEPTION 'Meeting set write did not advance revision' USING ERRCODE='40001'; END IF;
  bound_links:=bound_links||jsonb_build_array(binding);
 END LOOP;
 IF schedule_now THEN
  current_revision:=convay_private.studio_schedule_bound_draft(tenant,meeting_id,current_revision);
 END IF;
 result:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status','committed','operation','meeting_bind_approved_set',
  'request_id',request,'tenant_id',tenant,'actor_id',actor,'revision',current_revision::text,'server_time',statement_timestamp(),
  'data',jsonb_build_object('meeting_id',meeting_id,'meeting_revision',current_revision::text,'bindings',bound_links)
   ||CASE WHEN schedule_now THEN '{"scheduled":true,"meeting_status":"Scheduled"}'::jsonb ELSE '{}'::jsonb END);
 INSERT INTO convay_private.studio_meeting_set_receipts VALUES(tenant,actor,request,meeting_id,input_hash,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_bind_approved_meeting_set(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid() THEN
   DELETE FROM convay_private.studio_meeting_link_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN
    PERFORM convay_private.studio_validate_meeting_pin(NEW);
    RETURN NEW;
   END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;


CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- These phase flags remain false until the missing certified send/storage and
  -- consumer integration exists. Operation names never confer action authority.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false);
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 IF op='meeting_bind_approved' THEN RETURN convay_private.studio_bind_approved_meeting(p_operation,p_request);END IF;
 IF op='meeting_bind_approved_set' THEN RETURN convay_private.studio_bind_approved_meeting_set(p_operation,p_request);END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 -- Exact frozen reads use participant authorization, never maker draft scope.
 IF p_operation='attachment_read' AND EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.root_id=p_request->>'root_id' AND s.version_no::text=p_request->>'version_no') THEN
  RETURN convay_private.studio_frozen_attachment_read(p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;



-- C12 archive/restore of the current unsubmitted draft under the existing
-- approver archive grant, maker privacy, and exact revision. No hard deletion.
ALTER TABLE convay_private.studio_requests DROP CONSTRAINT studio_requests_outcome_round;
ALTER TABLE convay_private.studio_requests ADD CONSTRAINT studio_requests_outcome_round CHECK ((CASE WHEN result->'ok'='true'::jsonb THEN result->>'outcome'='committed' AND
 CASE WHEN operation='comment_post' THEN result->>'status' IN ('Pending Approval','Partially Approved')
 WHEN operation IN ('send_submit','review_decision') THEN result->>'status' IN ('Pending Approval','Partially Approved','Approved','Rejected','Revision Requested')
 WHEN operation IN ('version_archive','version_restore') THEN result->>'status' IN ('Draft','Approved','Rejected','Revision Requested')
 ELSE result->>'status'='Draft' END ELSE result->>'outcome'='definitive_noncommit' AND result->>'status'='rejected' END) IS TRUE);
CREATE FUNCTION convay_private.studio_lock_archived_draft_tree(p_tenant uuid,p_root text,p_version int,p_expected jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; o jsonb; actor uuid; root public.convay_entity_records;
BEGIN
 actor:=convay_private.studio_require_maker(p_tenant);
 SELECT * INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root FOR UPDATE;
 IF NOT FOUND OR root.created_by IS DISTINCT FROM actor THEN RAISE EXCEPTION 'Archived draft unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version FOR UPDATE;
 IF NOT FOUND OR v.created_by IS DISTINCT FROM actor OR v.state<>'Draft' OR v.archived_at IS NULL OR v.revision<>root.revision
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions x WHERE x.tenant_id=p_tenant AND x.root_id=p_root AND x.version_no>p_version)
 THEN RAISE EXCEPTION 'Archived draft unavailable' USING ERRCODE='42501';END IF;
 IF p_expected IS NOT NULL AND convay_private.studio_parse_revision(p_expected)<>v.revision THEN RAISE EXCEPTION 'Archived draft revision conflict' USING ERRCODE='40001';END IF;
 -- Scope markers are server-assigned on Studio-created rows; legacy rows are never imported implicitly.
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root ORDER BY e.record_id COLLATE "C" FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root AND (e.created_by IS DISTINCT FROM actor OR e.payload->>'id' IS DISTINCT FROM e.record_id
 OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR e.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(e.payload->>'archived_at','')::timestamptz IS DISTINCT FROM v.archived_at)) THEN RAISE EXCEPTION 'Invalid Studio row identity' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.record_id,'parent',NULLIF(e.payload->>'parent_agenda_id',''),'level',e.payload->'agenda_level','order',e.payload->'display_order','title',e.payload->>'agenda_title','revision',e.revision::text) ORDER BY e.record_id COLLATE "C"),'[]') INTO o
 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant AND e.payload->>'studio_root_id'=p_root;
 IF NOT convay_private.studio_tree_valid(p_root,o) THEN RAISE EXCEPTION 'Incomplete or invalid Studio tree' USING ERRCODE='23514'; END IF;
 -- Never hide an attached row that lacks the expected marker/version or belongs to a foreign tenant.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.payload->>'parent_agenda_id' IN (SELECT x->>'id' FROM jsonb_array_elements(o) x)
 AND (e.tenant_id IS DISTINCT FROM p_tenant OR e.payload->>'studio_root_id' IS DISTINCT FROM p_root OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text)) THEN RAISE EXCEPTION 'Unscoped descendant detected' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version ORDER BY l.link_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(o) x WHERE x->>'id'=l.item_id)) THEN RAISE EXCEPTION 'Orphan attachment pin' USING ERRCODE='23514'; END IF;
 -- Existing generic link rows cannot silently disappear in the new projection.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agendaDocumentLinks' AND e.payload->>'agenda_id' IN(SELECT x->>'id' FROM jsonb_array_elements(o) x)) THEN RAISE EXCEPTION 'Legacy attachment reconciliation required' USING ERRCODE='23503'; END IF;
 RETURN o;
END $$;

CREATE FUNCTION convay_private.studio_read_archived_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb; h record; p jsonb; meta jsonb; snaps jsonb:='[]'; comments jsonb:='[]'; timeline jsonb:='[]';
BEGIN
 tree:=convay_private.studio_lock_archived_draft_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 meta:=root->'agenda_studio';
 FOR h IN SELECT version_no FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no<p_version ORDER BY version_no LOOP
  p:=convay_private.studio_project_frozen_tree(p_tenant,p_root,h.version_no);
  snaps:=snaps||(p->'root'->'agenda_studio'->'snapshots');
  comments:=comments||(p->'root'->'agenda_studio'->'comments');
  timeline:=timeline||(p->'root'->'agenda_studio'->'timeline');
 END LOOP;
 root:=root||jsonb_build_object('agenda_studio',meta||jsonb_build_object('staged_attachments',staged,'snapshots',snaps,'comments',comments,'timeline',timeline));
 IF meta->'lifecycle_reopened'='true'::jsonb THEN root:=root||jsonb_build_object('approval_status','Reopened'); END IF;
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version,'read_only',true);
END $$;


REVOKE ALL ON FUNCTION convay_private.studio_lock_archived_draft_tree(uuid,text,int,jsonb),convay_private.studio_read_archived_draft(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_archived_draft_read_entry(p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; t uuid; r text; ver int; candidates uuid[]; d jsonb;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Exact archived draft read required' USING ERRCODE='22023';END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
 SELECT array_agg(z.tenant_id) INTO candidates FROM convay_private.studio_versions z WHERE z.root_id=r AND z.state='Draft' AND z.archived_at IS NOT NULL AND z.created_by=a
 AND (ver IS NULL OR z.version_no=ver) AND (p_request->>'tenant_id' IS NULL OR z.tenant_id::text=p_request->>'tenant_id')
 AND convay_private.studio_user_has_grant(z.tenant_id,a,'agd_view') AND convay_private.studio_user_has_grant(z.tenant_id,a,'agd_submit')
 AND NOT EXISTS(SELECT 1 FROM convay_private.studio_versions newer WHERE newer.tenant_id=z.tenant_id AND newer.root_id=r AND newer.version_no>z.version_no);
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Archived draft unavailable' USING ERRCODE='42501';END IF;
 t:=candidates[1];
 IF NOT convay_private.studio_tenant_enabled(t) THEN RAISE EXCEPTION 'Studio unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=r AND state='Draft' AND archived_at IS NOT NULL AND created_by=a AND (ver IS NULL OR version_no=ver) ORDER BY version_no DESC LIMIT 1;
 d:=convay_private.studio_read_archived_draft(t,r,v.version_no);
 RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',p_request->>'request_id','operation','draft_read','root_id',r,'version_no',v.version_no,'revision',d->'revisions'->>r,'status','Draft','server_time',statement_timestamp(),'data',d);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_archived_draft_read_entry(jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION convay_private.studio_dispatch_draft_archive(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); r text; ver int; req uuid; args jsonb; v convay_private.studio_versions;
 prior convay_private.studio_requests; e public.convay_entity_records;
 op text; exp bigint; hash text; marker timestamptz; actor_name text; reason text; payload_next jsonb; o jsonb; tree jsonb;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing archive authority required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('version_archive','version_restore','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid archive envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text THEN RAISE EXCEPTION 'Authorized archive scope required' USING ERRCODE='42501'; END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 op:=CASE WHEN p_operation='result' THEN args->>'expected_operation' ELSE p_operation END;
 IF op IS NULL OR op NOT IN ('version_archive','version_restore') THEN RAISE EXCEPTION 'Exact archive operation required' USING ERRCODE='22023'; END IF;
 IF convay_private.studio_require_maker(p_tenant) IS DISTINCT FROM a OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no=ver AND z.state='Draft' AND z.created_by=a) THEN RAISE EXCEPTION 'Authorized draft required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||op||':'||req::text,0));
 SELECT * INTO prior FROM convay_private.studio_requests WHERE tenant_id=p_tenant AND actor_id=a AND operation=op AND request_id=req;
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args ? 'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM to_jsonb(ver))
  THEN RAISE EXCEPTION 'Exact archive receipt required' USING ERRCODE='22023'; END IF;
  IF prior.request_id IS NULL THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation',op,'root_id',r,'version_no',ver,'retryable',true); END IF;
 ELSE
  exp:=convay_private.studio_parse_revision(p_request->'expected_revision');
  IF op='version_archive' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('soft_archive','reason')) OR args->'soft_archive' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(args->'reason') IS DISTINCT FROM 'string'
    OR length(convay_private.studio_js_trim(args->>'reason')) NOT BETWEEN 1 AND 4000 THEN RAISE EXCEPTION 'Archive reason required' USING ERRCODE='22023'; END IF;
   reason:=convay_private.studio_js_trim(args->>'reason');
  ELSE
   IF args IS DISTINCT FROM '{"restore":true}'::jsonb THEN RAISE EXCEPTION 'Explicit restore required' USING ERRCODE='22023'; END IF;
  END IF;
  hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 IF prior.request_id IS NOT NULL THEN
  IF prior.root_id IS DISTINCT FROM r OR prior.version_no IS DISTINCT FROM ver OR (p_operation<>'result' AND prior.input_hash IS DISTINCT FROM hash)
  THEN RAISE EXCEPTION 'Archive receipt identity conflict' USING ERRCODE='40001'; END IF;
  RETURN prior.result||jsonb_build_object('status','committed');
 END IF;
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current registry unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver FOR UPDATE;
 IF v.revision IS DISTINCT FROM exp THEN RAISE EXCEPTION 'Archive revision conflict' USING ERRCODE='40001'; END IF;
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled)
 OR v.state<>'Draft' OR v.created_by IS DISTINCT FROM a OR EXISTS(SELECT 1 FROM convay_private.studio_versions z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no>ver)
 OR (op='version_archive') IS DISTINCT FROM (v.archived_at IS NULL) THEN RAISE EXCEPTION 'Current inactive-round draft required' USING ERRCODE='23514';END IF;
 IF NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_approve') THEN RAISE EXCEPTION 'Existing archive grant required' USING ERRCODE='42501';END IF;
 tree:=CASE WHEN v.archived_at IS NULL THEN convay_private.studio_lock_tree(p_tenant,r,ver,p_request->'expected_revision') ELSE convay_private.studio_lock_archived_draft_tree(p_tenant,r,ver,p_request->'expected_revision') END;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records link WHERE link.entity_key='bms.meetingAgendaLinks' AND link.payload->>'agenda_id' IN (SELECT x->>'id' FROM jsonb_array_elements(tree) x))
 THEN RAISE EXCEPTION 'Bound draft cannot be archived or restored' USING ERRCODE='23514';END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Current actor required' USING ERRCODE='42501'; END IF;
 marker:=CASE WHEN op='version_archive' THEN statement_timestamp() END;
 FOR e IN SELECT x.* FROM public.convay_entity_records x WHERE x.entity_key='bms.agenda' AND x.tenant_id=p_tenant AND x.payload->>'studio_root_id'=r ORDER BY (x.payload->>'agenda_level')::int DESC,x.record_id COLLATE "C" LOOP
  IF e.created_by IS DISTINCT FROM a OR e.payload->>'studio_version_no' IS DISTINCT FROM ver::text OR e.payload->>'approval_status' IS DISTINCT FROM 'Draft' OR NULLIF(e.payload->>'meeting_id','') IS NOT NULL
   OR NULLIF(e.payload->>'archived_at','')::timestamptz IS DISTINCT FROM v.archived_at THEN RAISE EXCEPTION 'Draft scope changed' USING ERRCODE='23514';END IF;
  payload_next:=e.payload||jsonb_build_object('archived_at',marker,'archived_by',CASE WHEN marker IS NOT NULL THEN actor_name END,'updated_at',statement_timestamp(),'updated_by',actor_name);
  -- A lifecycle mutation invalidates confirmation by advancing revision.
  -- Keep all content, IDs, recipients and pins exactly as stored.
  INSERT INTO convay_private.studio_archive_write_authority VALUES(txid_current(),pg_backend_pid(),a,p_tenant,r,ver,e.record_id,e.revision,encode(sha256(convert_to(payload_next::text,'UTF8')),'hex'));
  UPDATE public.convay_entity_records SET payload=payload_next WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=e.record_id AND revision=e.revision;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM convay_private.studio_archive_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()) THEN RAISE EXCEPTION 'Archive authority not consumed' USING ERRCODE='40001'; END IF;
 END LOOP;
 UPDATE convay_private.studio_versions SET archived_at=marker,revision=revision+1 WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver RETURNING * INTO v;
 o:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status',v.state,'request_id',req,'operation',op,'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,'server_time',statement_timestamp(),'data',jsonb_build_object('approval_status',v.state,'archived_at',marker,'committed',true));
 INSERT INTO convay_private.studio_requests(tenant_id,actor_id,operation,request_id,root_id,version_no,input_hash,result) VALUES(p_tenant,a,op,req,r,ver,hash,o);
 INSERT INTO convay_private.studio_events(tenant_id,root_id,version_no,actor_id,action,data) VALUES(p_tenant,r,ver,a,op,jsonb_build_object('request_id',req,'status_from',v.state,'status_to',v.state,'archived_at',marker,'reason',reason));
 RETURN o||jsonb_build_object('status','committed');
END $$;

REVOKE ALL ON FUNCTION convay_private.studio_dispatch_draft_archive(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION convay_private.studio_guard_registry_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); row_data public.convay_entity_records; token convay_private.studio_registry_write_authority;
 protected boolean:=false; review_token convay_private.studio_review_write_authority; archive_token convay_private.studio_archive_write_authority; revision_target bigint;
BEGIN
 IF TG_OP<>'INSERT' THEN protected:=convay_private.studio_registry_protected(OLD.entity_key,OLD.record_id,OLD.payload); END IF;
 IF TG_OP<>'DELETE' THEN protected:=protected OR convay_private.studio_registry_protected(NEW.entity_key,NEW.record_id,NEW.payload); END IF;
 -- Only the exact C15 path may introduce a Studio meeting link. All legacy
 -- link constraints, registry RLS and existing meeting guards remain active.
 IF TG_OP='INSERT' AND NEW.entity_key='bms.meetingAgendaLinks' AND
  (protected OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  PERFORM convay_private.studio_validate_meeting_pin(NEW);
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (OLD.entity_key='bms.meetingAgendaLinks' OR NEW.entity_key='bms.meetingAgendaLinks') AND
  (protected OR OLD.payload ? 'approved_version_no' OR OLD.payload ? 'approved_content_sha256' OR OLD.payload ? 'snapshot_sha256'
   OR NEW.payload ? 'approved_version_no' OR NEW.payload ? 'approved_content_sha256' OR NEW.payload ? 'snapshot_sha256') THEN
  RAISE EXCEPTION 'Existing immutable Studio link cannot be rebound' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND OLD.entity_key='bms.meetingAgendaLinks' AND protected THEN
  -- Only the existing draft owner with a current edit grant may unlink an
  -- unsubmitted planning record. Published/live/closed pins remain immutable.
  IF a IS NULL OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'mtg_update')
   OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records m WHERE m.entity_key='bms.meetings'
    AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.payload->>'meeting_id'
    AND m.created_by=a AND m.payload->>'approval_status'='Draft' FOR SHARE)
  THEN RAISE EXCEPTION 'Frozen meeting link cannot be removed' USING ERRCODE='42501'; END IF;
  RETURN OLD;
 END IF;
 IF NOT protected THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;

 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  revision_target:=convay_private.studio_revision_intent_target(OLD,NEW);
  IF revision_target IS NOT NULL THEN
   IF NEW.revision IS DISTINCT FROM revision_target THEN RAISE EXCEPTION 'Revision tracker did not record exact version advance' USING ERRCODE='40001'; END IF;
   DELETE FROM convay_private.studio_revision_write_authority z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.record_id=OLD.record_id;
   RETURN NEW;
  END IF;
 END IF;
 -- C12 never changes content or review decisions; consume a one-row intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_archive_write_authority m
  WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
  RETURNING * INTO archive_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['archived_at','archived_by','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['archived_at','archived_by','updated_at','updated_by'])
    OR OLD.payload->>'approval_status' NOT IN ('Draft','Approved','Rejected','Revision Requested')
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
    OR NOT (CASE WHEN OLD.payload->>'approval_status'='Draft' THEN OLD.created_by=a AND convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') AND convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit')
     AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=OLD.tenant_id AND v.root_id=archive_token.root_id AND v.version_no=archive_token.version_no AND v.state='Draft' AND v.created_by=a)
    ELSE convay_private.studio_frozen_capacity(OLD.tenant_id,archive_token.root_id,archive_token.version_no,a) IS NOT NULL END)
   THEN RAISE EXCEPTION 'Invalid exact archive authority' USING ERRCODE='42501'; END IF;
   RETURN NEW;
  END IF;
 END IF;
 -- Review authority is separate from the Phase 1 maker-only write intent.
 IF TG_OP='UPDATE' AND OLD.entity_key='bms.agenda' AND a IS NOT NULL THEN
  DELETE FROM convay_private.studio_review_write_authority m WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
   AND m.actor_id=a AND m.tenant_id=OLD.tenant_id AND m.record_id=OLD.record_id
   AND m.root_id=OLD.payload->>'studio_root_id' AND m.version_no::text=OLD.payload->>'studio_version_no'
   AND m.old_revision=OLD.revision AND m.state_from=OLD.payload->>'approval_status' AND m.state_to=NEW.payload->>'approval_status'
   AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex') RETURNING * INTO review_token;
  IF FOUND THEN
   IF (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
    OR (NEW.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by']) IS DISTINCT FROM
       (OLD.payload-ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by'])
    OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=review_token.tenant_id AND v.root_id=review_token.root_id AND v.version_no=review_token.version_no AND v.state=review_token.state_from AND v.archived_at IS NULL)
    OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_view') THEN RAISE EXCEPTION 'Invalid exact review write authority' USING ERRCODE='42501'; END IF;
   IF review_token.state_from='Draft' THEN
    IF review_token.state_to<>'Pending Approval' OR OLD.created_by IS DISTINCT FROM a OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_submit') THEN RAISE EXCEPTION 'Invalid submission authority' USING ERRCODE='42501'; END IF;
   ELSE
    IF review_token.state_from NOT IN ('Pending Approval','Partially Approved') OR review_token.state_to NOT IN ('Partially Approved','Approved','Rejected','Revision Requested')
     OR NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_approve')
     OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=review_token.tenant_id AND r.root_id=review_token.root_id AND r.version_no=review_token.version_no AND r.user_id=a AND r.kind='to')
     OR convay_private.studio_frozen_capacity(review_token.tenant_id,review_token.root_id,review_token.version_no,a) IS NULL
     OR (review_token.state_to='Revision Requested' AND NOT convay_private.studio_user_has_grant(OLD.tenant_id,a,'agd_review')) THEN RAISE EXCEPTION 'Invalid checker authority' USING ERRCODE='42501'; END IF;
   END IF;
   RETURN NEW;
  END IF;
 END IF;
 row_data:=CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
 -- Generic document and meeting links may never be introduced for Phase 1 drafts.
 IF a IS NULL OR row_data.entity_key<>'bms.agenda' OR row_data.tenant_id IS NULL OR row_data.created_by IS DISTINCT FROM a
 OR row_data.payload->>'id' IS DISTINCT FROM row_data.record_id
 OR row_data.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(row_data.payload->>'archived_at','') IS NOT NULL THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by,NEW.payload->>'studio_root_id',NEW.payload->>'studio_version_no') IS DISTINCT FROM
 (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by,OLD.payload->>'studio_root_id',OLD.payload->>'studio_version_no') THEN
  RAISE EXCEPTION 'Studio row identity is immutable' USING ERRCODE='42501';
 END IF;
 DELETE FROM convay_private.studio_registry_write_authority m
 WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
 AND m.actor_id=a AND m.tenant_id=row_data.tenant_id AND m.record_id=row_data.record_id
 AND m.root_id=row_data.payload->>'studio_root_id' AND m.version_no::text=row_data.payload->>'studio_version_no'
 AND m.action=TG_OP AND m.payload_sha256=encode(sha256(convert_to(row_data.payload::text,'UTF8')),'hex')
 RETURNING * INTO token;
 IF NOT FOUND OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_view') OR NOT convay_private.studio_user_has_grant(token.tenant_id,a,'agd_submit') THEN
  RAISE EXCEPTION 'Studio registry change requires the authorized transaction' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' AND token.record_id=token.root_id THEN RAISE EXCEPTION 'Phase 1 root deletion unavailable' USING ERRCODE='42501'; END IF;
 RETURN row_data;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_registry_mutation() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.studio_authenticated_entry(p_operation text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; out jsonb; cap jsonb; enabled boolean; review_on boolean; a uuid:=auth.uid(); candidates uuid[];
 op text:=CASE WHEN p_operation='result' THEN p_request->'args'->>'expected_operation' ELSE p_operation END;
 frozen_route boolean:=false; has_draft boolean:=false; hint uuid; req uuid;
BEGIN
 IF a IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Authenticated envelope required' USING ERRCODE='42501';END IF;
 IF p_operation='capabilities' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
   OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
   OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   OR p_request->>'root_id' IS NOT NULL OR p_request->>'version_no' IS NOT NULL OR p_request->>'expected_revision' IS NOT NULL OR p_request->'args' IS DISTINCT FROM '{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid capability envelope' USING ERRCODE='22023';END IF;
  IF p_request->>'tenant_id' IS NOT NULL THEN
   IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid company context' USING ERRCODE='22023'; END IF;
   hint:=(p_request->>'tenant_id')::uuid;
  END IF;
  SELECT array_agg(DISTINCT m.tenant_id) INTO candidates FROM convay_private.tenant_memberships m
  WHERE m.user_id=a AND (hint IS NULL OR m.tenant_id=hint) AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view');
  IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501';END IF;
  t:=candidates[1];req:=(p_request->>'request_id')::uuid;
  cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF NOT enabled THEN cap:=cap||jsonb_build_object('enabled',false,'operations','[]'::jsonb,'template_hash_confirmation',false,'reason','Agenda Studio is not activated for this company'); END IF;
  IF enabled AND review_on THEN
   cap:=cap||jsonb_build_object('operations',(cap->'operations')||'["review_decision","comment_post","comment_reply","comments_read","version_create","version_reopen","version_archive","version_restore","version_read_exact","version_list","version_compare","notifications_resolve"]'::jsonb);
  END IF;
  IF enabled AND convay_private.studio_c05_browser_enabled(t) THEN
   cap:=cap||jsonb_build_object('private_upload_staging',true,'trusted_storage_origins',jsonb_build_array(convay_private.studio_transfer_origin()),
    'operations',(cap->'operations')||'["attachment_reserve","attachment_complete","attachment_link","attachment_unlink","attachment_read","attachment_list_library"]'::jsonb);
  END IF;
  -- The final release capability helper is installed after all dependent
  -- contracts. Partial installations stay fail-closed.
  cap:=cap||jsonb_build_object('phase2_workflow_enabled',false,'phase3_lifecycle_enabled',false,'phase3_meeting_schedule_enabled',false,'atomic_self_approval',false);
  IF to_regprocedure('convay_private.studio_release_capabilities(uuid,uuid,jsonb)') IS NOT NULL THEN
   cap:=convay_private.studio_release_capabilities(t,a,cap);
  END IF;
  RETURN jsonb_build_object('ok',true,'tenant_id',t,'actor_id',a,'request_id',req,'operation','capabilities','root_id',NULL,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',cap);
 END IF;
 IF op IN ('version_archive','version_restore') AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=p_request->>'root_id' AND v.version_no::text=p_request->>'version_no' AND v.state='Draft' AND v.created_by=a) THEN
  t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
  RETURN convay_private.studio_dispatch_draft_archive(t,p_operation,p_request);
 END IF;
 IF p_operation='draft_read' AND EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.root_id=p_request->>'root_id' AND v.state='Draft' AND v.archived_at IS NOT NULL AND v.created_by=a AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) THEN
  RETURN convay_private.studio_archived_draft_read_entry(p_request);
 END IF;
 IF op='meeting_bind_approved' THEN RETURN convay_private.studio_bind_approved_meeting(p_operation,p_request);END IF;
 IF op='meeting_bind_approved_set' THEN RETURN convay_private.studio_bind_approved_meeting_set(p_operation,p_request);END IF;
 IF op='temp_agenda_promote' THEN RETURN convay_private.studio_promote_temporary(p_operation,p_request);END IF;
 frozen_route:=op IN ('review_decision','comment_post','comment_reply','comments_read','version_create','version_reopen','version_archive','version_restore','version_read_exact','version_list','version_compare','notifications_resolve','send_submit');
 IF p_operation='draft_read' THEN
  -- An exact/current working draft is maker-only; a frozen read is participant-only.
  BEGIN
   t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
   SELECT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=p_request->>'root_id' AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL AND (p_request->>'version_no' IS NULL OR v.version_no::text=p_request->>'version_no')) INTO has_draft;
  EXCEPTION WHEN insufficient_privilege THEN t:=NULL;has_draft:=false;
  END;
  frozen_route:=NOT has_draft;
 END IF;
 IF frozen_route THEN
  IF op='send_submit' AND p_operation<>'result' THEN RAISE EXCEPTION 'Certified artifact gateway not activated' USING ERRCODE='23503';END IF;
  t:=convay_private.studio_resolve_review_context(p_operation,p_request);
  SELECT c.phase2_workflow_enabled INTO review_on FROM convay_private.studio_runtime_contract c WHERE c.singleton;
  IF p_operation<>'result' AND (NOT convay_private.studio_tenant_enabled(t) OR NOT review_on) THEN RAISE EXCEPTION 'Review workflow is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_review_entry(p_operation,p_request);
 END IF;
 -- Exact frozen reads use participant authorization, never maker draft scope.
 IF p_operation='attachment_read' AND EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.root_id=p_request->>'root_id' AND s.version_no::text=p_request->>'version_no') THEN
  RETURN convay_private.studio_frozen_attachment_read(p_request);
 END IF;
 t:=convay_private.studio_resolve_tenant_context(p_operation,p_request);
 cap:=convay_private.studio_capability_registry();enabled:=convay_private.studio_tenant_enabled(t);
 IF p_operation='result' THEN
  IF op='attachment_reserve' AND convay_private.studio_c05_browser_enabled(t) THEN
   RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
  END IF;
  RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
 END IF;
 IF op IN ('attachment_reserve','attachment_complete','attachment_link','attachment_unlink','attachment_read','attachment_list_library') THEN
  IF NOT convay_private.studio_c05_browser_enabled(t) THEN RAISE EXCEPTION 'C05 browser transport is not activated' USING ERRCODE='23503';END IF;
  RETURN convay_private.studio_c05_browser_entry(t,p_operation,p_request);
 END IF;
 IF NOT enabled OR NOT (cap->'operations' ? p_operation) THEN RAISE EXCEPTION 'Studio operation is not activated' USING ERRCODE='23503';END IF;
 RETURN convay_private.studio_dispatch_phase1(t,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION convay_private.studio_authenticated_entry(text,jsonb) TO authenticated;




-- C07: trusted render preparation and immutable verified artifact commit.
-- The renderer and its assets must be independently certified before activation.
-- This migration never enables a renderer, advertises send_submit, or grants browser access.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_submission_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE convay_private.studio_render_certifications(
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id), locale text NOT NULL CHECK(locale IN ('en','bn')),
 renderer_revision text NOT NULL CHECK(length(renderer_revision) BETWEEN 1 AND 180),
 organization jsonb NOT NULL CHECK(jsonb_typeof(organization)='object'),
 assets jsonb NOT NULL CHECK(jsonb_typeof(assets)='object'),
 enabled boolean NOT NULL DEFAULT false, PRIMARY KEY(tenant_id,locale)
);
CREATE TABLE convay_private.studio_submission_claims(
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL, request_id uuid NOT NULL,
 root_id text NOT NULL, version_no int NOT NULL, locale text NOT NULL,
 input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[0-9a-f]{64}$'),
 render_sha256 text NOT NULL CHECK(render_sha256 ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,actor_id,request_id)
);
ALTER TABLE convay_private.studio_render_certifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_submission_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_render_certifications,convay_private.studio_submission_claims FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_prepare_render(p_tenant uuid,p_request jsonb,p_locale text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=convay_private.studio_require_maker(p_tenant); req uuid; r text; ver int; exp jsonb; args jsonb; d jsonb; v convay_private.studio_versions; mode text; k text; expected jsonb; got jsonb;
 root jsonb; meta jsonb; rec jsonb; cover jsonb; actual text; p record; config convay_private.studio_render_certifications; names jsonb;
BEGIN
 IF jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k1 WHERE k1 NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid submission wire envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized submission required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid;r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;exp:=p_request->'expected_revision';args:=p_request->'args';mode:=args->>'self_approve_mode';
 PERFORM convay_private.studio_parse_revision(exp);
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k1 WHERE k1 NOT IN ('to_user_ids','cc_user_ids','subject','message','template_key','template_revision','content_sha256','item_ids','library_link_ids','staged_upload_ids','self_approve_mode'))
 OR NOT (args ? 'self_approve_mode') OR (mode IS NOT NULL AND (jsonb_typeof(args->'self_approve_mode') IS DISTINCT FROM 'string' OR mode NOT IN ('sole','partial')))
 THEN RAISE EXCEPTION 'Invalid submission wire arguments' USING ERRCODE='22023'; END IF;
 FOREACH k IN ARRAY ARRAY['to_user_ids','cc_user_ids','item_ids','library_link_ids','staged_upload_ids'] LOOP
  IF jsonb_typeof(args->k) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Missing submission manifest' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(args->k) x WHERE jsonb_typeof(x) IS DISTINCT FROM 'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 180)
  THEN RAISE EXCEPTION 'Invalid submission manifest identity' USING ERRCODE='22023'; END IF;
 END LOOP;
 IF mode IS NOT NULL AND (NOT (args->'to_user_ids' ? a::text) OR (mode='sole') IS DISTINCT FROM (jsonb_array_length(args->'to_user_ids')=1))
 THEN RAISE EXCEPTION 'Self approval mode does not match exact To set' USING ERRCODE='22023'; END IF;
 -- Same lock order as the underlying immutable request transaction.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':send_submit:'||req::text,0));
 PERFORM 1 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=r FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver AND created_by=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='42501'; END IF;
 IF v.state='Draft' THEN
  d:=convay_private.studio_read_draft(p_tenant,r,ver);
 ELSE
  IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL OR NOT EXISTS(SELECT 1 FROM convay_private.studio_requests z WHERE z.tenant_id=p_tenant AND z.root_id=r AND z.version_no=ver AND z.actor_id=a AND z.operation='send_submit' AND z.request_id=req)
  THEN RAISE EXCEPTION 'Exact original submission required' USING ERRCODE='42501'; END IF;
  SELECT content INTO STRICT d FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 END IF;
 FOREACH k IN ARRAY ARRAY['item_ids','library_link_ids','staged_upload_ids'] LOOP
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO got FROM jsonb_array_elements_text(args->k) x;
  SELECT COALESCE(jsonb_agg(x ORDER BY x COLLATE "C"),'[]') INTO expected FROM (
   SELECT e->>CASE k WHEN 'staged_upload_ids' THEN 'upload_id' ELSE 'id' END AS x
   FROM jsonb_array_elements(CASE k WHEN 'item_ids' THEN d->'items' WHEN 'library_link_ids' THEN d->'links' ELSE d->'staged_attachments' END) e
  ) ids;
  IF got IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Submission manifest changed: %',k USING ERRCODE='40001'; END IF;
 END LOOP;

 IF v.state IS DISTINCT FROM 'Draft' THEN RAISE EXCEPTION 'Draft render unavailable' USING ERRCODE='23514';END IF;
 PERFORM convay_private.studio_lock_tree(p_tenant,r,ver,exp);
 d:=convay_private.studio_read_draft(p_tenant,r,ver);root:=d->'root';meta:=root->'agenda_studio';
 PERFORM convay_private.studio_validate_progression(p_tenant,d);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(d->'items') x WHERE x->>'confidentiality' NOT IN ('Public','Internal')) THEN RAISE EXCEPTION 'Classification mapping not certified' USING ERRCODE='23503'; END IF;
 rec:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),root->>'confidentiality',args->'to_user_ids',args->'cc_user_ids');
 cover:=convay_private.studio_validate_cover(jsonb_build_object('subject',args->'subject','message',args->'message'));
 IF NULLIF(cover->>'subject','') IS NULL OR cover->>'subject' IS DISTINCT FROM meta->>'subject' OR cover->>'message' IS DISTINCT FROM meta->>'message' OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_to') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_to') x) OR
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rec->'recipients_cc') x) IS DISTINCT FROM
 (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_cc') x) THEN RAISE EXCEPTION 'Confirmed cover or recipients changed' USING ERRCODE='40001'; END IF;
 actual:=convay_private.studio_content_hash(root,d->'items',meta,d->'links',d->'staged_attachments');
 IF meta->'template_confirmed' IS DISTINCT FROM 'true'::jsonb OR meta->>'template_confirmed_revision' IS DISTINCT FROM v.revision::text OR meta->>'template_key' IS DISTINCT FROM args->>'template_key' OR
 meta->'template_revision' IS DISTINCT FROM args->'template_revision' OR actual IS DISTINCT FROM meta->>'template_confirmed_sha256' OR actual IS DISTINCT FROM args->>'content_sha256' THEN RAISE EXCEPTION 'Confirmed exact template/content required' USING ERRCODE='40001'; END IF;
 FOR p IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,r,ver,p.item_id,p.link_id);
 END LOOP;

 SELECT * INTO config FROM convay_private.studio_render_certifications WHERE tenant_id=p_tenant AND locale=p_locale AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Certified renderer unavailable' USING ERRCODE='23503';END IF;
 -- Use the same recipient metadata and exact pin metadata as the frozen snapshot.
 meta:=meta||jsonb_build_object('recipients_to',rec->'recipients_to','recipients_cc',rec->'recipients_cc','snapshots','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb);
 d:=jsonb_set(d,'{root,agenda_studio}',meta,true);
 d:=jsonb_set(d,'{links}',COALESCE((SELECT jsonb_agg(x||jsonb_build_object('sha256',l.sha256,'file_name',l.file_name,'mime_type',l.mime_type,'bytes',l.bytes,
 'version_label',(SELECT 'v'||NULLIF(e.payload->>'version_number','') FROM public.convay_entity_records e WHERE e.entity_key='bms.docversions' AND e.record_id=l.document_version_id AND e.tenant_id=p_tenant)) ORDER BY l.item_id,l.display_order,l.link_id)
 FROM jsonb_array_elements(d->'links') x JOIN convay_private.studio_attachment_link l ON l.link_id::text=x->>'id' AND l.tenant_id=p_tenant AND l.root_id=r AND l.version_no=ver),'[]'),true);
 -- Resolve immutable display identities only for referenced, currently scoped
 -- users; never fetch live names in the private rendering browser.
 SELECT COALESCE(jsonb_object_agg(u.user_id::text,u.display_name),'{}'::jsonb) INTO names
 FROM public.user_profiles u JOIN convay_private.tenant_memberships m ON m.user_id=u.user_id AND m.tenant_id=p_tenant
 WHERE u.account_status='active' AND m.membership_state='active' AND m.revoked_at IS NULL
 AND u.user_id::text IN (SELECT x->>'owner_user_id' FROM (SELECT d->'root' x UNION ALL SELECT value FROM jsonb_array_elements(d->'items')) q
 UNION SELECT x->>'presenter_user_id' FROM (SELECT d->'root' x UNION ALL SELECT value FROM jsonb_array_elements(d->'items')) q);
 IF EXISTS(SELECT 1 FROM (SELECT d->'root' x UNION ALL SELECT value FROM jsonb_array_elements(d->'items')) q
 CROSS JOIN LATERAL (VALUES(x->>'owner_user_id'),(x->>'presenter_user_id')) ids(id)
 WHERE NULLIF(ids.id,'') IS NOT NULL AND NULLIF(names->>ids.id,'') IS NULL)
 THEN RAISE EXCEPTION 'Exact scoped render display identity unavailable' USING ERRCODE='23503';END IF;
 RETURN jsonb_build_object('tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,'content',d,
 'presentation',jsonb_build_object('locale',p_locale,'renderer_revision',config.renderer_revision,'organization',config.organization,'assets',config.assets,'content_sha256',actual,'resolved_user_names',names));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_prepare_render(uuid,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_agenda_submit_verified(p_actor uuid,p_request jsonb,p_locale text,p_stage text,p_render_sha256 text DEFAULT NULL,p_storage_version text DEFAULT NULL,p_bytes_b64 text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_sub text:=current_setting('request.jwt.claim.sub',true); old_claims text:=current_setting('request.jwt.claims',true);
 t uuid; req uuid; r text; ver int; h text; render jsonb; rh text; c convay_private.studio_submission_claims; result jsonb; bytes bytea; ah text; path text;
BEGIN
 IF p_actor IS NULL OR p_locale IS NULL OR p_locale NOT IN ('en','bn') OR p_stage IS NULL OR p_stage NOT IN ('resolve','commit')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 THEN RAISE EXCEPTION 'Invalid trusted submission request' USING ERRCODE='22023';END IF;
 IF p_stage='resolve' AND (p_render_sha256 IS NOT NULL OR p_storage_version IS NOT NULL OR p_bytes_b64 IS NOT NULL)
 OR p_stage='commit' AND (p_render_sha256 IS NULL OR p_render_sha256 !~ '^[0-9a-f]{64}$' OR p_storage_version IS NULL OR length(p_storage_version) NOT BETWEEN 1 AND 180
 OR p_bytes_b64 IS NULL OR length(p_bytes_b64) NOT BETWEEN 4 AND 20971520 OR length(p_bytes_b64)%4<>0 OR p_bytes_b64 !~ '^[A-Za-z0-9+/]+={0,2}$')
 THEN RAISE EXCEPTION 'Invalid trusted artifact evidence' USING ERRCODE='22023';END IF;
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated')::text,true);
 IF auth.uid() IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'Verified actor unavailable' USING ERRCODE='42501';END IF;
 t:=convay_private.studio_resolve_tenant_context('send_submit',p_request);
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;req:=(p_request->>'request_id')::uuid;
 h:=encode(sha256(convert_to(jsonb_build_object('request',p_request,'locale',p_locale)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||p_actor::text||':send_submit:'||req::text,0));
 SELECT * INTO c FROM convay_private.studio_submission_claims WHERE tenant_id=t AND actor_id=p_actor AND request_id=req FOR UPDATE;
 IF FOUND AND (c.input_sha256 IS DISTINCT FROM h OR c.root_id IS DISTINCT FROM r OR c.version_no IS DISTINCT FROM ver OR c.locale IS DISTINCT FROM p_locale) THEN RAISE EXCEPTION 'Submission request identity conflict' USING ERRCODE='40001';END IF;
 IF c.request_id IS NOT NULL AND EXISTS(SELECT 1 FROM convay_private.studio_requests z WHERE z.tenant_id=t AND z.actor_id=p_actor AND z.request_id=req AND z.operation='send_submit') THEN
  IF p_stage='commit' THEN
   IF p_render_sha256 IS DISTINCT FROM c.render_sha256 THEN RAISE EXCEPTION 'Render identity changed' USING ERRCODE='40001';END IF;
   -- A recovery commit must describe exactly the already committed artifact.
   -- Do not depend on mutable Storage availability for a receipt lookup.
   IF NOT EXISTS(SELECT 1 FROM convay_private.studio_snapshots z
    WHERE z.tenant_id=t AND z.root_id=r AND z.version_no=ver
      AND z.artifact_sha256=encode(sha256(decode(p_bytes_b64,'base64')),'hex')
      AND z.presentation->>'storage_version'=p_storage_version
      AND z.presentation->>'render_sha256'=c.render_sha256)
   THEN RAISE EXCEPTION 'Committed artifact evidence changed' USING ERRCODE='40001';END IF;
  END IF;
  result:=jsonb_build_object('receipt',convay_private.studio_dispatch_submit(t,p_request,NULL,NULL,NULL,NULL));
 ELSE
  IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled AND phase2_submission_enabled)
  THEN RAISE EXCEPTION 'Trusted submission not activated' USING ERRCODE='42501';END IF;
  render:=convay_private.studio_prepare_render(t,p_request,p_locale);
  rh:=encode(sha256(convert_to(render::text,'UTF8')),'hex');
  IF c.request_id IS NOT NULL AND c.render_sha256 IS DISTINCT FROM rh THEN RAISE EXCEPTION 'Render source changed' USING ERRCODE='40001';END IF;
  IF p_stage='resolve' THEN
   INSERT INTO convay_private.studio_submission_claims(tenant_id,actor_id,request_id,root_id,version_no,locale,input_sha256,render_sha256)
   VALUES(t,p_actor,req,r,ver,p_locale,h,rh) ON CONFLICT DO NOTHING;
   result:=jsonb_build_object('claim',render||jsonb_build_object('render_sha256',rh));
  ELSE
   IF c.request_id IS NULL OR p_render_sha256 IS DISTINCT FROM rh THEN RAISE EXCEPTION 'Exact prepared render required' USING ERRCODE='40001';END IF;
   bytes:=decode(p_bytes_b64,'base64');ah:=encode(sha256(bytes),'hex');
   path:=t::text||'/'||encode(convert_to(r,'UTF8'),'hex')||'/'||ver::text||'/'||ah||'/print.pdf';
   result:=jsonb_build_object('receipt',convay_private.studio_dispatch_submit(t,p_request,(render->'presentation')||jsonb_build_object('artifact_sha256',ah,'render_sha256',rh),path,p_storage_version,bytes));
  END IF;
 END IF;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_submit_verified(uuid,jsonb,text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_submit_verified(uuid,jsonb,text,text,text,text,text) TO service_role;

-- The trusted submission transport must re-read the exact private Storage
-- version before and after byte verification. Browser actors cannot call this.
CREATE FUNCTION public.convay_agenda_submit_artifact_version(p_actor uuid,p_request jsonb,p_locale text,p_render_sha256 text,p_artifact_sha256 text,p_bytes bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE x jsonb; c jsonb; path text; o storage.objects;
BEGIN
 IF p_render_sha256 IS NULL OR p_render_sha256 !~ '^[0-9a-f]{64}$' OR p_artifact_sha256 IS NULL OR p_artifact_sha256 !~ '^[0-9a-f]{64}$'
 OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 15728640 THEN RAISE EXCEPTION 'Invalid artifact identity' USING ERRCODE='22023';END IF;
 x:=public.convay_agenda_submit_verified(p_actor,p_request,p_locale,'resolve');
 IF x ? 'receipt' THEN
  RETURN x;
 END IF;
 c:=x->'claim';
 IF c->>'render_sha256' IS DISTINCT FROM p_render_sha256 THEN RAISE EXCEPTION 'Render claim changed' USING ERRCODE='40001';END IF;
 path:=(c->>'tenant_id')||'/'||encode(convert_to(c->>'root_id','UTF8'),'hex')||'/'||(c->>'version_no')||'/'||p_artifact_sha256||'/print.pdf';
 IF NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id='agenda-artifacts' AND NOT b.public FOR SHARE) THEN RAISE EXCEPTION 'Private artifact bucket unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO o FROM storage.objects WHERE bucket_id='agenda-artifacts' AND name=path FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('storage_version',NULL);END IF;
 IF NULLIF(o.version,'') IS NULL OR o.metadata->>'size' IS DISTINCT FROM p_bytes::text OR o.metadata->>'mimetype' IS DISTINCT FROM 'application/pdf'
 THEN RAISE EXCEPTION 'Artifact object metadata changed' USING ERRCODE='40001';END IF;
 RETURN jsonb_build_object('storage_version',o.version);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_submit_artifact_version(uuid,jsonb,text,text,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_submit_artifact_version(uuid,jsonb,text,text,text,bigint) TO service_role;

-- C07/C08: approval-triggered publication into existing Library records.
-- No automatic tenant assignment, new privilege, broader share or activation.
-- Service fetches the immutable staged bytes, writes without overwrite to the
-- deterministic destination, re-reads the stored object, then commits evidence.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase2_publication_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE convay_private.studio_publication_policy(
 tenant_id uuid PRIMARY KEY REFERENCES convay_private.tenants(id), enabled boolean NOT NULL DEFAULT false,
 doc_type text NOT NULL CHECK(length(btrim(doc_type)) BETWEEN 1 AND 180)
);
CREATE TABLE convay_private.studio_publication_intent(
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,tenant_id uuid NOT NULL,
 entity_key text NOT NULL CHECK(entity_key IN ('bms.documents','bms.docversions','bms.doc.access')),record_id text NOT NULL,
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id)
);
ALTER TABLE convay_private.studio_publication_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_publication_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_publication_policy,convay_private.studio_publication_intent FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE convay_private.studio_publications ADD COLUMN claim_sha256 text,
 ADD COLUMN destination_version text, ADD COLUMN registration_receipt jsonb,
 ADD CONSTRAINT studio_publication_claim_hash CHECK(claim_sha256 IS NULL OR claim_sha256 ~ '^[0-9a-f]{64}$'),
 ADD CONSTRAINT studio_publication_registration_evidence CHECK((state='registered')=(destination_version IS NOT NULL AND registration_receipt IS NOT NULL));
CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid() THEN
   DELETE FROM convay_private.studio_meeting_link_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN
    PERFORM convay_private.studio_validate_meeting_pin(NEW);
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key IN ('bms.documents','bms.docversions','bms.doc.access') AND NEW.created_by=auth.uid()
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_view')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_upload')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_approve')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_share')
   AND convay_private.studio_tenant_enabled(NEW.tenant_id) THEN
   DELETE FROM convay_private.studio_publication_intent i WHERE i.transaction_id=txid_current() AND i.backend_pid=pg_backend_pid()
    AND i.actor_id=auth.uid() AND i.tenant_id=NEW.tenant_id AND i.entity_key=NEW.entity_key AND i.record_id=NEW.record_id
    AND i.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;



CREATE FUNCTION convay_private.studio_publication_owner_allowed(p_tenant uuid,p_root text,p_version int,p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT p_actor IS NOT NULL AND convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,p_actor) IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['doc_view','doc_upload','doc_approve','doc_share']) AS x(code) WHERE NOT convay_private.studio_user_has_grant(p_tenant,p_actor,x.code))
$$;
REVOKE ALL ON FUNCTION convay_private.studio_publication_owner_allowed(uuid,text,int,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_publication_claim(p_tenant uuid,p_upload uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE p convay_private.studio_publications; v convay_private.studio_versions; s convay_private.studio_snapshots; u convay_private.studio_uploads;
 policy convay_private.studio_publication_policy; candidate uuid; owner uuid; owner_name text; conf text; rank int; pins jsonb; viewers jsonb; dest text; to_count int; ok_count int;
BEGIN
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_workflow_enabled AND phase2_publication_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO policy FROM convay_private.studio_publication_policy WHERE tenant_id=p_tenant AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Existing Library policy not certified' USING ERRCODE='23503';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approved publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p.root_id AND version_no=p.version_no FOR SHARE;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p.root_id AND version_no=p.version_no FOR SHARE;
 SELECT * INTO STRICT u FROM convay_private.studio_uploads WHERE tenant_id=p_tenant AND upload_id=p_upload AND root_id=p.root_id FOR SHARE;
 SELECT count(*),count(*) FILTER(WHERE d.decision='approved') INTO to_count,ok_count FROM convay_private.studio_recipients r LEFT JOIN convay_private.studio_decisions d ON d.tenant_id=r.tenant_id AND d.root_id=r.root_id AND d.version_no=r.version_no AND d.user_id=r.user_id WHERE r.tenant_id=p_tenant AND r.root_id=p.root_id AND r.version_no=p.version_no AND r.kind='to';
 IF v.state IS DISTINCT FROM 'Approved' OR v.archived_at IS NOT NULL OR to_count<1 OR to_count<>ok_count OR u.state IS DISTINCT FROM 'verified'
 OR s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(s.content->'root',s.content->'items',s.content->'root'->'agenda_studio',s.content->'links',s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Approved immutable publication unavailable' USING ERRCODE='23514';END IF;
 SELECT jsonb_agg(x ORDER BY x->>'agenda_id',x->>'id') INTO pins FROM jsonb_array_elements(s.content->'staged_attachments') x WHERE x->>'upload_id'=p_upload::text;
 IF pins IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(pins) x WHERE x->>'sha256' IS DISTINCT FROM u.sha256 OR x->>'file_name' IS DISTINCT FROM u.file_name OR x->>'mime_type' IS DISTINCT FROM u.mime_type OR x->>'bytes' IS DISTINCT FROM u.bytes::text)
 THEN RAISE EXCEPTION 'Approved attachment pins differ' USING ERRCODE='23514';END IF;
 SELECT max(convay_private.studio_confidentiality_rank(x->>'confidentiality')) INTO rank FROM (SELECT s.content->'root' x UNION ALL SELECT value FROM jsonb_array_elements(s.content->'items') WHERE value->>'id' IN (SELECT y->>'agenda_id' FROM jsonb_array_elements(pins) y)) rows;
 -- The existing certification covers Public/Internal only; never downgrade.
 conf:=CASE WHEN rank=convay_private.studio_confidentiality_rank('Public') THEN 'Public' WHEN rank=convay_private.studio_confidentiality_rank('Internal') THEN 'Internal' ELSE NULL END;
 IF conf IS NULL THEN RAISE EXCEPTION 'Classification mapping not certified' USING ERRCODE='23503';END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id='agenda-staging' AND o.name=u.storage_path AND o.version=u.storage_version AND o.metadata->>'size'=u.bytes::text AND o.metadata->>'mimetype'=u.mime_type FOR SHARE OF o,b)
 OR NOT EXISTS(SELECT 1 FROM storage.buckets b WHERE b.id='convay-documents' AND NOT b.public AND b.file_size_limit>=u.bytes FOR SHARE)
 THEN RAISE EXCEPTION 'Exact private source or destination unavailable' USING ERRCODE='23503';END IF;
 IF s.content->'root'->>'owner_user_id' ~* '^[0-9a-f-]{36}$' THEN candidate:=(s.content->'root'->>'owner_user_id')::uuid;END IF;
 owner:=CASE WHEN convay_private.studio_publication_owner_allowed(p_tenant,p.root_id,p.version_no,candidate) THEN candidate WHEN convay_private.studio_publication_owner_allowed(p_tenant,p.root_id,p.version_no,v.created_by) THEN v.created_by END;
 IF owner IS NULL THEN RAISE EXCEPTION 'No existing authorized Library owner' USING ERRCODE='42501';END IF;
 SELECT display_name INTO STRICT owner_name FROM public.user_profiles WHERE user_id=owner AND account_status='active';
 -- Always include the owner grant. Existing unshared non-sensitive documents
 -- otherwise have tenant-wide access. Only currently eligible frozen users
 -- with existing doc_view can receive a view grant; no invented permissions.
 SELECT COALESCE(jsonb_agg(x ORDER BY x),'[]') INTO viewers FROM (
  SELECT owner x UNION SELECT r.user_id FROM convay_private.studio_recipients r
  WHERE r.tenant_id=p_tenant AND r.root_id=p.root_id AND r.version_no=p.version_no AND convay_private.studio_frozen_capacity(p_tenant,p.root_id,p.version_no,r.user_id) IS NOT NULL AND convay_private.studio_user_has_grant(p_tenant,r.user_id,'doc_view')
 ) members;
 dest:=p.document_id||'/'||p.document_version_id||'/original/'||p_upload::text;
 RETURN jsonb_build_object('tenant_id',p_tenant,'upload_id',p_upload,'root_id',p.root_id,'version_no',p.version_no,'owner_user_id',owner,'owner_name',owner_name,
 'document_id',p.document_id,'document_version_id',p.document_version_id,'doc_type',policy.doc_type,'folder_id',NULL,'confidentiality',conf,'viewers',viewers,
 'source_bucket','agenda-staging','source_path',u.storage_path,'source_version',u.storage_version,'destination_bucket','convay-documents','destination_path',dest,'sha256',u.sha256,'bytes',u.bytes,'file_name',u.file_name,'mime_type',u.mime_type,'pins',pins);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_publication_claim(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_agenda_publication_verified(p_tenant uuid,p_upload uuid,p_stage text,p_claim_sha256 text DEFAULT NULL,p_destination_version text DEFAULT NULL,p_bytes_b64 text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_sub text:=current_setting('request.jwt.claim.sub',true);old_claims text:=current_setting('request.jwt.claims',true);
 p convay_private.studio_publications; c jsonb; hash text; bytes bytea; owner uuid; name text; doc text; ver text; ref text; item jsonb; payload jsonb; key text; id text; viewer text; out jsonb;
BEGIN
 IF p_tenant IS NULL OR p_upload IS NULL OR p_stage IS NULL OR p_stage NOT IN ('resolve','commit','retry')
 OR (p_stage='resolve' AND (p_claim_sha256 IS NOT NULL OR p_destination_version IS NOT NULL OR p_bytes_b64 IS NOT NULL))
 OR (p_stage IN ('commit','retry') AND (p_claim_sha256 IS NULL OR p_claim_sha256 !~ '^[0-9a-f]{64}$'))
 OR (p_stage='commit' AND (p_destination_version IS NULL OR length(p_destination_version) NOT BETWEEN 1 AND 180 OR p_bytes_b64 IS NULL OR length(p_bytes_b64) NOT BETWEEN 4 AND 20971520 OR length(p_bytes_b64)%4<>0 OR p_bytes_b64 !~ '^[A-Za-z0-9+/]+={0,2}$'))
 OR (p_stage='retry' AND (p_destination_version IS NOT NULL OR p_bytes_b64 IS NOT NULL)) THEN RAISE EXCEPTION 'Invalid verified publication request' USING ERRCODE='22023';END IF;
 IF NOT convay_private.studio_tenant_enabled(p_tenant) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_publication_enabled AND phase2_workflow_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Approved publication unavailable' USING ERRCODE='42501';END IF;
 IF p.state='registered' THEN
  IF p_stage<>'resolve' AND p_claim_sha256 IS DISTINCT FROM p.claim_sha256 THEN RAISE EXCEPTION 'Publication claim changed' USING ERRCODE='40001';END IF;
  IF p_stage='commit' AND (p_destination_version IS DISTINCT FROM p.destination_version OR encode(sha256(decode(p_bytes_b64,'base64')),'hex') IS DISTINCT FROM p.registration_receipt->>'sha256') THEN RAISE EXCEPTION 'Publication receipt evidence changed' USING ERRCODE='40001';END IF;
  RETURN jsonb_build_object('receipt',p.registration_receipt);
 END IF;
 IF p_stage='retry' THEN
  IF p.state<>'processing' OR p.claim_sha256 IS DISTINCT FROM p_claim_sha256 THEN RAISE EXCEPTION 'Exact processing claim required' USING ERRCODE='40001';END IF;
  UPDATE convay_private.studio_publications SET state='retry',next_attempt_at=statement_timestamp()+interval '1 minute'*least(60,greatest(1,p.attempt)),safe_error='Storage or registration retry required' WHERE tenant_id=p_tenant AND upload_id=p_upload;
  RETURN jsonb_build_object('state','retry','upload_id',p_upload);
 END IF;
 c:=convay_private.studio_publication_claim(p_tenant,p_upload);hash:=encode(sha256(convert_to(c::text,'UTF8')),'hex');
 IF p_stage='resolve' THEN
  IF p.state='processing' AND p.next_attempt_at>statement_timestamp() AND p.claim_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Publication claim changed' USING ERRCODE='40001';END IF;
  IF p.state='retry' AND p.next_attempt_at>statement_timestamp() THEN RAISE EXCEPTION 'Publication retry not due' USING ERRCODE='55000';END IF;
  IF p.state<>'processing' OR p.next_attempt_at<=statement_timestamp() THEN UPDATE convay_private.studio_publications SET state='processing',attempt=attempt+1,next_attempt_at=statement_timestamp()+interval '5 minutes',claim_sha256=hash,safe_error=NULL WHERE tenant_id=p_tenant AND upload_id=p_upload;END IF;
  RETURN jsonb_build_object('claim',c||jsonb_build_object('claim_sha256',hash));
 END IF;
 IF p.state<>'processing' OR p.claim_sha256 IS DISTINCT FROM hash OR p_claim_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Exact current publication claim required' USING ERRCODE='40001';END IF;
 bytes:=decode(p_bytes_b64,'base64');
 IF octet_length(bytes)::bigint IS DISTINCT FROM (c->>'bytes')::bigint OR encode(sha256(bytes),'hex') IS DISTINCT FROM c->>'sha256'
 OR NOT EXISTS(SELECT 1 FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public WHERE o.bucket_id='convay-documents' AND o.name=c->>'destination_path' AND o.version=p_destination_version AND o.metadata->>'size'=c->>'bytes' AND o.metadata->>'mimetype'=c->>'mime_type' FOR SHARE OF o,b)
 THEN RAISE EXCEPTION 'Verified destination bytes or version mismatch' USING ERRCODE='23514';END IF;
 owner:=(c->>'owner_user_id')::uuid;name:=c->>'owner_name';doc:=p.document_id;ver:=p.document_version_id;ref:='file:'||doc||':'||ver;
 PERFORM set_config('request.jwt.claim.sub',owner::text,true);PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner,'role','authenticated')::text,true);
 IF auth.uid() IS DISTINCT FROM owner THEN RAISE EXCEPTION 'Existing Library actor unavailable' USING ERRCODE='42501';END IF;
 -- One transaction, with existing state/ownership triggers and exact scoped
 -- insertion intents. Never use upsert to replace another document or version.
 FOR item IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  jsonb_build_object('key','bms.documents','id',doc,'payload',jsonb_build_object('id',doc,'doc_id',doc,'doc_name',c->>'file_name','doc_number',doc,'doc_type',c->>'doc_type','related_meeting','','related_agenda',p.root_id,'owner',name,'version','1.0','confidentiality',c->>'confidentiality','effective_date','','expiry_date','','acknowledgement_required','No','approval_status','Approved','created_at',statement_timestamp(),'file_name',c->>'file_name','mime_type',c->>'mime_type','file_size',c->'bytes','original_file_ref',ref,'content_type','uploaded','workflow_status','Approved','current_version_id',ver,'folder_id',NULL,'studio_source_upload_id',p_upload,'studio_source_root_id',p.root_id,'studio_source_version_no',p.version_no)),
  jsonb_build_object('key','bms.docversions','id',ver,'payload',jsonb_build_object('id',ver,'version_id',ver,'document_id',doc,'document_name',c->>'file_name','version_number','1.0','change_summary','Approved agenda attachment','created_by',name,'created_at',statement_timestamp(),'approval_status','Approved','original_file_ref',ref,'snapshot_type','publish','file_size',c->'bytes','checksum',c->>'sha256','is_approved',true))
 )) LOOP
  key:=item->>'key';id:=item->>'id';payload:=item->'payload';
  INSERT INTO convay_private.studio_publication_intent VALUES(txid_current(),pg_backend_pid(),owner,p_tenant,key,id,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES(key,id,p_tenant,owner,payload);
  DELETE FROM convay_private.studio_publication_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND entity_key=key AND record_id=id;
 END LOOP;
 FOR viewer IN SELECT value FROM jsonb_array_elements_text(c->'viewers') LOOP
  id:='DA-STUDIO-'||md5(doc||':'||viewer);payload:=jsonb_build_object('id',id,'document_id',doc,'subject_type','user','subject_id',viewer,'permission','view','granted_by',name,'granted_at',statement_timestamp());
  INSERT INTO convay_private.studio_publication_intent VALUES(txid_current(),pg_backend_pid(),owner,p_tenant,'bms.doc.access',id,encode(sha256(convert_to(payload::text,'UTF8')),'hex'));
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES('bms.doc.access',id,p_tenant,owner,payload);
  DELETE FROM convay_private.studio_publication_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND entity_key='bms.doc.access' AND record_id=id;
 END LOOP;
 INSERT INTO public.convay_document_content(id,document_id,version_id,content_type,storage_path,mime_type,file_name,size)
 VALUES(ref,doc,ver,'original_file',c->>'destination_path',c->>'mime_type',c->>'file_name',(c->>'bytes')::bigint);
 IF NOT convay_private.studio_library_actor_allowed(p_tenant,owner,doc) OR NOT COALESCE(convay_private.document_scope_authorized(doc,'view'),false) THEN RAISE EXCEPTION 'Registered Library ownership not confirmed' USING ERRCODE='42501';END IF;
 out:=jsonb_build_object('state','registered','tenant_id',p_tenant,'upload_id',p_upload,'root_id',p.root_id,'version_no',p.version_no,'document_id',doc,'document_version_id',ver,'sha256',c->>'sha256','destination_path',c->>'destination_path','destination_version',p_destination_version,'registered_at',statement_timestamp());
 UPDATE convay_private.studio_publications SET state='registered',registered_at=statement_timestamp(),destination_version=p_destination_version,registration_receipt=out,safe_error=NULL WHERE tenant_id=p_tenant AND upload_id=p_upload;
 PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);PERFORM set_config('request.jwt.claims',COALESCE(old_claims,''),true);
 RETURN jsonb_build_object('receipt',out);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_publication_verified(uuid,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_publication_verified(uuid,uuid,text,text,text,text) TO service_role;

-- Trusted worker reads the exact provider version on both sides of its byte
-- readback. The claim and existing scope are checked again, not client supplied.
CREATE FUNCTION public.convay_agenda_publication_destination_version(p_tenant uuid,p_upload uuid,p_claim_sha256 text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p convay_private.studio_publications; c jsonb; v text;
BEGIN
 IF p_tenant IS NULL OR p_upload IS NULL OR p_claim_sha256 IS NULL OR p_claim_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid publication identity' USING ERRCODE='22023';END IF;
 SELECT * INTO p FROM convay_private.studio_publications WHERE tenant_id=p_tenant AND upload_id=p_upload FOR UPDATE;
 IF NOT FOUND OR p.state<>'processing' OR p.claim_sha256 IS DISTINCT FROM p_claim_sha256 THEN RAISE EXCEPTION 'Exact processing claim required' USING ERRCODE='40001';END IF;
 c:=convay_private.studio_publication_claim(p_tenant,p_upload);
 IF encode(sha256(convert_to(c::text,'UTF8')),'hex') IS DISTINCT FROM p_claim_sha256 THEN RAISE EXCEPTION 'Publication claim changed' USING ERRCODE='40001';END IF;
 SELECT o.version INTO v FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id AND NOT b.public
 WHERE o.bucket_id='convay-documents' AND o.name=c->>'destination_path' AND o.metadata->>'size'=c->>'bytes' AND o.metadata->>'mimetype'=c->>'mime_type' FOR SHARE OF o,b;
 RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_publication_destination_version(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_publication_destination_version(uuid,uuid,text) TO service_role;

-- A bounded service-only queue reader. No activation or scheduled execution
-- is installed here. The verified worker still resolves and rechecks each item.
CREATE FUNCTION public.convay_agenda_publication_due(p_limit int DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 3 THEN RAISE EXCEPTION 'Invalid publication batch limit' USING ERRCODE='22023';END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase2_publication_enabled AND phase2_workflow_enabled) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='42501';END IF;
 RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('tenant_id',q.tenant_id,'upload_id',q.upload_id) ORDER BY q.next_attempt_at,q.tenant_id,q.upload_id),'[]'::jsonb)
 FROM (SELECT p.tenant_id,p.upload_id,p.next_attempt_at FROM convay_private.studio_publications p
 JOIN convay_private.studio_publication_policy pol ON pol.tenant_id=p.tenant_id AND pol.enabled
 WHERE p.state IN ('queued','retry','processing') AND p.next_attempt_at<=statement_timestamp() AND convay_private.studio_tenant_enabled(p.tenant_id)
 ORDER BY p.next_attempt_at,p.tenant_id,p.upload_id LIMIT p_limit) q);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_publication_due(int) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_publication_due(int) TO service_role;

-- C16: permanent Studio draft from an exact reviewed temporary source.
-- The original temporary row, meeting, sessions and decisions are never rewritten.
-- No automatic recipients, approval, tenant assignment or activation.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN phase3_temporary_promotion_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE convay_private.studio_temporary_promotions(
 tenant_id uuid NOT NULL REFERENCES convay_private.tenants(id),
 source_id text NOT NULL, source_meeting_id text NOT NULL, source_revision bigint NOT NULL CHECK(source_revision>0),
 source_sha256 text NOT NULL CHECK(source_sha256~'^[0-9a-f]{64}$'),
 promoted_root_id text NOT NULL UNIQUE, promoted_version_no int NOT NULL DEFAULT 1 CHECK(promoted_version_no=1),
 actor_id uuid NOT NULL REFERENCES auth.users(id),created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(tenant_id,source_id),
 FOREIGN KEY(tenant_id,promoted_root_id,promoted_version_no) REFERENCES convay_private.studio_versions(tenant_id,root_id,version_no) ON DELETE RESTRICT
);
CREATE TABLE convay_private.studio_temporary_promotion_receipts(
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES auth.users(id),request_id uuid NOT NULL,
 source_id text NOT NULL,input_sha256 text NOT NULL CHECK(input_sha256~'^[0-9a-f]{64}$'),result jsonb NOT NULL,
 PRIMARY KEY(tenant_id,actor_id,request_id),
 FOREIGN KEY(tenant_id,source_id) REFERENCES convay_private.studio_temporary_promotions(tenant_id,source_id) ON DELETE RESTRICT
);
ALTER TABLE convay_private.studio_temporary_promotions ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.studio_temporary_promotion_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_temporary_promotions,convay_private.studio_temporary_promotion_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER studio_temp_promotion_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_temporary_promotions FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();
CREATE TRIGGER studio_temp_promotion_receipt_immutable BEFORE UPDATE OR DELETE ON convay_private.studio_temporary_promotion_receipts FOR EACH ROW EXECUTE FUNCTION convay_private.studio_immutable_receipt_event();

CREATE FUNCTION convay_private.studio_promote_temporary(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();t uuid;req uuid;sid text;mid text;args jsonb;src public.convay_entity_records;m public.convay_entity_records;
 prior convay_private.studio_temporary_promotion_receipts;prom convay_private.studio_temporary_promotions;
 conf text;body_id text;body_name text;session_id text;interaction_id text;source_hash text;input_hash text;expected bigint;
 rid text;root jsonb;meta jsonb;patch jsonb;name text;presenter text;rev bigint;result jsonb;
BEGIN
 IF a IS NULL OR p_operation NOT IN ('temp_agenda_promote','result') OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string' OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR p_request->'version_no' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Exact temporary promotion envelope required' USING ERRCODE='22023';END IF;
 sid:=p_request->>'root_id';req:=(p_request->>'request_id')::uuid;args:=p_request->'args';
 IF p_operation='result' THEN
  IF p_request->>'expected_revision' IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('lookup_request_id','expected_operation','expected_version_no'))
   OR args->>'expected_operation' IS DISTINCT FROM 'temp_agenda_promote' OR args->>'lookup_request_id' IS DISTINCT FROM req::text OR (args?'expected_version_no' AND args->'expected_version_no' IS DISTINCT FROM '1'::jsonb)
  THEN RAISE EXCEPTION 'Exact promotion receipt required' USING ERRCODE='22023';END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('temp_agenda_id','source_meeting_id')) OR args->>'temp_agenda_id' IS DISTINCT FROM sid
   OR jsonb_typeof(args->'source_meeting_id') IS DISTINCT FROM 'string' OR length(args->>'source_meeting_id') NOT BETWEEN 1 AND 180
  THEN RAISE EXCEPTION 'Exact temporary source required' USING ERRCODE='22023';END IF;
  expected:=convay_private.studio_parse_revision(p_request->'expected_revision');input_hash:=encode(sha256(convert_to(p_request::text,'UTF8')),'hex');
 END IF;
 -- Resolve the actual source tenant; a client hint never confers membership.
 SELECT tenant_id INTO t FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=sid
 AND tenant_id IS NOT NULL AND (p_request->>'tenant_id' IS NULL OR tenant_id::text=p_request->>'tenant_id');
 IF t IS NULL OR NOT convay_private.studio_user_has_grant(t,a,'agd_view') OR NOT convay_private.studio_user_has_grant(t,a,'agd_submit')
 OR NOT convay_private.studio_user_has_grant(t,a,'agd_approve') OR NOT convay_private.studio_user_has_grant(t,a,'mtg_view')
 THEN RAISE EXCEPTION 'Authorized temporary agenda required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||a::text||':temp_agenda_promote:'||req::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':temp-source:'||sid,0));
 SELECT * INTO src FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=t AND record_id=sid FOR SHARE;
 IF NOT FOUND OR src.payload->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR src.payload->>'approval_status' IS DISTINCT FROM 'Approved'
 OR src.payload?'studio_root_id' OR NULLIF(src.payload->>'archived_at','') IS NOT NULL
 OR NULLIF(src.payload->>'parent_agenda_id','') IS NOT NULL OR COALESCE(src.payload->>'agenda_level','1')<>'1'
 OR jsonb_typeof(src.payload->'approval_history') IS DISTINCT FROM 'array'
 OR src.payload->'approval_history'->-1->>'action' IS DISTINCT FROM 'approve'
 OR src.payload->'approval_history'->-1->>'status' IS DISTINCT FROM 'Approved'
 THEN RAISE EXCEPTION 'Reviewed approved temporary source required' USING ERRCODE='23514';END IF;
 mid:=COALESCE(NULLIF(src.payload->>'source_meeting_id',''),NULLIF(src.payload->>'meeting_id',''));
 session_id:=NULLIF(src.payload->>'source_session_id','');interaction_id:=NULLIF(src.payload->>'source_interaction_id','');
 IF mid IS NULL OR session_id IS NULL OR interaction_id IS NULL OR (NULLIF(src.payload->>'meeting_id','') IS NOT NULL AND src.payload->>'meeting_id' IS DISTINCT FROM mid)
 OR (p_operation<>'result' AND args->>'source_meeting_id' IS DISTINCT FROM mid)
 THEN RAISE EXCEPTION 'Exact historical meeting provenance required' USING ERRCODE='23514';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND tenant_id=t AND record_id=mid FOR SHARE;
 IF NOT FOUND OR m.payload->>'meeting_id' IS DISTINCT FROM mid OR COALESCE(m.payload->>'approval_status','') NOT IN
 ('Awaiting Minutes','Completed','Closed','Minutes Under Review','Minutes Approved','Minutes Published','Archived')
 THEN RAISE EXCEPTION 'Closed source meeting required' USING ERRCODE='23514';END IF;
 body_id:=NULLIF(m.payload->>'governance_body_id','');conf:=src.payload->>'confidentiality';
 IF body_id IS NULL OR (NULLIF(src.payload->>'governance_body_id','') IS NOT NULL AND src.payload->>'governance_body_id' IS DISTINCT FROM body_id)
 OR NOT convay_private.studio_recipient_eligible(t,a,a,body_id,conf,'cc') THEN RAISE EXCEPTION 'Current meeting/body/classification scope required' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.liveSessions' AND e.payload->>'meeting_id'=mid ORDER BY e.record_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.liveSessions' AND e.payload->>'meeting_id'=mid AND (e.tenant_id IS DISTINCT FROM t OR e.payload->>'session_status' IS DISTINCT FROM 'ended'))
 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.liveSessions' AND e.tenant_id=t AND e.record_id=session_id AND e.payload->>'meeting_id'=mid AND e.payload->>'session_status'='ended')
 OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingInteractions' AND e.tenant_id=t AND e.record_id=interaction_id AND e.created_by=src.created_by AND e.payload->>'meeting_id'=mid AND e.payload->>'agenda_id'=sid AND e.payload->>'interaction_type'='agenda_change' AND e.payload->'metadata'->'is_temporary'='true'::jsonb AND e.payload->'metadata'->>'session_id'=session_id FOR SHARE)
 THEN RAISE EXCEPTION 'Exact closed session and temporary interaction required' USING ERRCODE='23514';END IF;
 source_hash:=encode(sha256(convert_to(src.payload::text,'UTF8')),'hex');
 SELECT * INTO prior FROM convay_private.studio_temporary_promotion_receipts WHERE tenant_id=t AND actor_id=a AND request_id=req;
 SELECT * INTO prom FROM convay_private.studio_temporary_promotions WHERE tenant_id=t AND source_id=sid;
 IF prior.request_id IS NOT NULL AND (prior.source_id IS DISTINCT FROM sid OR (p_operation<>'result' AND prior.input_sha256 IS DISTINCT FROM input_hash)) THEN RAISE EXCEPTION 'Promotion request identity conflict' USING ERRCODE='40001';END IF;
 IF prom.source_id IS NOT NULL THEN
  IF prom.actor_id IS DISTINCT FROM a THEN RAISE EXCEPTION 'Private promoted lineage not available to this actor' USING ERRCODE='42501';END IF;
  IF prom.source_meeting_id IS DISTINCT FROM mid OR prom.source_revision IS DISTINCT FROM src.revision OR prom.source_sha256 IS DISTINCT FROM source_hash
  OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=prom.promoted_root_id AND v.version_no=1 AND v.created_by=a)
  THEN RAISE EXCEPTION 'Original promotion provenance changed' USING ERRCODE='40001';END IF;
 END IF;
 IF prior.request_id IS NOT NULL THEN RETURN prior.result;END IF;
 IF p_operation='result' THEN RETURN jsonb_build_object('ok',false,'committed',false,'outcome','unknown','code','UNKNOWN_COMMIT','request_id',req,'operation','temp_agenda_promote','root_id',sid,'version_no',1,'tenant_id',t,'actor_id',a,'retryable',true);END IF;
 IF src.revision IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Temporary source revision changed' USING ERRCODE='40001';END IF;
 IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_temporary_promotion_enabled)
 THEN RAISE EXCEPTION 'Temporary promotion unavailable' USING ERRCODE='42501';END IF;
 IF prom.source_id IS NULL THEN
  SELECT p.display_name INTO name FROM public.user_profiles p WHERE p.user_id=a AND p.account_status='active';
  SELECT e.payload->>'body_name' INTO body_name FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=t AND e.record_id=body_id AND e.payload->>'status'='Active';
  IF name IS NULL OR NULLIF(body_name,'') IS NULL THEN RAISE EXCEPTION 'Actor/body profile unavailable' USING ERRCODE='42501';END IF;
  -- An independently approved permanent agenda cannot inherit approvers, votes,
  -- template confirmation or meeting binding. Maker must explicitly select To.
  SELECT COALESCE(jsonb_object_agg(key,value),'{}') INTO patch FROM jsonb_each(src.payload)
  WHERE key IN ('agenda_title','meeting_type','agenda_category','submitting_division','purpose','priority','confidentiality','estimated_duration','preferred_meeting_date','voting_required','proposed_decision','financial_impact','description','background_summary') AND value<>'null'::jsonb;
  -- Legacy live temporary items store the purpose label in the category field.
  -- Preserve their immutable source. The independent Studio draft keeps its
  -- existing Governance default rather than passing an invalid category value.
  IF patch->>'agenda_category'='For Discussion' AND patch->>'purpose'='For Discussion' THEN patch:=patch-'agenda_category';END IF;
  patch:=convay_private.studio_validate_field_patch(patch,1,conf);
  IF patch->>'agenda_title' IS NULL THEN RAISE EXCEPTION 'Source title unavailable' USING ERRCODE='22023';END IF;
  IF patch?'description' THEN patch:=jsonb_set(patch,'{description}',to_jsonb(convay_private.studio_sanitize_rich_text(patch->>'description')));END IF;
  presenter:=NULLIF(src.payload->>'presenter_user_id','');
  IF presenter=a::text THEN presenter:=NULL;END IF;
  IF presenter IS NOT NULL AND (presenter!~* '^[0-9a-f-]{36}$' OR NOT convay_private.studio_recipient_eligible(t,a,presenter::uuid,body_id,conf,'cc')) THEN RAISE EXCEPTION 'Source presenter scope unavailable' USING ERRCODE='42501';END IF;
  rid:=convay_private.studio_next_root_id();
  meta:=convay_private.studio_clear_template(jsonb_build_object('business_version',1,'approved_version',NULL,'template_key','classic_board','template_revision',1,'recipients_to','[]'::jsonb,'recipients_cc','[]'::jsonb,'subject','','message','','round_version',1,'round_decisions','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'snapshots','[]'::jsonb,'staged_attachments','[]'::jsonb));
  root:=jsonb_build_object('id',rid,'agenda_id',rid,'agenda_reference',rid,'parent_agenda_id',NULL,'agenda_level',1,'display_order',1,'approval_status','Draft','meeting_id','','meeting_title','','committee',body_name,'governance_body_id',body_id,'meeting_type','','agenda_category','Governance','submitted_by',name,'submitting_division','','owner_user_id',a::text,'presenter_user_id',COALESCE(presenter,''),'purpose','For Discussion','proposed_decision','','priority','Normal','confidentiality',conf,'estimated_duration','','voting_required','No','financial_impact','','description','','background_summary','','preferred_meeting_date','','submission_date','','created_at',statement_timestamp(),'studio_root_id',rid,'studio_version_no',1,'agenda_studio',meta,
   'is_temporary',false,'source_temporary_agenda_id',sid,'source_meeting_id',mid,'source_temporary_revision',src.revision::text,'source_temporary_sha256',source_hash)||patch;
  rev:=convay_private.studio_write_agenda_row(t,rid,1,rid,'INSERT',root,NULL);
  INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,state,created_by,revision) VALUES(t,rid,1,'Draft',a,rev);
  PERFORM convay_private.studio_read_draft(t,rid,1);
  INSERT INTO convay_private.studio_temporary_promotions(tenant_id,source_id,source_meeting_id,source_revision,source_sha256,promoted_root_id,actor_id) VALUES(t,sid,mid,src.revision,source_hash,rid,a);
 ELSE
  rid:=prom.promoted_root_id;
  -- A new request is not recovery of the original historical receipt.
  -- Only the same current editable v1 can be acknowledged as an existing
  -- Draft. Do not relabel a submitted, archived or superseded agenda as Draft.
  -- Read through the existing maker-only current-draft authority, with the
  -- same root -> version lock order as C02/C12. No new grants or mutation.
  IF NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=t AND v.root_id=rid
   AND v.version_no=1 AND v.created_by=a AND v.state='Draft' AND v.archived_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM convay_private.studio_versions newer WHERE newer.tenant_id=t AND newer.root_id=rid AND newer.version_no>1))
  THEN RAISE EXCEPTION 'Existing permanent lineage is not an editable initial draft; open its authorized history' USING ERRCODE='23514';END IF;
  PERFORM convay_private.studio_lock_tree(t,rid,1,NULL);
  SELECT revision INTO STRICT rev FROM convay_private.studio_versions WHERE tenant_id=t AND root_id=rid AND version_no=1;
 END IF;
 result:=jsonb_build_object('ok',true,'committed',true,'outcome','committed','status',CASE WHEN prom.source_id IS NULL THEN 'committed' ELSE 'no_op' END,'operation','temp_agenda_promote','request_id',req,'tenant_id',t,'actor_id',a,'root_id',sid,'version_no',1,'revision',src.revision::text,'server_time',statement_timestamp(),
 'data',jsonb_build_object('promoted_agenda_id',rid,'source_temp_agenda_id',sid,'source_meeting_id',mid,'source_revision',src.revision::text,'source_unchanged',true,'source_sha256',source_hash,'promoted_revision',rev::text,'approval_status','Draft'));
 INSERT INTO convay_private.studio_temporary_promotion_receipts(tenant_id,actor_id,request_id,source_id,input_sha256,result) VALUES(t,a,req,sid,input_hash,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_promote_temporary(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- C16: exact tenant-owned live temporary agenda creation and closed review.
-- Candidate only. No membership creation, backfill, classification downgrade
-- or new activation policy. The existing C16 flag controls this path.
CREATE TABLE convay_private.studio_temporary_write_intent(
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL,entity_key text NOT NULL CHECK(entity_key IN ('bms.agenda','bms.meetingInteractions')),
 record_id text NOT NULL,action text NOT NULL CHECK(action IN ('INSERT','SUBMIT')),
 payload_sha256 text NOT NULL CHECK(payload_sha256~'^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id,action)
);
ALTER TABLE convay_private.studio_temporary_write_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_temporary_write_intent FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid() THEN
   DELETE FROM convay_private.studio_meeting_link_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN
    PERFORM convay_private.studio_validate_meeting_pin(NEW);
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key IN ('bms.documents','bms.docversions','bms.doc.access') AND NEW.created_by=auth.uid()
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_view')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_upload')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_approve')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_share')
   AND convay_private.studio_tenant_enabled(NEW.tenant_id) THEN
   DELETE FROM convay_private.studio_publication_intent i WHERE i.transaction_id=txid_current() AND i.backend_pid=pg_backend_pid()
    AND i.actor_id=auth.uid() AND i.tenant_id=NEW.tenant_id AND i.entity_key=NEW.entity_key AND i.record_id=NEW.record_id
    AND i.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  IF NEW.entity_key IN ('bms.agenda','bms.meetingInteractions') AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND convay_private.studio_tenant_enabled(NEW.tenant_id)
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit') THEN
   DELETE FROM convay_private.studio_temporary_write_intent z WHERE z.transaction_id=txid_current()
    AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id
    AND z.entity_key=NEW.entity_key AND z.record_id=NEW.record_id AND z.action='INSERT'
    AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION convay_private.studio_temporary_source_scope(p_tenant uuid,p_meeting text,p_session text,p_live boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();m public.convay_entity_records;s record;n int:=0;active_count int:=0;open_count int:=0;selected_count int:=0;
BEGIN
 IF a IS NULL OR p_tenant IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') THEN
  RAISE EXCEPTION 'Authorized temporary agenda tenant required' USING ERRCODE='42501';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=p_meeting AND tenant_id=p_tenant FOR SHARE NOWAIT;
 IF NOT FOUND OR m.payload->>'meeting_id' IS DISTINCT FROM p_meeting THEN RAISE EXCEPTION 'Exact source meeting required' USING ERRCODE='23514';END IF;
 FOR s IN SELECT record_id,payload,tenant_id FROM public.convay_entity_records WHERE entity_key='bms.liveSessions'
  AND payload->>'meeting_id'=p_meeting ORDER BY record_id FOR SHARE NOWAIT LOOP
  IF s.tenant_id IS DISTINCT FROM p_tenant THEN RAISE EXCEPTION 'Meeting session tenant mismatch' USING ERRCODE='42501';END IF;
  n:=n+1;
  IF s.payload->>'session_status'='active' THEN active_count:=active_count+1;END IF;
  IF s.payload->>'session_status' IS DISTINCT FROM 'ended' THEN open_count:=open_count+1;END IF;
  IF s.record_id=p_session AND s.payload->>'session_status'=(CASE WHEN p_live THEN 'active' ELSE 'ended' END) THEN selected_count:=selected_count+1;END IF;
 END LOOP;
 IF p_live THEN
  IF NOT convay_private.studio_tenant_enabled(p_tenant)
   OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_temporary_promotion_enabled)
   OR EXISTS(SELECT 1 FROM unnest(ARRAY['agd_submit','mtg_view','mtg_update','mtg_join']) code WHERE NOT convay_private.studio_user_has_grant(p_tenant,a,code))
   OR NOT COALESCE(a::text IN (COALESCE(NULLIF(m.payload->>'chairperson_user_id',''),m.payload->>'chairperson'),COALESCE(NULLIF(m.payload->>'secretary_user_id',''),m.payload->>'secretary')),false)
  THEN RAISE EXCEPTION 'Assigned active meeting leader required' USING ERRCODE='42501';END IF;
  IF m.payload->>'approval_status' IS DISTINCT FROM 'In Progress' OR active_count<>1 OR open_count<>1 OR selected_count<>1 THEN
   RAISE EXCEPTION 'One exact active meeting session required' USING ERRCODE='23514';END IF;
 ELSE
  IF COALESCE(m.payload->>'approval_status','') NOT IN ('Awaiting Minutes','Completed','Closed','Minutes Under Review','Minutes Approved','Minutes Published','Archived')
   OR n=0 OR open_count<>0 OR selected_count<>1 THEN RAISE EXCEPTION 'Source meeting and every session must be closed before temporary review' USING ERRCODE='23514';END IF;
 END IF;
 RETURN m.payload;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_temporary_source_scope(uuid,text,text,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_guard_temporary_lifecycle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();old_temp boolean:=false;new_temp boolean:=false;old_status text;new_status text;old_history jsonb;new_history jsonb;event jsonb;action text;name text;source uuid;mid text;sid text;
BEGIN
 -- Leave existing unscoped legacy records untouched. A temporary tenant row
 -- cannot be converted into another record type or a permanent hierarchy.
 IF TG_OP<>'INSERT' THEN old_temp:=OLD.entity_key='bms.agenda' AND OLD.tenant_id IS NOT NULL AND OLD.payload->'is_temporary'='true'::jsonb;END IF;
 IF TG_OP<>'DELETE' THEN new_temp:=NEW.entity_key='bms.agenda' AND NEW.tenant_id IS NOT NULL AND NEW.payload->'is_temporary'='true'::jsonb;END IF;
 IF TG_OP='DELETE' THEN
  IF old_temp THEN RAISE EXCEPTION 'Preserve temporary source history' USING ERRCODE='42501';END IF;RETURN OLD;
 END IF;
 IF NEW.entity_key IN ('bms.meetingAgendaLinks','bms.agenda') AND NEW.tenant_id IS NOT NULL
  AND EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=NEW.tenant_id AND e.payload->'is_temporary'='true'::jsonb
   AND e.record_id=CASE WHEN NEW.entity_key='bms.agenda' THEN NEW.payload->>'parent_agenda_id' ELSE NEW.payload->>'agenda_id' END)
 THEN RAISE EXCEPTION 'Promote temporary agenda before permanent hierarchy or scheduling' USING ERRCODE='23514';END IF;
 IF TG_OP='INSERT' OR (NOT COALESCE(old_temp,false) AND NOT COALESCE(new_temp,false)) THEN RETURN NEW;END IF;
 IF old_temp IS DISTINCT FROM new_temp OR (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
  OR (NEW.payload - ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by','archived_at','archived_by','agenda_title','description','purpose','proposed_decision','financial_impact','priority','estimated_duration','voting_required','preferred_meeting_date'])
   IS DISTINCT FROM (OLD.payload - ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by','archived_at','archived_by','agenda_title','description','purpose','proposed_decision','financial_impact','priority','estimated_duration','voting_required','preferred_meeting_date'])
 THEN RAISE EXCEPTION 'Temporary source identity is immutable' USING ERRCODE='42501';END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_temporary_promotions p WHERE p.tenant_id=OLD.tenant_id AND p.source_id=OLD.record_id) THEN
  RAISE EXCEPTION 'Promoted temporary source is immutable' USING ERRCODE='42501';END IF;
 source:=OLD.tenant_id;mid:=OLD.payload->>'meeting_id';sid:=OLD.payload->>'source_session_id';
 old_status:=OLD.payload->>'approval_status';new_status:=NEW.payload->>'approval_status';
 old_history:=COALESCE(OLD.payload->'approval_history','[]'::jsonb);new_history:=COALESCE(NEW.payload->'approval_history','[]'::jsonb);
 IF old_status='Draft' AND new_status='Pending Approval' AND old_history='[]'::jsonb THEN
  DELETE FROM convay_private.studio_temporary_write_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()
   AND z.actor_id=a AND z.tenant_id=source AND z.entity_key='bms.agenda' AND z.record_id=OLD.record_id AND z.action='SUBMIT'
   AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
  IF NOT FOUND OR OLD.created_by IS DISTINCT FROM a THEN RAISE EXCEPTION 'Initial temporary submission requires exact transaction' USING ERRCODE='42501';END IF;
  PERFORM convay_private.studio_temporary_source_scope(source,mid,sid,true);
 ELSE
  PERFORM convay_private.studio_temporary_source_scope(source,mid,sid,false);
 END IF;
 IF old_status IS DISTINCT FROM new_status THEN
  IF NOT convay_private.studio_user_has_grant(source,a,CASE new_status WHEN 'Pending Approval' THEN 'agd_submit' WHEN 'Revision Requested' THEN 'agd_review' ELSE 'agd_approve' END) THEN
   RAISE EXCEPTION 'Current tenant lifecycle permission required' USING ERRCODE='42501';END IF;
  action:=CASE new_status WHEN 'Pending Approval' THEN 'submit' WHEN 'Approved' THEN 'approve' WHEN 'Rejected' THEN 'reject'
   WHEN 'Revision Requested' THEN 'request_revision' WHEN 'Reopened' THEN 'reopen' WHEN 'Archived' THEN 'archive' WHEN 'Draft' THEN 'restore' ELSE NULL END;
  IF action IS NULL OR jsonb_typeof(old_history) IS DISTINCT FROM 'array' OR jsonb_typeof(new_history) IS DISTINCT FROM 'array'
   OR jsonb_array_length(new_history)<>jsonb_array_length(old_history)+1 OR new_history-(jsonb_array_length(new_history)-1)<>old_history
  THEN RAISE EXCEPTION 'Append exactly one temporary agenda lifecycle event' USING ERRCODE='23514';END IF;
  event:=new_history->-1;
  IF event->>'action' IS DISTINCT FROM action OR event->>'status' IS DISTINCT FROM new_status OR event->>'prev_status' IS DISTINCT FROM old_status THEN
   RAISE EXCEPTION 'Temporary decision evidence does not match transition' USING ERRCODE='23514';END IF;
  SELECT display_name INTO name FROM public.user_profiles WHERE user_id=a AND account_status='active';
  IF name IS NULL THEN RAISE EXCEPTION 'Active review actor required' USING ERRCODE='42501';END IF;
  NEW.payload:=jsonb_set(NEW.payload,'{approval_history}',old_history||jsonb_build_array(event||jsonb_build_object('by',name,'actor_id',a,'at',statement_timestamp())));
 ELSIF new_history IS DISTINCT FROM old_history THEN RAISE EXCEPTION 'Temporary history is append-only' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_temporary_lifecycle() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_a0_studio_temporary_lifecycle BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_guard_temporary_lifecycle();

-- This narrow definer boundary derives tenant, body, actor and source from the
-- existing meeting. It accepts no arbitrary row/tenant/approval payload.
CREATE FUNCTION public.convay_create_temporary_agenda(p_meeting_id text,p_session_id text,p_agenda_id text,p_interaction_id text,p_title text,p_description text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();t uuid;m jsonb;body text;name text;actor_role text;agenda jsonb;event jsonb;submitted jsonb;existing public.convay_entity_records;interaction public.convay_entity_records;at_time timestamptz:=now();
BEGIN
 IF a IS NULL OR p_meeting_id IS NULL OR p_session_id IS NULL OR p_agenda_id IS NULL OR p_interaction_id IS NULL
  OR p_meeting_id !~ '^[A-Za-z0-9_-]{1,180}$' OR p_session_id !~ '^[A-Za-z0-9_-]{1,180}$'
  OR p_agenda_id !~ '^TAGD-[A-Za-z0-9_-]{1,175}$' OR p_interaction_id !~ '^IA-[A-Za-z0-9_-]{1,177}$'
  OR p_title IS NULL OR p_title<>btrim(p_title) OR length(p_title) NOT BETWEEN 1 AND 250 OR p_description IS NULL OR length(p_description)>100000
 THEN RAISE EXCEPTION 'Exact temporary agenda arguments required' USING ERRCODE='22023';END IF;
 PERFORM convay_private.studio_validate_field_patch(jsonb_build_object('agenda_title',p_title),1,'Confidential');
 SELECT tenant_id INTO t FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=p_meeting_id;
 IF t IS NULL OR NOT convay_private.studio_user_has_grant(t,a,'agd_submit') OR NOT convay_private.studio_user_has_grant(t,a,'agd_view')
  OR NOT convay_private.studio_user_has_grant(t,a,'mtg_view') THEN RAISE EXCEPTION 'Authorized tenant meeting required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':temporary:'||p_agenda_id,0));
 SELECT * INTO existing FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_agenda_id FOR SHARE;
 SELECT * INTO interaction FROM public.convay_entity_records WHERE entity_key='bms.meetingInteractions' AND record_id=p_interaction_id FOR SHARE;
 IF existing.record_id IS NOT NULL OR interaction.record_id IS NOT NULL THEN
  IF existing.tenant_id IS DISTINCT FROM t OR interaction.tenant_id IS DISTINCT FROM t OR existing.created_by IS DISTINCT FROM a OR interaction.created_by IS DISTINCT FROM a
   OR existing.payload->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR existing.payload->>'approval_status' IS DISTINCT FROM 'Pending Approval'
   OR existing.payload->>'meeting_id' IS DISTINCT FROM p_meeting_id OR existing.payload->>'source_session_id' IS DISTINCT FROM p_session_id OR existing.payload->>'source_interaction_id' IS DISTINCT FROM p_interaction_id
   OR existing.payload->>'agenda_title' IS DISTINCT FROM p_title OR existing.payload->>'description' IS DISTINCT FROM p_description
   OR interaction.payload->>'meeting_id' IS DISTINCT FROM p_meeting_id OR interaction.payload->>'agenda_id' IS DISTINCT FROM p_agenda_id
   OR interaction.payload->>'user_id' IS DISTINCT FROM a::text OR interaction.payload->>'interaction_type' IS DISTINCT FROM 'agenda_change'
   OR interaction.payload->'metadata'->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR interaction.payload->'metadata'->>'session_id' IS DISTINCT FROM p_session_id
  THEN RAISE EXCEPTION 'Temporary request identity conflict' USING ERRCODE='40001';END IF;
  RETURN 3;
 END IF;
 m:=convay_private.studio_temporary_source_scope(t,p_meeting_id,p_session_id,true);
 body:=NULLIF(m->>'governance_body_id','');
 IF body IS NULL OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=t AND e.record_id=body AND e.payload->>'status'='Active')
 THEN RAISE EXCEPTION 'Existing active governance body required' USING ERRCODE='42501';END IF;
 SELECT display_name INTO name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF name IS NULL THEN RAISE EXCEPTION 'Active author required' USING ERRCODE='42501';END IF;
 actor_role:=CASE WHEN a::text=COALESCE(NULLIF(m->>'chairperson_user_id',''),m->>'chairperson') THEN 'Chairperson' ELSE 'Secretary' END;
 agenda:=jsonb_build_object('id',p_agenda_id,'agenda_id',p_agenda_id,'agenda_reference',p_agenda_id,'agenda_title',p_title,'meeting_id',p_meeting_id,'meeting_title',COALESCE(m->>'meeting_title',''),
  'committee',COALESCE(m->>'committee',''),'meeting_type',COALESCE(m->>'meeting_type',''),'governance_body_id',body,'agenda_category','For Discussion','submitted_by',name,'submitting_division','',
  'owner_user_id',a::text,'purpose','For Discussion','proposed_decision','','priority','Normal','confidentiality','Confidential','estimated_duration','15 min','voting_required','No','financial_impact','None',
  'submission_date',current_date,'approval_status','Draft','meeting_readiness','In Review','description',p_description,'is_temporary',true,'agenda_level',1,'created_at',at_time,'approval_history','[]'::jsonb,
  'source_meeting_id',p_meeting_id,'source_session_id',p_session_id,'source_interaction_id',p_interaction_id);
 event:=jsonb_build_object('id',p_interaction_id,'meeting_id',p_meeting_id,'agenda_id',p_agenda_id,'user_id',a::text,'interaction_type','agenda_change','content','Temporary agenda created: '||p_title,
  'metadata',jsonb_build_object('agenda_id',p_agenda_id,'is_temporary',true,'session_id',p_session_id),'created_at',at_time);
 submitted:=agenda||jsonb_build_object('approval_status','Pending Approval','updated_at',at_time,'updated_by',name,'approval_history',jsonb_build_array(jsonb_build_object('status','Pending Approval','prev_status','Draft','action','submit','by',name,'actor_role',actor_role,'at',at_time,'note','Temporary agenda — post-meeting review','reason','')));
 INSERT INTO convay_private.studio_temporary_write_intent VALUES
  (txid_current(),pg_backend_pid(),a,t,'bms.agenda',p_agenda_id,'INSERT',encode(sha256(convert_to(agenda::text,'UTF8')),'hex')),
  (txid_current(),pg_backend_pid(),a,t,'bms.agenda',p_agenda_id,'SUBMIT',encode(sha256(convert_to(submitted::text,'UTF8')),'hex')),
  (txid_current(),pg_backend_pid(),a,t,'bms.meetingInteractions',p_interaction_id,'INSERT',encode(sha256(convert_to(event::text,'UTF8')),'hex'));
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES('bms.agenda',p_agenda_id,t,a,agenda);
 UPDATE public.convay_entity_records SET payload=submitted WHERE entity_key='bms.agenda' AND record_id=p_agenda_id AND tenant_id=t;
 IF NOT FOUND THEN RAISE EXCEPTION 'Temporary submission did not persist' USING ERRCODE='40001';END IF;
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES('bms.meetingInteractions',p_interaction_id,t,a,event);
 IF EXISTS(SELECT 1 FROM convay_private.studio_temporary_write_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid())
  OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.record_id=p_agenda_id AND e.tenant_id=t AND e.created_by=a AND e.payload->>'approval_status'='Pending Approval' AND e.payload->>'source_interaction_id'=p_interaction_id AND e.payload->>'source_session_id'=p_session_id)
  OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingInteractions' AND e.record_id=p_interaction_id AND e.tenant_id=t AND e.created_by=a AND e.payload->>'meeting_id'=p_meeting_id AND e.payload->>'agenda_id'=p_agenda_id AND e.payload->'metadata'->>'session_id'=p_session_id AND e.payload->'metadata'->'is_temporary'='true'::jsonb)
 THEN RAISE EXCEPTION 'Exact temporary pair was not committed' USING ERRCODE='40001';END IF;
 RETURN 3;
END $$;
REVOKE ALL ON FUNCTION public.convay_create_temporary_agenda(text,text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_create_temporary_agenda(text,text,text,text,text,text) TO authenticated;

-- Final release capability projection. This creates no activation records,
-- does not flip runtime flags, and grants no write authority. Operations are
-- advertised only when the existing authorized tenant/configuration and
-- certified artifact prerequisites have all been independently enabled.
CREATE FUNCTION convay_private.studio_release_capabilities(p_tenant uuid,p_actor uuid,p_cap jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE c convay_private.studio_runtime_contract; ready boolean:=false; binding boolean:=false; scheduling boolean:=false;
 promotion boolean:=false; notifications boolean:=false; ops jsonb;
BEGIN
 IF p_actor IS NULL OR p_actor IS DISTINCT FROM auth.uid() OR NOT convay_private.studio_user_has_grant(p_tenant,p_actor,'agd_view')
 THEN RAISE EXCEPTION 'Exact authorized capability actor required' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT c FROM convay_private.studio_runtime_contract WHERE singleton;
 ops:=COALESCE(p_cap->'operations','[]'::jsonb)-'notifications_resolve';
 IF convay_private.studio_tenant_enabled(p_tenant) AND c.phase2_workflow_enabled AND c.phase2_submission_enabled
  AND c.phase2_publication_enabled AND convay_private.studio_c05_browser_enabled(p_tenant)
  AND (SELECT count(*) FROM convay_private.studio_render_certifications r WHERE r.tenant_id=p_tenant AND r.enabled
   AND r.organization<>'{}'::jsonb
   AND COALESCE(r.assets->>'bundle_sha256','')~'^[0-9a-f]{64}$'
   AND COALESCE(r.assets->>'css_sha256','')~'^[0-9a-f]{64}$'
   AND COALESCE(r.assets->>'font_css_sha256','')~'^[0-9a-f]{64}$'
   AND NULLIF(btrim(r.assets->>'chromium_version'),'') IS NOT NULL)=2
 THEN
  ready:=true;
  ops:=ops||'["send_submit"]'::jsonb;
  notifications:=c.phase2_notification_delivery_enabled;
  IF notifications THEN ops:=ops||'["notifications_resolve"]'::jsonb;END IF;
  binding:=c.phase3_meeting_binding_enabled AND convay_private.studio_user_has_grant(p_tenant,p_actor,'mtg_update');
  IF binding THEN
   ops:=ops||'["meeting_bind_approved","meeting_bind_approved_set"]'::jsonb;
   scheduling:=c.phase3_meeting_schedule_enabled
    AND to_regprocedure('convay_private.premeeting_actor(uuid,text)') IS NOT NULL
    AND to_regprocedure('convay_private.premeeting_manager(public.convay_entity_records)') IS NOT NULL
    AND to_regprocedure('convay_private.premeeting_roster(public.convay_entity_records)') IS NOT NULL
    AND to_regprocedure('convay_private.meeting_window(text,text,text,text)') IS NOT NULL;
  END IF;
  promotion:=c.phase3_temporary_promotion_enabled
    AND convay_private.studio_user_has_grant(p_tenant,p_actor,'agd_submit')
    AND convay_private.studio_user_has_grant(p_tenant,p_actor,'agd_approve')
    AND convay_private.studio_user_has_grant(p_tenant,p_actor,'mtg_view');
  IF promotion THEN ops:=ops||'["temp_agenda_promote"]'::jsonb;END IF;
 END IF;
 RETURN p_cap||jsonb_build_object('operations',ops,'phase2_workflow_enabled',ready,'phase3_lifecycle_enabled',ready,
  'phase3_meeting_schedule_enabled',scheduling,'atomic_self_approval',ready);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_release_capabilities(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

NOTIFY pgrst, 'reload schema';

DO $post$ BEGIN IF EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract c, LATERAL jsonb_each(to_jsonb(c)-'singleton') x WHERE x.value='true'::jsonb) OR EXISTS(SELECT 1 FROM convay_private.studio_tenant_activation) OR has_function_privilege('anon','public.convay_agenda_studio(text,jsonb)','EXECUTE') OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='convay_private' AND c.relkind='r' AND c.relname LIKE 'studio_%' AND (NOT c.relrowsecurity OR has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'))) OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='convay_private' AND p.proname LIKE 'studio_%' AND (has_function_privilege('anon',p.oid,'EXECUTE') OR (p.proname<>'studio_authenticated_entry' AND has_function_privilege('authenticated',p.oid,'EXECUTE')))) THEN RAISE EXCEPTION 'Disabled install validation failed'; END IF; END $post$;