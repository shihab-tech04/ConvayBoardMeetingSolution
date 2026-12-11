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


