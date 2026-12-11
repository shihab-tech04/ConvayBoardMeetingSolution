-- Exact hosted migration 20261209040223; source replay transaction wrapper only.
-- Isolated real Auth REST install/read/rollback/reinstall: run 48224596511 PASS.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-sql03-template-runtime-validation'));
SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('convay-premeeting-batch'));
DO $preflight$
BEGIN
 IF pg_catalog.to_regprocedure('convay_private.validate_staged_participant_roster(jsonb,uuid,boolean)') IS NOT NULL
 OR pg_catalog.to_regprocedure('convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean)') IS NOT NULL
 OR pg_catalog.to_regprocedure('convay_private.premeeting_actor(uuid,text)') IS NOT NULL
 OR pg_catalog.to_regprocedure('convay_private.premeeting_member(uuid,uuid)') IS NOT NULL
 OR pg_catalog.to_regprocedure('convay_private.premeeting_root(uuid,text,text)') IS NOT NULL
 OR pg_catalog.to_regprocedure('convay_private.premeeting_manager(public.convay_entity_records)') IS NOT NULL
 OR pg_catalog.to_regprocedure('convay_private.premeeting_roster(public.convay_entity_records)') IS NOT NULL
 OR pg_catalog.to_regprocedure('convay_private.read_premeeting_roster(uuid,text)') IS NOT NULL
 OR pg_catalog.to_regprocedure('public.convay_read_premeeting_roster(uuid,text)') IS NOT NULL THEN
  RAISE EXCEPTION 'Read-only roster candidate object already exists; refuse replacement' USING ERRCODE='55000';
 END IF;
 IF pg_catalog.to_regprocedure('convay_private.has_permission(text)') IS NULL
 OR pg_catalog.to_regprocedure('convay_private.legacy_unscoped_authorized()') IS NULL THEN
  RAISE EXCEPTION 'Required existing authorization helper missing' USING ERRCODE='55000';
 END IF;
