-- SQL09 review transaction candidate. Manual review/install only, after premeeting SQL.
-- Existing minutes source/state trigger remains the authority; no legacy RPC change.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
CREATE TABLE IF NOT EXISTS convay_private.minutes_review_commands (
 actor_id uuid NOT NULL, request_id uuid NOT NULL, tenant_id uuid,
 meeting_record_id text NOT NULL, minutes_record_id text NOT NULL,
 intent jsonb NOT NULL, intent_hash text NOT NULL, receipt jsonb NOT NULL,
 PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE convay_private.minutes_review_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.minutes_review_commands FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.commit_minutes_review(
 p_tenant_id uuid,p_record_id text,p_minutes_id text,p_request_id uuid,
 p_expected_revision bigint,p_decision text,p_comment text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a uuid; m public.convay_entity_records%ROWTYPE; n public.convay_entity_records%ROWTYPE;
 prior convay_private.minutes_review_commands%ROWTYPE; intent jsonb; h text;
 target text; label text; patch jsonb; review_id text; actor_name text; at_time timestamptz;
 result jsonb; note text:=btrim(coalesce(p_comment,''));
BEGIN
 a:=convay_private.premeeting_actor(p_tenant_id,'arc_view');
 -- Match existing registry RLS for both sides of the transaction.
 IF NOT convay_private.registry_authorized('bms.minutes','update')
 OR NOT convay_private.registry_authorized('bms.reviews','create')
 OR NOT convay_private.registry_authorized('bms.reviews','read')
 THEN RAISE EXCEPTION 'Minutes and review permissions required' USING ERRCODE='42501'; END IF;
 IF p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<1
 OR coalesce(p_decision,'') NOT IN ('advance','revision')
 OR p_minutes_id IS NULL OR length(p_minutes_id) NOT BETWEEN 1 AND 180
 OR length(note)>4000 THEN RAISE EXCEPTION 'Invalid minutes review intent' USING ERRCODE='22023'; END IF;
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 SELECT * INTO n FROM public.convay_entity_records WHERE entity_key='bms.minutes'
 AND record_id=p_minutes_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id
 AND payload->>'meeting_id'=m.payload->>'meeting_id' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Minutes unavailable' USING ERRCODE='42501'; END IF;
 SELECT display_name INTO actor_name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF actor_name IS NULL THEN RAISE EXCEPTION 'Active reviewer required' USING ERRCODE='42501'; END IF;
 intent:=jsonb_build_object('tenant_id',p_tenant_id,'record_id',p_record_id,'minutes_id',p_minutes_id,
 'expected_revision',p_expected_revision,'decision',p_decision,'comment',note);
 h:=encode(sha256(convert_to(intent::text,'UTF8')),'hex');
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(a::text||':minutes-review:'||p_request_id::text,0));
 SELECT * INTO prior FROM convay_private.minutes_review_commands WHERE actor_id=a AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.intent IS DISTINCT FROM intent OR prior.intent_hash IS DISTINCT FROM h
  THEN RAISE EXCEPTION 'Minutes review request intent differs' USING ERRCODE='22023'; END IF;
  RETURN prior.receipt||'{"replayed":true}'::jsonb;
 END IF;
 IF n.revision<>p_expected_revision THEN RAISE EXCEPTION 'Stale minutes revision' USING ERRCODE='40001'; END IF;
 IF p_decision='revision' THEN
  IF n.payload->>'approval_status' NOT IN ('Under Secretary Review','Under Chairperson Review','Member Review')
  OR length(note)<10 THEN RAISE EXCEPTION 'Review-stage revision instructions required' USING ERRCODE='23514'; END IF;
  target:='Revision Requested'; label:=target;
  patch:=jsonb_build_object('approval_status',target,'revision_instructions',note);
 ELSE
  target:=CASE n.payload->>'approval_status'
   WHEN 'Draft' THEN 'Under Secretary Review' WHEN 'Revision Requested' THEN 'Under Secretary Review'
   WHEN 'Under Secretary Review' THEN 'Under Chairperson Review' WHEN 'Under Chairperson Review' THEN 'Member Review'
   WHEN 'Member Review' THEN 'Approved' WHEN 'Approved' THEN 'Signed' ELSE NULL END;
  IF target IS NULL THEN RAISE EXCEPTION 'Invalid minutes stage' USING ERRCODE='23514'; END IF;
  label:=CASE WHEN target='Under Secretary Review' THEN 'Submitted for Secretary Review' ELSE target END;
  patch:=jsonb_build_object('approval_status',target);
  IF n.payload->>'approval_status'='Revision Requested' THEN
   IF coalesce(n.payload->>'version','') !~ '^(0|[1-9][0-9]{0,3})[.](0|[1-9][0-9]{0,3})$'
   THEN RAISE EXCEPTION 'Invalid stored minutes version' USING ERRCODE='23514'; END IF;
   patch:=patch||jsonb_build_object('version',split_part(n.payload->>'version','.',1)||'.'||(split_part(n.payload->>'version','.',2)::integer+1)::text);
  END IF;
 END IF;
 at_time:=clock_timestamp();
 review_id:='REV-'||a::text||'-'||p_request_id::text;
 -- Existing source-integrity and permission triggers enforce reviewer role,
 -- source identity, version history, signing metadata and immutable content.
 UPDATE public.convay_entity_records SET payload=payload||patch WHERE entity_key='bms.minutes'
 AND record_id=p_minutes_id AND tenant_id IS NOT DISTINCT FROM p_tenant_id AND revision=p_expected_revision
 RETURNING * INTO n;
 IF NOT FOUND OR n.revision<>p_expected_revision+1 OR n.payload->>'approval_status' IS DISTINCT FROM target
 THEN RAISE EXCEPTION 'Incomplete minutes state transition' USING ERRCODE='55000'; END IF;
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
 VALUES('bms.reviews',review_id,p_tenant_id,jsonb_build_object('id',review_id,'review_id',review_id,
 'entity_type','minutes_review','meeting_id',m.payload->>'meeting_id','minutes_id',p_minutes_id,
 'reviewer',actor_name,'reviewer_user_id',a,'decision',label,'comments',note,'request_id',p_request_id,
 'created_at',at_time,'minutes_revision',n.revision));
 result:=jsonb_build_object('state','committed','request_id',p_request_id,'tenant_id',p_tenant_id,
 'record_id',p_record_id,'minutes_id',p_minutes_id,'minutes_revision',n.revision,
 'approval_status',target,'version',n.payload->>'version','review_id',review_id,'actor_id',a,'recorded_at',at_time);
 INSERT INTO convay_private.minutes_review_commands(actor_id,request_id,tenant_id,meeting_record_id,minutes_record_id,intent,intent_hash,receipt)
 VALUES(a,p_request_id,p_tenant_id,p_record_id,p_minutes_id,intent,h,result);
 RETURN result||'{"replayed":false}'::jsonb;
END $fn$;
CREATE OR REPLACE FUNCTION public.convay_commit_minutes_review(
 p_tenant_id uuid,p_record_id text,p_minutes_id text,p_request_id uuid,
 p_expected_revision bigint,p_decision text,p_comment text
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $api$
 SELECT convay_private.commit_minutes_review(p_tenant_id,p_record_id,p_minutes_id,p_request_id,p_expected_revision,p_decision,p_comment)
$api$;
REVOKE ALL ON FUNCTION convay_private.commit_minutes_review(uuid,text,text,uuid,bigint,text,text),
 public.convay_commit_minutes_review(uuid,text,text,uuid,bigint,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.commit_minutes_review(uuid,text,text,uuid,bigint,text,text),
 public.convay_commit_minutes_review(uuid,text,text,uuid,bigint,text,text) TO authenticated;
COMMIT;
