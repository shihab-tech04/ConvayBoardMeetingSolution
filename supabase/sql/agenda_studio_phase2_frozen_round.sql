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
