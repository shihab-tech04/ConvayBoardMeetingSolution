-- DF-01–18. New company-owned records use the existing registry and permissions.
-- Existing legacy records are not rewritten or placed under this command contract.
CREATE TABLE convay_private.outcome_records (
 tenant_id uuid NOT NULL, entity_key text NOT NULL, record_id text NOT NULL,
 meeting_record_id text NOT NULL, PRIMARY KEY(tenant_id,entity_key,record_id)
);
CREATE TABLE convay_private.outcome_write_authority (
 transaction_id xid8 NOT NULL, backend_pid integer NOT NULL, actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL, entity_key text NOT NULL, record_id text NOT NULL,
 operation text NOT NULL, payload_hash text NOT NULL,
 PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id)
);
CREATE TABLE convay_private.outcome_events (
 event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
 meeting_record_id text NOT NULL, entity_key text NOT NULL, record_id text NOT NULL,
 actor_id uuid NOT NULL, request_id uuid NOT NULL, action text NOT NULL,
 intent jsonb NOT NULL, before_payload jsonb, after_payload jsonb NOT NULL,
 receipt jsonb NOT NULL, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,actor_id,request_id)
);
CREATE INDEX outcome_events_record ON convay_private.outcome_events(tenant_id,entity_key,record_id,occurred_at,event_id);
ALTER TABLE convay_private.outcome_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.outcome_write_authority ENABLE ROW LEVEL SECURITY;
ALTER TABLE convay_private.outcome_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.outcome_records,convay_private.outcome_write_authority,convay_private.outcome_events
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.outcome_event_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Outcome history is immutable' USING errcode='23514'; END $$;
REVOKE ALL ON FUNCTION convay_private.outcome_event_immutable() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER outcome_event_immutable BEFORE UPDATE OR DELETE ON convay_private.outcome_events
 FOR EACH ROW EXECUTE FUNCTION convay_private.outcome_event_immutable();

CREATE FUNCTION convay_private.guard_outcome_record() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE e text; rid text; t uuid; h text;
BEGIN
 IF TG_OP='DELETE' THEN e:=OLD.entity_key; rid:=OLD.record_id; t:=OLD.tenant_id;
 ELSE e:=NEW.entity_key; rid:=NEW.record_id; t:=NEW.tenant_id; END IF;
 IF TG_OP='UPDATE' AND EXISTS(SELECT 1 FROM convay_private.outcome_records
   WHERE tenant_id=OLD.tenant_id AND entity_key=OLD.entity_key AND record_id=OLD.record_id)
   AND (NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.entity_key IS DISTINCT FROM OLD.entity_key
    OR NEW.record_id IS DISTINCT FROM OLD.record_id) THEN
  RAISE EXCEPTION 'Managed outcome identity cannot change' USING errcode='23514'; END IF;
 IF t IS NULL OR NOT EXISTS(SELECT 1 FROM convay_private.outcome_records
   WHERE tenant_id=t AND entity_key=e AND record_id=rid) THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Managed outcome history cannot be deleted' USING errcode='23514'; END IF;
 h:=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
 IF NOT EXISTS(SELECT 1 FROM convay_private.outcome_write_authority a
  WHERE a.transaction_id=pg_current_xact_id() AND a.backend_pid=pg_backend_pid()
   AND a.actor_id=auth.uid() AND a.tenant_id=t AND a.entity_key=e AND a.record_id=rid
   AND a.operation=TG_OP AND a.payload_hash=h) THEN
  RAISE EXCEPTION 'Managed outcome requires a scoped command' USING errcode='42501'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.guard_outcome_record() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_a0f_outcome_record BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.guard_outcome_record();