END $preflight$;
CREATE FUNCTION convay_private.validate_staged_participant_roster(
 p_value jsonb,p_tenant_id uuid,p_require_roster boolean
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $roster$
DECLARE
 rows_json jsonb; item jsonb; uid uuid; attendance text;
 required_count int:=0; quorum_count int:=0;
BEGIN
 IF p_tenant_id IS NULL OR p_require_roster IS NULL OR
    pg_catalog.jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN
   RAISE EXCEPTION 'Canonical participant roster JSON text required' USING ERRCODE='23514';
 END IF;
 BEGIN
   rows_json:=(p_value#>>'{}')::jsonb;
 EXCEPTION WHEN invalid_text_representation THEN
   RAISE EXCEPTION 'Invalid roster JSON' USING ERRCODE='23514';
 END;
 IF pg_catalog.jsonb_typeof(rows_json) IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Invalid roster shape' USING ERRCODE='23514';
 END IF;
 IF pg_catalog.jsonb_array_length(rows_json)>200 OR
    (p_require_roster AND pg_catalog.jsonb_array_length(rows_json)=0) THEN
   RAISE EXCEPTION 'Invalid roster size' USING ERRCODE='23514';
 END IF;
 IF EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(rows_json) a
   WHERE pg_catalog.jsonb_typeof(a.value) IS DISTINCT FROM 'object'
      OR pg_catalog.jsonb_typeof(a.value->'user_id') IS DISTINCT FROM 'string'
      OR coalesce(a.value->>'user_id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 OR (SELECT count(DISTINCT a.value->>'user_id') FROM pg_catalog.jsonb_array_elements(rows_json) a)
    <>pg_catalog.jsonb_array_length(rows_json) THEN
   RAISE EXCEPTION 'Invalid or repeated participant identity' USING ERRCODE='23514';
 END IF;
 FOR item IN SELECT a.value FROM pg_catalog.jsonb_array_elements(rows_json) a ORDER BY a.value->>'user_id' LOOP
   IF coalesce(item->>'participant_type','') NOT IN ('Chairperson','Meeting Secretary','Member','Presenter','Invitee','Observer','Organizer')
      OR coalesce(item->>'member_category','') NOT IN ('quorum','general')
      OR pg_catalog.jsonb_typeof(item->'is_required') IS DISTINCT FROM 'boolean'
      OR pg_catalog.jsonb_typeof(item->'voting_eligible') IS DISTINCT FROM 'boolean'
      OR pg_catalog.jsonb_typeof(item->'quorum_eligible') IS DISTINCT FROM 'boolean'
      OR (item ? 'allow_proxy' AND pg_catalog.jsonb_typeof(item->'allow_proxy') IS DISTINCT FROM 'boolean')
      OR pg_catalog.jsonb_typeof(item->'selection_sources') IS DISTINCT FROM 'array' THEN
     RAISE EXCEPTION 'Invalid roster role or eligibility' USING ERRCODE='23514';
   END IF;
   IF pg_catalog.jsonb_array_length(item->'selection_sources')>30 OR EXISTS(
     SELECT 1 FROM pg_catalog.jsonb_array_elements(item->'selection_sources') a
      WHERE pg_catalog.jsonb_typeof(a.value) IS DISTINCT FROM 'object'
       OR pg_catalog.jsonb_typeof(a.value->'type') IS DISTINCT FROM 'string'
       OR a.value->>'type' NOT IN ('individual','quorum','general','division','department')
       OR pg_catalog.jsonb_typeof(a.value->'source_id') IS DISTINCT FROM 'string'
       OR length(a.value->>'source_id') NOT BETWEEN 1 AND 180
       OR a.value->>'source_id'<>btrim(a.value->>'source_id')
       OR pg_catalog.jsonb_typeof(a.value->'source_label') IS DISTINCT FROM 'string'
       OR length(a.value->>'source_label')>500
   ) OR (SELECT count(DISTINCT pg_catalog.jsonb_build_array(a.value->>'type',a.value->>'source_id'))
           FROM pg_catalog.jsonb_array_elements(item->'selection_sources') a)
        <>pg_catalog.jsonb_array_length(item->'selection_sources') THEN
     RAISE EXCEPTION 'Invalid or duplicate roster source metadata' USING ERRCODE='23514';
   END IF;
   -- Individual provenance is an identity echo, never a grant. Other source
   -- labels/IDs remain descriptive until their tenant-owned authority contract
   -- is certified; this staged path cannot activate a meeting.
   IF EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(item->'selection_sources') a
       WHERE a.value->>'type'='individual'
         AND pg_catalog.lower(a.value->>'source_id')<>pg_catalog.lower(item->>'user_id')) THEN
     RAISE EXCEPTION 'Individual source does not match participant identity' USING ERRCODE='23514';
   END IF;
   attendance:=coalesce(nullif(item->>'attendance_requirement',''),
     CASE WHEN item->'is_required'='true'::jsonb THEN 'Mandatory' ELSE 'Optional' END);
   IF attendance NOT IN ('Mandatory','Optional','By Invitation')
      OR (attendance='Mandatory') IS DISTINCT FROM (item->'is_required'='true'::jsonb)
      OR (item->>'member_category'='general' AND item->'quorum_eligible'='true'::jsonb)
      OR (item->>'participant_type'='Observer' AND
        (item->>'member_category'<>'general' OR item->'quorum_eligible'='true'::jsonb OR item->'voting_eligible'='true'::jsonb))
     THEN RAISE EXCEPTION 'Inconsistent roster attendance or eligibility' USING ERRCODE='23514'; END IF;
   uid:=(item->>'user_id')::uuid;
   PERFORM 1 FROM convay_private.tenant_memberships m JOIN public.user_profiles p ON p.user_id=m.user_id
    WHERE m.tenant_id=p_tenant_id AND m.user_id=uid AND m.membership_state='active'
      AND m.revoked_at IS NULL AND p.account_status='active'
    FOR SHARE OF m,p NOWAIT;
   IF NOT FOUND THEN RAISE EXCEPTION 'Company participant unavailable' USING ERRCODE='42501'; END IF;
   IF item->'is_required'='true'::jsonb THEN required_count:=required_count+1; END IF;
   IF item->'quorum_eligible'='true'::jsonb THEN quorum_count:=quorum_count+1; END IF;
 END LOOP;
 IF p_require_roster AND (required_count=0 OR quorum_count=0) THEN
   RAISE EXCEPTION 'Required and quorum-eligible participants needed' USING ERRCODE='23514';
 END IF;
END $roster$;
REVOKE ALL ON FUNCTION convay_private.validate_staged_participant_roster(jsonb,uuid,boolean) FROM PUBLIC,anon,authenticated;

-- SQL04: tenant-scoped roster provenance and pinned leadership context.
CREATE FUNCTION convay_private.validate_staged_roster_context(
 p_value jsonb,p_tenant_id uuid,p_context jsonb,p_complete boolean
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $context$
DECLARE
 rows_json jsonb:=(p_value#>>'{}')::jsonb; item jsonb; src jsonb;
 uid uuid; sid text; kind text; day text:=p_context->>'meeting_date';
 board text:=p_context->>'committee'; role_key text; role_value text;
 role_names jsonb:='{"chairperson":"Chairperson","secretary":"Meeting Secretary","organizer":"Organizer"}';
 member_row jsonb; matches int; category_ok boolean; org_type text;
BEGIN
 FOR item IN SELECT a.value FROM pg_catalog.jsonb_array_elements(rows_json) a ORDER BY a.value->>'user_id' LOOP
   uid:=(item->>'user_id')::uuid;
   IF pg_catalog.jsonb_array_length(item->'selection_sources')=0 THEN
     RAISE EXCEPTION 'Participant provenance required' USING ERRCODE='23514'; END IF;
   IF (item->'voting_eligible'='true'::jsonb OR item->'quorum_eligible'='true'::jsonb)
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(item->'selection_sources') a
        WHERE a.value->>'type' IN ('quorum','general')) THEN
     RAISE EXCEPTION 'Governance eligibility requires tenant membership provenance' USING ERRCODE='42501';
   END IF;
   IF item->'allow_proxy'='true'::jsonb
      AND p_context->'allow_proxy_attendance' IS DISTINCT FROM 'true'::jsonb THEN
     RAISE EXCEPTION 'Participant proxy is not enabled by meeting policy' USING ERRCODE='23514';
   END IF;
   FOR src IN SELECT a.value FROM pg_catalog.jsonb_array_elements(item->'selection_sources') a
              ORDER BY a.value->>'type',a.value->>'source_id' LOOP
     kind:=src->>'type';sid:=src->>'source_id';
     IF kind='individual' THEN CONTINUE; -- identity already checked by roster validator
     ELSIF kind IN ('division','department') THEN
       org_type:=CASE kind WHEN 'division' THEN 'Division' ELSE 'Department' END;
       PERFORM 1 FROM public.convay_entity_records o JOIN public.user_profiles p ON p.user_id=uid
        WHERE o.entity_key='bms.orgunits' AND o.tenant_id=p_tenant_id AND o.record_id=sid
          AND o.payload->>'status'='Active' AND o.payload->>'unit_type'=org_type
          AND sid IN (p.profile_data->>'primary_org_unit_id',p.profile_data->>'branch_id',
                      p.profile_data->>'division_id',p.profile_data->>'department_id')
        FOR SHARE OF o,p NOWAIT;
       IF NOT FOUND THEN RAISE EXCEPTION 'Organizational participant source unavailable' USING ERRCODE='42501'; END IF;
     ELSIF kind IN ('quorum','general') THEN
       IF day IS NULL OR day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR board IS NULL THEN
         RAISE EXCEPTION 'Meeting date and board required for governance provenance' USING ERRCODE='23514';
       END IF;
       PERFORM 1 FROM public.convay_entity_records b
        WHERE b.entity_key='bms.govbodies' AND b.tenant_id=p_tenant_id AND b.record_id=board
          AND b.payload->>'status'='Active' AND sid IN (b.record_id,b.payload->>'body_id')
        FOR SHARE NOWAIT;
       IF NOT FOUND THEN RAISE EXCEPTION 'Governance source unavailable' USING ERRCODE='42501'; END IF;
       matches:=0;category_ok:=false;
       FOR member_row IN SELECT m.payload FROM public.convay_entity_records m
         WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=p_tenant_id
          AND m.payload->>'gov_body_id'=sid AND m.payload->>'user_id'=uid::text
          AND m.payload->>'status'='active'
          AND m.payload->>'start_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          AND m.payload->>'start_date'<=day
          AND (coalesce(m.payload->>'end_date','')='' OR
            (m.payload->>'end_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND m.payload->>'end_date'>=day))
         ORDER BY m.record_id FOR SHARE NOWAIT LOOP
         matches:=matches+1;
         category_ok:=coalesce(
           (kind='quorum')=(member_row->'counts_for_quorum'='true'::jsonb AND member_row->>'membership_role'<>'observer')
           AND item->>'member_category'=kind
           AND (item->'voting_eligible'<>'true'::jsonb OR member_row->'is_voting_member'='true'::jsonb)
           AND (item->'quorum_eligible'<>'true'::jsonb OR
                (member_row->'counts_for_quorum'='true'::jsonb AND member_row->>'membership_role'<>'observer')),
           false);
       END LOOP;
       IF matches<>1 OR NOT category_ok THEN
         RAISE EXCEPTION 'Effective governance membership unavailable' USING ERRCODE='42501'; END IF;
     ELSE RAISE EXCEPTION 'Uncertified participant selection source' USING ERRCODE='23514';
     END IF;
   END LOOP;
 END LOOP;
 IF p_complete THEN
   FOR role_key IN SELECT key FROM pg_catalog.jsonb_each(role_names) LOOP
     IF NOT (p_context ? role_key) THEN CONTINUE; END IF;
     role_value:=p_context->>role_key;
     IF coalesce(role_value,'') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        OR NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(rows_json) a
          WHERE a.value->>'user_id'=role_value AND a.value->'is_required'='true'::jsonb
           AND EXISTS(SELECT 1 FROM pg_catalog.jsonb_each_text(role_names) rn
             WHERE p_context->>rn.key=role_value AND rn.value=a.value->>'participant_type'))
     THEN RAISE EXCEPTION 'Required leadership roster identity missing or demoted' USING ERRCODE='23514'; END IF;
   END LOOP;
 END IF;
 IF p_context ? 'allow_proxy_attendance' AND p_context->'allow_proxy_attendance'<>'null'::jsonb
    AND pg_catalog.jsonb_typeof(p_context->'allow_proxy_attendance') IS DISTINCT FROM 'boolean' THEN
   RAISE EXCEPTION 'Invalid proxy configuration' USING ERRCODE='23514';
 END IF;
 IF p_context->'allow_proxy_attendance'='true'::jsonb AND
    nullif(p_context->>'proxy_cutoff_hours','') IS NOT NULL THEN
   IF pg_catalog.jsonb_typeof(p_context->'proxy_cutoff_hours') IS DISTINCT FROM 'number' THEN
     RAISE EXCEPTION 'Invalid proxy cutoff type' USING ERRCODE='23514'; END IF;
   IF (p_context->>'proxy_cutoff_hours')::numeric NOT BETWEEN 0 AND 168 THEN
     RAISE EXCEPTION 'Proxy cutoff must be 0 to 168 hours' USING ERRCODE='23514'; END IF;
 END IF;
END $context$;
REVOKE ALL ON FUNCTION convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean) FROM PUBLIC,anon,authenticated;

-- Read-only availability of known scheduled SQL commitments, not an external calendar.
CREATE FUNCTION convay_private.premeeting_actor(p_tenant uuid,p_permission text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();
BEGIN
 IF a IS NULL OR NOT coalesce(convay_private.has_permission(p_permission),false) THEN
   RAISE EXCEPTION 'Meeting permission required' USING ERRCODE='42501'; END IF;
 IF p_tenant IS NULL THEN
   IF NOT coalesce(convay_private.legacy_unscoped_authorized(),false) THEN
     RAISE EXCEPTION 'Meeting scope denied' USING ERRCODE='42501'; END IF;
   PERFORM 1 FROM public.user_profiles WHERE user_id=a AND account_status='active' FOR SHARE NOWAIT;
 ELSE
   PERFORM 1 FROM convay_private.tenant_memberships m JOIN convay_private.tenants t ON t.id=m.tenant_id
   JOIN public.user_profiles p ON p.user_id=m.user_id
   WHERE m.tenant_id=p_tenant AND m.user_id=a AND m.membership_state='active'
     AND m.revoked_at IS NULL AND m.revision>0 AND t.lifecycle_state='active' AND p.account_status='active'
   FOR SHARE OF m,t,p NOWAIT;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active meeting scope required' USING ERRCODE='42501'; END IF;
 RETURN a;
END $$;

CREATE FUNCTION convay_private.premeeting_member(p_tenant uuid,p_user uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF p_tenant IS NULL THEN
   PERFORM 1 FROM public.user_profiles p WHERE p.user_id=p_user AND p.account_status='active'
     AND (p.account_role='super_admin' OR NOT EXISTS(SELECT 1 FROM convay_private.tenant_memberships m
       JOIN convay_private.tenants t ON t.id=m.tenant_id WHERE m.user_id=p_user AND m.membership_state='active'
       AND m.revoked_at IS NULL AND t.lifecycle_state<>'offboarded')) FOR SHARE NOWAIT;
 ELSE
   PERFORM 1 FROM convay_private.tenant_memberships m JOIN public.user_profiles p ON p.user_id=m.user_id
     WHERE m.tenant_id=p_tenant AND m.user_id=p_user AND m.membership_state='active'
       AND m.revoked_at IS NULL AND m.revision>0 AND p.account_status='active'
     FOR SHARE OF m,p NOWAIT;
 END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Participant unavailable' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION convay_private.premeeting_root(p_tenant uuid,p_record text,p_permission text)
RETURNS public.convay_entity_records LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE;
BEGIN
 PERFORM convay_private.premeeting_actor(p_tenant,p_permission);
 IF p_record IS NULL OR length(p_record) NOT BETWEEN 1 AND 180 THEN
   RAISE EXCEPTION 'Invalid meeting identity' USING ERRCODE='22023'; END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=p_record
   AND tenant_id IS NOT DISTINCT FROM p_tenant FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Meeting unavailable' USING ERRCODE='42501'; END IF;
 IF m.payload->>'meeting_id' IS NULL OR m.payload->>'meeting_id'='' THEN
   RAISE EXCEPTION 'Missing canonical meeting ID' USING ERRCODE='23514'; END IF;
 -- A business meeting identity is only meaningful within its tenant boundary.
 IF (SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
     AND x.tenant_id IS NOT DISTINCT FROM p_tenant AND x.payload->>'meeting_id'=m.payload->>'meeting_id')<>1
 THEN RAISE EXCEPTION 'Ambiguous canonical meeting identity' USING ERRCODE='23514'; END IF;
 RETURN m;
END $$;

CREATE FUNCTION convay_private.premeeting_manager(m public.convay_entity_records)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 PERFORM convay_private.premeeting_actor(m.tenant_id,'mtg_participants');
 IF auth.uid()::text IS DISTINCT FROM m.payload->>'organizer_user_id'
    AND auth.uid()::text IS DISTINCT FROM m.payload->>'secretary_user_id'
    AND NOT EXISTS(SELECT 1 FROM convay_private.tenant_memberships x
      WHERE x.tenant_id=m.tenant_id AND x.user_id=auth.uid() AND x.membership_role='tenant_admin'
        AND x.membership_state='active' AND x.revoked_at IS NULL)
    AND NOT (m.tenant_id IS NULL AND EXISTS(SELECT 1 FROM public.user_profiles p
      WHERE p.user_id=auth.uid() AND p.account_role='super_admin' AND p.account_status='active'))
 THEN RAISE EXCEPTION 'Meeting roster manager required' USING ERRCODE='42501'; END IF;
END $$;

-- Lock the root before calling this helper. All three representations must
-- describe exactly the same roster. Never infer an identity from display names.
CREATE FUNCTION convay_private.premeeting_roster(m public.convay_entity_records)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE l public.convay_entity_records%ROWTYPE; p public.convay_entity_records%ROWTYPE;
 r public.convay_entity_records%ROWTYPE; uid uuid; n int; mid text:=m.payload->>'meeting_id';
 result jsonb:='[]'; staged jsonb:='[]'; src jsonb; ctx jsonb; key text; role_id text;
BEGIN
 IF coalesce(mid,'')='' OR (SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings'
      AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid)<>1
 THEN RAISE EXCEPTION 'Ambiguous canonical meeting identity' USING ERRCODE='23514'; END IF;
 FOR l IN SELECT * FROM public.convay_entity_records x WHERE x.entity_key='bms.meetingParticipantLinks'
   AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid
   ORDER BY x.record_id FOR SHARE NOWAIT LOOP
   IF coalesce(l.payload->>'user_id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR pg_catalog.jsonb_typeof(l.payload->'quorum_eligible') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(l.payload->'voting_eligible') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(l.payload->'is_required') IS DISTINCT FROM 'boolean'
     OR coalesce(l.payload->>'attendance_requirement','') NOT IN ('Mandatory','Optional','By Invitation')
     OR (l.payload->>'attendance_requirement'='Mandatory') IS DISTINCT FROM (l.payload->'is_required'='true'::jsonb)
   THEN RAISE EXCEPTION 'Invalid canonical participant link' USING ERRCODE='23514'; END IF;
   uid:=(l.payload->>'user_id')::uuid;
   IF EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(result) a WHERE a.value->>'user_id'=uid::text) THEN
     RAISE EXCEPTION 'Duplicate canonical participant' USING ERRCODE='23514'; END IF;
   PERFORM convay_private.premeeting_member(m.tenant_id,uid);
   SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.participants'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid AND x.payload->>'user_id'=uid::text;
   IF n<>1 THEN RAISE EXCEPTION 'Participant adapter missing or ambiguous' USING ERRCODE='23514'; END IF;
   SELECT * INTO p FROM public.convay_entity_records x WHERE x.entity_key='bms.participants'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid AND x.payload->>'user_id'=uid::text
     FOR SHARE NOWAIT;
   IF p.payload->>'participant_id' IS DISTINCT FROM p.record_id
     OR p.payload->>'role' IS DISTINCT FROM l.payload->>'participant_type'
     OR p.payload->>'attendance_requirement' IS DISTINCT FROM l.payload->>'attendance_requirement'
     OR p.payload->>'quorum_eligible' IS DISTINCT FROM (CASE WHEN l.payload->'quorum_eligible'='true'::jsonb THEN 'Yes' ELSE 'No' END)
     OR p.payload->>'voting_eligible' IS DISTINCT FROM (CASE WHEN l.payload->'voting_eligible'='true'::jsonb THEN 'Yes' ELSE 'No' END)
   THEN RAISE EXCEPTION 'Participant adapter differs from canonical link' USING ERRCODE='23514'; END IF;
   SELECT count(*) INTO n FROM public.convay_entity_records x WHERE x.entity_key='bms.rsvp'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid
     AND x.payload->>'participant_id'=p.record_id;
   IF n<>1 THEN RAISE EXCEPTION 'RSVP adapter missing or ambiguous' USING ERRCODE='23514'; END IF;
   SELECT * INTO r FROM public.convay_entity_records x WHERE x.entity_key='bms.rsvp'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid
     AND x.payload->>'participant_id'=p.record_id FOR SHARE NOWAIT;
   IF r.payload->>'rsvp_id' IS DISTINCT FROM r.record_id
     OR coalesce(r.payload->>'response','') NOT IN ('Pending','Accepted','Declined','Tentative')
     OR r.payload->>'response' IS DISTINCT FROM p.payload->>'rsvp_status'
   THEN RAISE EXCEPTION 'RSVP differs from participant adapter' USING ERRCODE='23514'; END IF;
   BEGIN src:=(l.payload->>'selection_sources_json')::jsonb;
   EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Invalid participant source JSON' USING ERRCODE='23514'; END;
   IF pg_catalog.jsonb_typeof(src) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(src)=0
      OR NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(src) a
        WHERE a.value->>'type'=l.payload->>'selection_source_type' AND a.value->>'source_id'=l.payload->>'selection_source_id')
   THEN RAISE EXCEPTION 'Canonical primary participant source mismatch' USING ERRCODE='23514'; END IF;
   staged:=staged||pg_catalog.jsonb_build_array(l.payload||pg_catalog.jsonb_build_object('selection_sources',src));
   result:=result||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
     'user_id',uid,'link_id',l.record_id,'link_revision',l.revision,
     'participant_id',p.record_id,'participant_revision',p.revision,
     'rsvp_id',r.record_id,'rsvp_revision',r.revision,'response',r.payload->>'response',
     'participant_type',l.payload->>'participant_type','is_required',l.payload->'is_required',
     'quorum_eligible',l.payload->'quorum_eligible','voting_eligible',l.payload->'voting_eligible'));
 END LOOP;
 n:=pg_catalog.jsonb_array_length(result);
 IF n NOT BETWEEN 1 AND 200 OR n<>(SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.participants'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid)
   OR n<>(SELECT count(*) FROM public.convay_entity_records x WHERE x.entity_key='bms.rsvp'
     AND x.tenant_id IS NOT DISTINCT FROM m.tenant_id AND x.payload->>'meeting_id'=mid) THEN
   RAISE EXCEPTION 'Canonical roster is incomplete or has orphan adapters' USING ERRCODE='23514'; END IF;
 IF m.tenant_id IS NOT NULL THEN
   ctx:=m.payload;
   FOREACH key IN ARRAY ARRAY['chairperson','secretary','organizer'] LOOP
     role_id:=m.payload->>(key||'_user_id');
     IF role_id IS NULL OR role_id='' THEN RAISE EXCEPTION 'Canonical leadership identity required' USING ERRCODE='23514'; END IF;
     ctx:=ctx||pg_catalog.jsonb_build_object(key,role_id);
   END LOOP;
   PERFORM convay_private.validate_staged_participant_roster(to_jsonb(staged::text),m.tenant_id,true);
   PERFORM convay_private.validate_staged_roster_context(to_jsonb(staged::text),m.tenant_id,ctx,true);
 END IF;
 RETURN result;
END $$;

-- New checked read contract. Legacy canonical rows remain readable only through
-- existing permissions; this does not rewrite legacy data or activate tenants.
CREATE FUNCTION convay_private.read_premeeting_roster(p_tenant_id uuid,p_record_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE; roster jsonb;
BEGIN
 m:=convay_private.premeeting_root(p_tenant_id,p_record_id,'mtg_view');
 PERFORM convay_private.premeeting_manager(m);
 roster:=convay_private.premeeting_roster(m);
 RETURN pg_catalog.jsonb_build_object('record_id',m.record_id,'meeting_id',m.payload->>'meeting_id',
 'revision',m.revision,'status',m.payload->>'approval_status','participants',roster);
END $$;
CREATE FUNCTION public.convay_read_premeeting_roster(p_tenant_id uuid,p_record_id text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
 SELECT convay_private.read_premeeting_roster(p_tenant_id,p_record_id)
$$;
REVOKE ALL ON FUNCTION convay_private.validate_staged_participant_roster(jsonb,uuid,boolean),
 convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean),
 convay_private.premeeting_actor(uuid,text),
 convay_private.premeeting_member(uuid,uuid),
 convay_private.premeeting_root(uuid,text,text),
 convay_private.premeeting_manager(public.convay_entity_records),
 convay_private.premeeting_roster(public.convay_entity_records) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION convay_private.read_premeeting_roster(uuid,text),
 public.convay_read_premeeting_roster(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.read_premeeting_roster(uuid,text),
 public.convay_read_premeeting_roster(uuid,text) TO authenticated;
DO $acl$
DECLARE f regprocedure;
BEGIN
 FOREACH f IN ARRAY ARRAY['convay_private.validate_staged_participant_roster(jsonb,uuid,boolean)'::regprocedure,
 'convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean)'::regprocedure,
 'convay_private.premeeting_actor(uuid,text)'::regprocedure,
 'convay_private.premeeting_member(uuid,uuid)'::regprocedure,
 'convay_private.premeeting_root(uuid,text,text)'::regprocedure,
 'convay_private.premeeting_manager(public.convay_entity_records)'::regprocedure,
 'convay_private.premeeting_roster(public.convay_entity_records)'::regprocedure] LOOP
  IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR has_function_privilege('service_role',f,'EXECUTE') THEN
   RAISE EXCEPTION 'Private roster helper grant mismatch' USING ERRCODE='42501';
  END IF;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['convay_private.read_premeeting_roster(uuid,text)'::regprocedure,
 'public.convay_read_premeeting_roster(uuid,text)'::regprocedure] LOOP
  IF has_function_privilege('anon',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE') THEN
   RAISE EXCEPTION 'Roster read RPC grant mismatch' USING ERRCODE='42501';
  END IF;
 END LOOP;
END $acl$;
SET LOCAL ROLE authenticated;
DO $deny$
BEGIN
 BEGIN
  PERFORM public.convay_read_premeeting_roster(NULL,'absent');
  RAISE EXCEPTION 'Unauthenticated read accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $deny$;
RESET ROLE;
NOTIFY pgrst,'reload schema';
COMMIT;
