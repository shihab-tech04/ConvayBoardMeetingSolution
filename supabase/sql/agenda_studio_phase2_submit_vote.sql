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