-- The exact payload is authorized for one transaction. The existing scoped
-- insertion guard and business transition triggers continue to run.
CREATE FUNCTION convay_private.write_outcome_record(t uuid,m text,e text,rid text,p jsonb,op text)
RETURNS public.convay_entity_records LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); result public.convay_entity_records%ROWTYPE; h text;
BEGIN
 IF a IS NULL OR op NOT IN ('INSERT','UPDATE') THEN RAISE EXCEPTION 'Invalid outcome write' USING errcode='42501'; END IF;
 h:=encode(sha256(convert_to(p::text,'UTF8')),'hex');
 IF op='INSERT' THEN
  INSERT INTO convay_private.outcome_records VALUES(t,e,rid,m);
 END IF;
 INSERT INTO convay_private.outcome_write_authority
  VALUES(pg_current_xact_id(),pg_backend_pid(),a,t,e,rid,op,h);
 IF op='INSERT' THEN
  INSERT INTO convay_private.scoped_meeting_insert_authority
   VALUES(pg_current_xact_id(),pg_backend_pid(),a,t,e,rid,h);
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
   VALUES(e,rid,t,p) RETURNING * INTO result;
  DELETE FROM convay_private.scoped_meeting_insert_authority WHERE transaction_id=pg_current_xact_id()
   AND backend_pid=pg_backend_pid() AND entity_key=e AND record_id=rid;
 ELSE
  UPDATE public.convay_entity_records SET payload=p WHERE entity_key=e AND record_id=rid AND tenant_id=t
   RETURNING * INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION 'Outcome unavailable' USING errcode='42501'; END IF;
 END IF;
 DELETE FROM convay_private.outcome_write_authority WHERE transaction_id=pg_current_xact_id()
  AND backend_pid=pg_backend_pid() AND entity_key=e AND record_id=rid;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.write_outcome_record(uuid,text,text,text,jsonb,text)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.outcome_key(k text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE k WHEN 'decision' THEN 'bms.decisions' WHEN 'resolution' THEN 'bms.resolutions'
  WHEN 'action' THEN 'bms.actionitems' END
$$;
REVOKE ALL ON FUNCTION convay_private.outcome_key(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.outcome_agenda(t uuid,mid text,aid text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF aid IS NULL OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records a
  WHERE a.tenant_id=t AND a.entity_key='bms.agenda' AND (a.record_id=aid OR a.payload->>'agenda_id'=aid))
  OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records l WHERE l.tenant_id=t
   AND l.entity_key='bms.meetingAgendaLinks' AND l.payload->>'meeting_id'=mid AND l.payload->>'agenda_id'=aid)
 THEN RAISE EXCEPTION 'Meeting agenda unavailable' USING errcode='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION convay_private.outcome_agenda(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

-- A resolution must point at an actual passed, closed round in the same
-- company and meeting. If the voting authority is not installed, fail closed.
CREATE FUNCTION convay_private.outcome_passed_vote(t uuid,mid text,round_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF round_id IS NULL OR to_regclass('convay_private.vote_rounds') IS NULL
  OR to_regclass('convay_private.vote_motions') IS NULL THEN
  RAISE EXCEPTION 'Approved voting authority unavailable' USING errcode='42501'; END IF;
 EXECUTE 'SELECT jsonb_build_object(''motion_id'',m.motion_id,''round_id'',r.round_id,
  ''agenda_id'',m.agenda_id,''proposer'',m.proposer,''seconder'',m.seconder,
  ''for'',r.for_count,''against'',r.against_count,''abstain'',r.abstain_count,''wording'',m.wording)
  FROM convay_private.vote_rounds r JOIN convay_private.vote_motions m
   ON m.tenant_id=r.tenant_id AND m.motion_id=r.motion_id
  WHERE r.tenant_id=$1 AND r.meeting_id=$2 AND r.round_id=$3 AND r.state=''Closed'' AND r.outcome=''Passed'''
  INTO result USING t,mid,round_id;
 IF result IS NULL THEN RAISE EXCEPTION 'Passed meeting vote unavailable' USING errcode='42501'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION convay_private.outcome_passed_vote(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.convay_outcome_command(
 p_tenant uuid,p_meeting text,p_kind text,p_action text,p_record text,
 p_expected_revision bigint,p_request uuid,p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); k text:=convay_private.outcome_key(p_kind); perm text; m public.convay_entity_records%ROWTYPE;
 r public.convay_entity_records%ROWTYPE; src public.convay_entity_records%ROWTYPE; prior convay_private.outcome_events%ROWTYPE;
 mid text; rid text; data jsonb; before_data jsonb; intent jsonb; receipt jsonb; vote jsonb; p jsonb:=p_payload;
 owner_id uuid; reviewer uuid; owner_name text; actor_name text; at_time timestamptz:=clock_timestamp();
 agenda text; child_id text; child_data jsonb; doc text; doc_ids jsonb; due date; pct integer; decision text;
BEGIN
 IF p_tenant IS NULL OR a IS NULL OR k IS NULL OR p_request IS NULL OR p_expected_revision IS NULL
  OR p_expected_revision<0 OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>65536 THEN
  RAISE EXCEPTION 'Invalid outcome command' USING errcode='22023'; END IF;
 perm:=CASE WHEN p_kind='decision' AND p_action='create' THEN 'dec_record'
  WHEN p_kind='decision' AND p_action='edit' THEN 'dec_record'
  WHEN p_kind='decision' AND p_action IN ('approve','defer') THEN 'dec_approve'
  WHEN p_kind='decision' AND p_action='implement' THEN 'dec_view'
  WHEN p_kind='resolution' AND p_action='create' THEN 'res_create'
  WHEN p_kind='resolution' AND p_action IN ('adopt','reject') THEN 'res_approve'
  WHEN p_kind='action' AND p_action='create' THEN 'act_create'
  WHEN p_kind='action' AND p_action IN ('progress','request_extension') THEN 'act_update'
  WHEN p_kind='action' AND p_action IN ('reassign','review_extension','review_completion','close') THEN 'act_close' END;
 IF perm IS NULL THEN RAISE EXCEPTION 'Unsupported outcome action' USING errcode='22023'; END IF;
 PERFORM convay_private.premeeting_actor(p_tenant,perm);
 IF NOT convay_private.registry_authorized(k,'read') THEN RAISE EXCEPTION 'Outcome read permission required' USING errcode='42501'; END IF;
 m:=convay_private.premeeting_root(p_tenant,p_meeting,'mtg_view'); mid:=m.payload->>'meeting_id';
 intent:=jsonb_build_object('meeting',p_meeting,'kind',p_kind,'action',p_action,'record',p_record,
  'revision',p_expected_revision,'payload',p);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||a::text||':'||p_request::text,0));
 SELECT * INTO prior FROM convay_private.outcome_events WHERE tenant_id=p_tenant AND actor_id=a AND request_id=p_request;
 IF FOUND THEN
  IF prior.intent IS DISTINCT FROM intent THEN RAISE EXCEPTION 'Outcome request reused' USING errcode='23505'; END IF;
  RETURN prior.receipt||'{"replayed":true}'::jsonb;
 END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF p_action='create' THEN
  IF p_record IS NOT NULL OR p_expected_revision<>0 OR coalesce(m.payload->>'approval_status','') NOT IN
    ('In Progress','Live','Ongoing','Awaiting Minutes','Minutes Approved','Completed','Closed') THEN
   RAISE EXCEPTION 'Meeting is not available for outcome creation' USING errcode='23514'; END IF;
  rid:=CASE p_kind WHEN 'decision' THEN 'DEC-' WHEN 'resolution' THEN 'RES-' ELSE 'ACT-' END||gen_random_uuid()::text;
  data:=jsonb_build_object('id',rid,'meeting_id',mid,'source_meeting',mid,'created_at',at_time,'created_by_user_id',a);
  IF p_kind='decision' THEN
   IF p-ARRAY['title','reference','agenda_id','type','owner_id','reviewer_id','effective_date','deadline','financial_impact'] <> '{}'::jsonb
    OR nullif(btrim(p->>'title'),'') IS NULL OR length(p->>'title')>500
    OR nullif(btrim(p->>'type'),'') IS NULL OR (p->>'owner_id') IS NULL OR (p->>'reviewer_id') IS NULL THEN
    RAISE EXCEPTION 'Invalid decision fields' USING errcode='22023'; END IF;
   owner_id:=(p->>'owner_id')::uuid; reviewer:=(p->>'reviewer_id')::uuid;
   IF reviewer=a THEN RAISE EXCEPTION 'Independent decision reviewer required' USING errcode='42501'; END IF;
   PERFORM convay_private.premeeting_member(p_tenant,owner_id);
   PERFORM convay_private.premeeting_member(p_tenant,reviewer);
   IF NOT convay_private.studio_user_has_grant(p_tenant,reviewer,'dec_approve') THEN
    RAISE EXCEPTION 'Decision reviewer is not eligible' USING errcode='42501'; END IF;
   IF p->>'agenda_id' IS NOT NULL THEN PERFORM convay_private.outcome_agenda(p_tenant,mid,p->>'agenda_id'); END IF;
   IF (p->>'effective_date' IS NOT NULL AND convay_private.report_day(p->>'effective_date') IS NULL)
    OR (p->>'deadline' IS NOT NULL AND convay_private.report_day(p->>'deadline') IS NULL) THEN
    RAISE EXCEPTION 'Invalid decision dates' USING errcode='22023'; END IF;
   SELECT display_name INTO owner_name FROM public.user_profiles WHERE user_id=owner_id;
   data:=data||jsonb_build_object('decision_id',rid,'decision_title',p->>'title','decision_reference',p->>'reference',
    'agenda_item',p->>'agenda_id','decision_type',p->>'type','decision_owner',owner_name,
    'decision_owner_user_id',owner_id,'reviewer_user_id',reviewer,'effective_date',p->>'effective_date',
    'implementation_deadline',p->>'deadline','financial_impact',p->>'financial_impact',
    'approval_status','Pending','implementation_status','Pending');
  ELSIF p_kind='resolution' THEN
   IF p-ARRAY['title','type','text','round_id','decision_id','effective_date'] <> '{}'::jsonb
    OR nullif(btrim(p->>'title'),'') IS NULL OR length(p->>'title')>500
    OR nullif(btrim(p->>'text'),'') IS NULL OR length(p->>'text')>20000 OR nullif(btrim(p->>'type'),'') IS NULL
    OR convay_private.report_day(p->>'effective_date') IS NULL THEN
    RAISE EXCEPTION 'Invalid resolution fields' USING errcode='22023'; END IF;
   vote:=convay_private.outcome_passed_vote(p_tenant,mid,(p->>'round_id')::uuid);
   PERFORM convay_private.outcome_agenda(p_tenant,mid,vote->>'agenda_id');
   IF p->>'decision_id' IS NOT NULL THEN
    SELECT * INTO src FROM public.convay_entity_records WHERE tenant_id=p_tenant AND entity_key='bms.decisions'
     AND record_id=p->>'decision_id' AND payload->>'meeting_id'=mid AND payload->>'approval_status' IN ('Approved','Implemented') FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Approved source decision unavailable' USING errcode='42501'; END IF;
   END IF;
   data:=data||jsonb_build_object('resolution_id',rid,'resolution_title',p->>'title','resolution_type',p->>'type',
    'resolution_text',p->>'text','source_decision',p->>'decision_id','source_motion',vote->>'motion_id',
    'source_vote',vote->>'round_id','agenda_item',vote->>'agenda_id','proposed_by',vote->>'proposer',
    'seconded_by',vote->>'seconder','vote_result','Passed','votes_for',vote->>'for','votes_against',vote->>'against',
    'abstentions',vote->>'abstain','effective_date',p->>'effective_date','approval_status','Pending');
  ELSE
   IF p-ARRAY['title','decision_id','resolution_id','owner_id','priority','due_date'] <> '{}'::jsonb
    OR nullif(btrim(p->>'title'),'') IS NULL OR length(p->>'title')>500
    OR coalesce(p->>'priority','') NOT IN ('Critical','High','Normal','Low')
    OR convay_private.report_day(p->>'due_date') IS NULL OR p->>'owner_id' IS NULL THEN
    RAISE EXCEPTION 'Invalid action fields' USING errcode='22023'; END IF;
   SELECT * INTO src FROM public.convay_entity_records WHERE tenant_id=p_tenant AND entity_key='bms.decisions'
    AND record_id=p->>'decision_id' AND payload->>'meeting_id'=mid AND payload->>'approval_status' IN ('Approved','Implemented') FOR SHARE;
   IF NOT FOUND OR NOT convay_private.registry_authorized('bms.decisions','read') THEN
    RAISE EXCEPTION 'Approved source decision unavailable' USING errcode='42501'; END IF;
   IF p->>'resolution_id' IS NOT NULL THEN
    PERFORM 1 FROM public.convay_entity_records WHERE tenant_id=p_tenant AND entity_key='bms.resolutions'
     AND record_id=p->>'resolution_id' AND payload->>'meeting_id'=mid AND payload->>'source_decision'=src.record_id
     AND payload->>'approval_status'='Adopted' FOR SHARE;
    IF NOT FOUND OR NOT convay_private.registry_authorized('bms.resolutions','read') THEN
     RAISE EXCEPTION 'Adopted source resolution unavailable' USING errcode='42501'; END IF;
   END IF;
   owner_id:=(p->>'owner_id')::uuid; PERFORM convay_private.premeeting_member(p_tenant,owner_id);
   IF NOT convay_private.studio_user_has_grant(p_tenant,owner_id,'act_update') THEN
    RAISE EXCEPTION 'Action owner is not eligible' USING errcode='42501'; END IF;
   SELECT display_name INTO owner_name FROM public.user_profiles WHERE user_id=owner_id;
   INSERT INTO public.convay_user_notifications(recipient_user_id,type,priority,title,message,module,destination)
    VALUES(owner_id,'assignment','medium','Action assigned','An action item has been assigned to you.',
     'Board Meeting','{"main":"home","sub":"notifications"}'::jsonb);
   data:=data||jsonb_build_object('action_id',rid,'action_title',p->>'title','source_decision',src.record_id,'source_resolution',p->>'resolution_id',
    'assigned_to',owner_name,'action_owner',owner_name,'owner_user_id',owner_id,'priority',p->>'priority',
    'due_date',p->>'due_date','progress','0%','implementation_status','Open','action_status','Open',
    'completion_status','Open','approval_status','Approved');
  END IF;
  r:=convay_private.write_outcome_record(p_tenant,p_meeting,k,rid,data,'INSERT');
 ELSE
  IF p_record IS NULL OR p_expected_revision<1 THEN RAISE EXCEPTION 'Outcome revision required' USING errcode='22023'; END IF;
  SELECT x.* INTO r FROM public.convay_entity_records x JOIN convay_private.outcome_records o
   ON o.tenant_id=x.tenant_id AND o.entity_key=x.entity_key AND o.record_id=x.record_id
   WHERE x.tenant_id=p_tenant AND x.entity_key=k AND x.record_id=p_record AND o.meeting_record_id=p_meeting FOR UPDATE OF x;
  IF NOT FOUND THEN RAISE EXCEPTION 'Managed outcome unavailable' USING errcode='42501'; END IF;
  IF r.revision<>p_expected_revision THEN RAISE EXCEPTION 'Stale outcome revision' USING errcode='40001'; END IF;
  rid:=r.record_id; before_data:=r.payload; data:=r.payload;
  IF p_kind='decision' THEN
   IF p_action='edit' THEN
    IF r.created_by IS DISTINCT FROM a OR data->>'approval_status' NOT IN ('Pending','Deferred')
     OR p-ARRAY['title','reference','agenda_id','type','owner_id','reviewer_id','effective_date','deadline','financial_impact']<>'{}'::jsonb
    THEN RAISE EXCEPTION 'Decision is not editable by this actor' USING errcode='42501'; END IF;
    IF p?'agenda_id' AND p->>'agenda_id' IS NOT NULL THEN PERFORM convay_private.outcome_agenda(p_tenant,mid,p->>'agenda_id'); END IF;
    IF p?'owner_id' THEN
     owner_id:=(p->>'owner_id')::uuid; PERFORM convay_private.premeeting_member(p_tenant,owner_id);
     SELECT display_name INTO owner_name FROM public.user_profiles WHERE user_id=owner_id;
     data:=data||jsonb_build_object('decision_owner',owner_name,'decision_owner_user_id',owner_id);
    END IF;
    IF p?'reviewer_id' THEN
     reviewer:=(p->>'reviewer_id')::uuid;
     IF reviewer=a THEN RAISE EXCEPTION 'Independent reviewer required' USING errcode='42501'; END IF;
     PERFORM convay_private.premeeting_member(p_tenant,reviewer);
     IF NOT convay_private.studio_user_has_grant(p_tenant,reviewer,'dec_approve') THEN
      RAISE EXCEPTION 'Decision reviewer is not eligible' USING errcode='42501'; END IF;
     data:=data||jsonb_build_object('reviewer_user_id',reviewer);
    END IF;
    IF (p?'title' AND (nullif(btrim(p->>'title'),'') IS NULL OR length(p->>'title')>500))
     OR (p?'type' AND nullif(btrim(p->>'type'),'') IS NULL)
     OR (p->>'effective_date' IS NOT NULL AND convay_private.report_day(p->>'effective_date') IS NULL)
     OR (p->>'deadline' IS NOT NULL AND convay_private.report_day(p->>'deadline') IS NULL) THEN
     RAISE EXCEPTION 'Invalid decision edits' USING errcode='22023'; END IF;
    IF p?'title' THEN data:=data||jsonb_build_object('decision_title',p->>'title'); END IF;
    IF p?'reference' THEN data:=data||jsonb_build_object('decision_reference',p->>'reference'); END IF;
    IF p?'agenda_id' THEN data:=data||jsonb_build_object('agenda_item',p->>'agenda_id'); END IF;
    IF p?'type' THEN data:=data||jsonb_build_object('decision_type',p->>'type'); END IF;
    IF p?'effective_date' THEN data:=data||jsonb_build_object('effective_date',p->>'effective_date'); END IF;
    IF p?'deadline' THEN data:=data||jsonb_build_object('implementation_deadline',p->>'deadline'); END IF;
    IF p?'financial_impact' THEN data:=data||jsonb_build_object('financial_impact',p->>'financial_impact'); END IF;
    data:=data||'{"approval_status":"Pending"}'::jsonb;
   ELSE
    IF p_action='implement' THEN
     IF data->>'decision_owner_user_id' IS DISTINCT FROM a::text AND
      (data->>'reviewer_user_id' IS DISTINCT FROM a::text OR r.created_by=a
       OR NOT convay_private.has_permission('dec_approve')) THEN
      RAISE EXCEPTION 'Decision owner or reviewer required' USING errcode='42501'; END IF;
    ELSIF data->>'reviewer_user_id' IS DISTINCT FROM a::text OR r.created_by=a THEN
     RAISE EXCEPTION 'Assigned independent reviewer required' USING errcode='42501'; END IF;
    IF p-ARRAY['reason']<>'{}'::jsonb OR (p_action='defer' AND nullif(btrim(p->>'reason'),'') IS NULL)
     OR (p_action IN ('approve','defer') AND data->>'approval_status'<>'Pending')
     OR (p_action='implement' AND (data->>'approval_status'<>'Approved' OR data->>'implementation_status'='Implemented')) THEN
     RAISE EXCEPTION 'Invalid decision transition' USING errcode='23514'; END IF;
    data:=data||jsonb_build_object('approval_status',CASE p_action WHEN 'approve' THEN 'Approved'
     WHEN 'defer' THEN 'Deferred' ELSE 'Approved' END,'implementation_status',CASE p_action
     WHEN 'approve' THEN 'Open' WHEN 'defer' THEN 'Deferred' ELSE 'Implemented' END,
     'reviewed_by',a,'reviewed_at',at_time,'review_reason',p->>'reason');
   END IF;
  ELSIF p_kind='resolution' THEN
   IF data->>'approval_status'<>'Pending' OR p-ARRAY['reason']<>'{}'::jsonb
    OR (p_action='reject' AND nullif(btrim(p->>'reason'),'') IS NULL) THEN
    RAISE EXCEPTION 'Invalid resolution transition' USING errcode='23514'; END IF;
   data:=data||jsonb_build_object('approval_status',CASE p_action WHEN 'adopt' THEN 'Adopted' ELSE 'Rejected' END,
    'reviewed_by',a,'reviewed_at',at_time,'review_reason',p->>'reason');
  ELSE
   IF data->>'action_status' IN ('Completed','Closed','Cancelled') THEN
    RAISE EXCEPTION 'Closed action cannot change' USING errcode='23514'; END IF;
   owner_id:=(data->>'owner_user_id')::uuid;
   IF p_action IN ('progress','request_extension') AND owner_id IS DISTINCT FROM a THEN
    RAISE EXCEPTION 'Assigned action owner required' USING errcode='42501'; END IF;
   IF p_action='reassign' THEN
    IF p-ARRAY['owner_id','reason']<>'{}'::jsonb OR nullif(btrim(p->>'reason'),'') IS NULL OR p->>'owner_id' IS NULL THEN
     RAISE EXCEPTION 'Invalid reassignment' USING errcode='22023'; END IF;
    reviewer:=(p->>'owner_id')::uuid; PERFORM convay_private.premeeting_member(p_tenant,reviewer);
    IF NOT convay_private.studio_user_has_grant(p_tenant,reviewer,'act_update') THEN
     RAISE EXCEPTION 'Action owner is not eligible' USING errcode='42501'; END IF;
    SELECT display_name INTO owner_name FROM public.user_profiles WHERE user_id=reviewer;
    data:=data||jsonb_build_object('owner_user_id',reviewer,'assigned_to',owner_name,'action_owner',owner_name);
    IF reviewer<>owner_id THEN
     data:=data-'completion_review_id';
     IF data->>'action_status' IN ('Awaiting Completion Review','Completion Approved') THEN
      data:=data||jsonb_build_object('action_status','In Progress','implementation_status','In Progress','completion_status','In Progress');
     END IF;
     INSERT INTO public.convay_user_notifications(recipient_user_id,type,priority,title,message,module,destination)
      VALUES(reviewer,'assignment','medium','Action assigned','An action item has been assigned to you.',
       'Board Meeting','{"main":"home","sub":"notifications"}'::jsonb);
    END IF;
   ELSIF p_action='progress' THEN
    IF p-ARRAY['percent','note','document_ids']<>'{}'::jsonb OR jsonb_typeof(p->'percent') IS DISTINCT FROM 'number'
     OR coalesce(p->>'percent','') !~ '^[0-9]{1,3}$' OR nullif(btrim(p->>'note'),'') IS NULL
     OR length(p->>'note')>4000 THEN RAISE EXCEPTION 'Invalid progress update' USING errcode='22023'; END IF;
    pct:=(p->>'percent')::integer;
    IF pct NOT BETWEEN 0 AND 100 THEN RAISE EXCEPTION 'Invalid progress percent' USING errcode='22023'; END IF;
    doc_ids:=coalesce(p->'document_ids','[]'::jsonb);
    IF jsonb_typeof(doc_ids)<>'array' OR jsonb_array_length(doc_ids)>20 THEN
     RAISE EXCEPTION 'Invalid document references' USING errcode='22023'; END IF;
    FOR doc IN SELECT jsonb_array_elements_text(doc_ids) LOOP
     IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records d WHERE d.tenant_id=p_tenant AND d.entity_key='bms.documents'
      AND (d.record_id=doc OR d.payload->>'doc_id'=doc)) OR convay_private.document_scope_authorized(doc,'view') IS NOT TRUE THEN
      RAISE EXCEPTION 'Document unavailable' USING errcode='42501'; END IF;
    END LOOP;
    IF NOT convay_private.registry_authorized('bms.progressupdates','create') THEN
     RAISE EXCEPTION 'Progress permission required' USING errcode='42501'; END IF;
    child_id:='PRG-'||gen_random_uuid()::text;
    child_data:=jsonb_build_object('id',child_id,'update_id',child_id,'meeting_id',mid,'action_id',rid,
     'updated_by_user_id',a,'updated_by',actor_name,'progress',pct::text||'%','notes',p->>'note',
     'document_ids',doc_ids,'created_at',at_time);
    PERFORM convay_private.write_outcome_record(p_tenant,p_meeting,'bms.progressupdates',child_id,child_data,'INSERT');
    data:=data-'completion_review_id';
    data:=data||jsonb_build_object('progress',pct::text||'%','action_status',CASE WHEN pct=100 THEN 'Awaiting Completion Review' ELSE 'In Progress' END,
     'implementation_status',CASE WHEN pct=100 THEN 'Awaiting Completion Review' ELSE 'In Progress' END,
     'completion_status',CASE WHEN pct=100 THEN 'Awaiting Completion Review' ELSE 'In Progress' END);
   ELSIF p_action='request_extension' THEN
    due:=convay_private.report_day(p->>'due_date');
    IF p-ARRAY['due_date','reason']<>'{}'::jsonb OR due IS NULL OR due<=convay_private.report_day(data->>'due_date')
     OR nullif(btrim(p->>'reason'),'') IS NULL OR data->>'pending_extension_id' IS NOT NULL THEN
     RAISE EXCEPTION 'Invalid extension request' USING errcode='22023'; END IF;
    child_id:='EXT-'||gen_random_uuid()::text;
    child_data:=jsonb_build_object('id',child_id,'meeting_id',mid,'action_id',rid,'requested_by',a,
     'requested_due_date',due,'reason',p->>'reason','status','Pending','created_at',at_time);
    PERFORM convay_private.write_outcome_record(p_tenant,p_meeting,'bms.extensions',child_id,child_data,'INSERT');
    data:=data||jsonb_build_object('pending_extension_id',child_id);
   ELSIF p_action='review_extension' THEN
    IF a=owner_id OR p-ARRAY['accept','reason']<>'{}'::jsonb OR jsonb_typeof(p->'accept') IS DISTINCT FROM 'boolean'
     OR nullif(btrim(p->>'reason'),'') IS NULL OR data->>'pending_extension_id' IS NULL THEN
     RAISE EXCEPTION 'Independent extension review required' USING errcode='42501'; END IF;
    SELECT * INTO src FROM public.convay_entity_records WHERE tenant_id=p_tenant AND entity_key='bms.extensions'
     AND record_id=data->>'pending_extension_id' AND payload->>'action_id'=rid AND payload->>'status'='Pending' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Extension request unavailable' USING errcode='42501'; END IF;
    child_data:=src.payload||jsonb_build_object('status',CASE WHEN (p->>'accept')::boolean THEN 'Approved' ELSE 'Rejected' END,
     'reviewed_by',a,'reviewed_at',at_time,'review_reason',p->>'reason');
    PERFORM convay_private.write_outcome_record(p_tenant,p_meeting,'bms.extensions',src.record_id,child_data,'UPDATE');
    data:=data-'pending_extension_id';
    IF (p->>'accept')::boolean THEN data:=data||jsonb_build_object('due_date',src.payload->>'requested_due_date'); END IF;
   ELSIF p_action='review_completion' THEN
    IF a=owner_id OR data->>'action_status' IS DISTINCT FROM 'Awaiting Completion Review'
     OR p-ARRAY['accept','reason']<>'{}'::jsonb OR jsonb_typeof(p->'accept') IS DISTINCT FROM 'boolean'
     OR nullif(btrim(p->>'reason'),'') IS NULL THEN
     RAISE EXCEPTION 'Independent completion review required' USING errcode='42501'; END IF;
    child_id:='CMP-'||gen_random_uuid()::text;
    child_data:=jsonb_build_object('id',child_id,'meeting_id',mid,'action_id',rid,'reviewed_by',a,
     'accepted',p->'accept','reason',p->>'reason','created_at',at_time);
    PERFORM convay_private.write_outcome_record(p_tenant,p_meeting,'bms.completions',child_id,child_data,'INSERT');
    data:=data||jsonb_build_object('completion_review_id',child_id,
     'action_status',CASE WHEN (p->>'accept')::boolean THEN 'Completion Approved' ELSE 'In Progress' END,
     'implementation_status',CASE WHEN (p->>'accept')::boolean THEN 'Completion Approved' ELSE 'In Progress' END,
     'completion_status',CASE WHEN (p->>'accept')::boolean THEN 'Completion Approved' ELSE 'In Progress' END);
   ELSIF p_action='close' THEN
    IF a=owner_id OR data->>'action_status' IS DISTINCT FROM 'Completion Approved'
     OR data->>'pending_extension_id' IS NOT NULL OR p<>'{}'::jsonb THEN
     RAISE EXCEPTION 'Approved completion and independent closer required' USING errcode='42501'; END IF;
    data:=data||jsonb_build_object('action_status','Completed','implementation_status','Completed','completion_status','Completed',
     'completion_date',at_time::date,'closed_by',a,'closed_at',at_time);
   END IF;
  END IF;
  data:=data||jsonb_build_object('updated_at',at_time,'updated_by',a);
  r:=convay_private.write_outcome_record(p_tenant,p_meeting,k,rid,data,'UPDATE');
 END IF;
 receipt:=jsonb_build_object('kind',p_kind,'recordId',rid,'meetingId',mid,'revision',r.revision,'status',
  coalesce(r.payload->>'action_status',r.payload->>'approval_status'),'replayed',false);
 INSERT INTO convay_private.outcome_events(tenant_id,meeting_record_id,entity_key,record_id,actor_id,request_id,
  action,intent,before_payload,after_payload,receipt)
  VALUES(p_tenant,p_meeting,k,rid,a,p_request,p_action,intent,before_data,r.payload,receipt);
 RETURN receipt;
END $$;
REVOKE ALL ON FUNCTION public.convay_outcome_command(uuid,text,text,text,text,bigint,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_outcome_command(uuid,text,text,text,text,bigint,uuid,jsonb) TO authenticated;

-- Read the same scoped records used by the commands. Filters and sorting use
-- projected fields only, and linked document metadata is checked separately.
CREATE FUNCTION public.convay_outcome_register(
 p_tenant uuid,p_kind text,p_record text DEFAULT NULL,p_search text DEFAULT NULL,
 p_filters jsonb DEFAULT '{}'::jsonb,p_from date DEFAULT NULL,p_to date DEFAULT NULL,
 p_sort text DEFAULT 'title',p_offset integer DEFAULT 0,p_limit integer DEFAULT 100
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE k text:=convay_private.outcome_key(p_kind); permission text; fields text[]; result jsonb; detail jsonb;
BEGIN
 permission:=CASE p_kind WHEN 'decision' THEN 'dec_view' WHEN 'resolution' THEN 'res_view' WHEN 'action' THEN 'act_view' END;
 IF p_tenant IS NULL OR k IS NULL OR permission IS NULL THEN RAISE EXCEPTION 'Outcome scope required' USING errcode='42501'; END IF;
 PERFORM convay_private.premeeting_actor(p_tenant,permission);
 IF NOT convay_private.registry_authorized(k,'read') THEN RAISE EXCEPTION 'Outcome access denied' USING errcode='42501'; END IF;
 fields:=CASE p_kind
  WHEN 'decision' THEN ARRAY['decision_id','decision_title','decision_reference','meeting_id','source_meeting','agenda_item',
   'decision_type','decision_owner','decision_owner_user_id','reviewer_user_id','effective_date','implementation_deadline',
   'financial_impact','implementation_status','approval_status','created_at','updated_at','reviewed_by','reviewed_at','review_reason']
  WHEN 'resolution' THEN ARRAY['resolution_id','resolution_title','resolution_type','resolution_text','meeting_id',
   'source_meeting','source_decision','source_motion','source_vote','agenda_item','proposed_by','seconded_by','vote_result',
   'votes_for','votes_against','abstentions','effective_date','approval_status','created_at','updated_at','reviewed_by','reviewed_at','review_reason']
  ELSE ARRAY['action_id','action_title','meeting_id','source_meeting','source_decision','source_resolution','assigned_to','action_owner','owner_user_id',
   'priority','due_date','completion_date','progress','implementation_status','action_status','completion_status','approval_status',
   'pending_extension_id','completion_review_id','created_at','updated_at','closed_by','closed_at'] END;
 IF p_offset IS NULL OR p_offset<0 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500
  OR p_sort IS NULL OR p_sort NOT IN ('title','date','priority','status')
  OR length(coalesce(p_search,''))>200 OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>p_to)
  OR jsonb_typeof(p_filters) IS DISTINCT FROM 'object' THEN
  RAISE EXCEPTION 'Invalid outcome register filters' USING errcode='22023'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(p_filters) f WHERE NOT (f.key=ANY(fields))
  OR jsonb_typeof(f.value)<>'string' OR length(f.value #>> '{}')>300) THEN
  RAISE EXCEPTION 'Invalid outcome register dimensions' USING errcode='22023'; END IF;
 WITH projected AS (
  SELECT r.record_id,r.revision,
   coalesce((SELECT jsonb_object_agg(f,r.payload->f) FROM unnest(fields) f WHERE r.payload ? f),'{}'::jsonb)
    ||jsonb_build_object('id',r.record_id,'revision',r.revision) AS row,
   coalesce(r.payload->>'decision_title',r.payload->>'resolution_title',r.payload->>'action_title','') AS title,
   coalesce(r.payload->>'due_date',r.payload->>'effective_date',r.payload->>'created_at','') AS day,
   coalesce(r.payload->>'action_status',r.payload->>'approval_status','') AS status,
   coalesce(r.payload->>'priority','') AS priority
  FROM public.convay_entity_records r WHERE r.tenant_id=p_tenant AND r.entity_key=k
   AND (p_record IS NULL OR r.record_id=p_record)
 ), filtered AS (
  SELECT * FROM projected WHERE (nullif(btrim(p_search),'') IS NULL OR strpos(lower(row::text),lower(btrim(p_search)))>0)
   AND (p_from IS NULL OR convay_private.report_day(left(day,10))>=p_from)
   AND (p_to IS NULL OR convay_private.report_day(left(day,10))<=p_to)
   AND NOT EXISTS(SELECT 1 FROM jsonb_each_text(p_filters) f WHERE lower(coalesce(row->>f.key,''))<>lower(btrim(f.value)))
 ), ranked AS (
  SELECT *,row_number() OVER(ORDER BY
   CASE WHEN p_sort='priority' THEN array_position(ARRAY['Critical','High','Normal','Low'],priority) END NULLS LAST,
   CASE WHEN p_sort='date' THEN day END NULLS LAST,
   CASE WHEN p_sort='status' THEN status END NULLS LAST,lower(title),record_id) AS rn FROM filtered
 ), page AS (SELECT * FROM ranked WHERE rn>p_offset AND rn<=p_offset::bigint+p_limit)
 SELECT jsonb_build_object('kind',p_kind,'tenantId',p_tenant,'total',(SELECT count(*) FROM filtered),
  'rows',coalesce((SELECT jsonb_agg(row ORDER BY rn) FROM page),'[]'::jsonb)) INTO result;
 IF p_record IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records WHERE tenant_id=p_tenant AND entity_key=k AND record_id=p_record) THEN
   RAISE EXCEPTION 'Outcome unavailable' USING errcode='42501'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('action',e.action,'actorId',e.actor_id,'at',e.occurred_at,
    'revision',e.receipt->'revision','reason',coalesce(e.intent->'payload'->>'reason',e.after_payload->>'review_reason'),
    'previousOwner',coalesce(e.before_payload->>'owner_user_id',e.before_payload->>'decision_owner_user_id'),
    'owner',coalesce(e.after_payload->>'owner_user_id',e.after_payload->>'decision_owner_user_id'),
    'previousDueDate',e.before_payload->>'due_date','dueDate',e.after_payload->>'due_date',
    'status',coalesce(e.after_payload->>'action_status',e.after_payload->>'approval_status'))
    ORDER BY e.occurred_at,e.event_id),'[]'::jsonb) INTO detail
   FROM convay_private.outcome_events e WHERE e.tenant_id=p_tenant AND e.entity_key=k AND e.record_id=p_record;
  result:=result||jsonb_build_object('history',detail);
  IF p_kind='action' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.record_id,'kind',r.entity_key,
     'record',CASE WHEN r.entity_key='bms.progressupdates' THEN
      (r.payload-ARRAY['document_ids'])||jsonb_build_object('document_ids',coalesce((
       SELECT jsonb_agg(d) FROM jsonb_array_elements_text(coalesce(r.payload->'document_ids','[]'::jsonb)) d
        WHERE convay_private.document_scope_authorized(d,'view')),'[]'::jsonb))
      ELSE r.payload END) ORDER BY r.created_at,r.record_id),'[]'::jsonb) INTO detail
    FROM public.convay_entity_records r JOIN convay_private.outcome_records o
     ON o.tenant_id=r.tenant_id AND o.entity_key=r.entity_key AND o.record_id=r.record_id
    WHERE r.tenant_id=p_tenant AND r.entity_key IN ('bms.progressupdates','bms.extensions','bms.completions')
     AND r.payload->>'action_id'=p_record;
   result:=result||jsonb_build_object('updates',detail);
  END IF;
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_outcome_register(uuid,text,text,text,jsonb,date,date,text,integer,integer)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_outcome_register(uuid,text,text,text,jsonb,date,date,text,integer,integer) TO authenticated;
