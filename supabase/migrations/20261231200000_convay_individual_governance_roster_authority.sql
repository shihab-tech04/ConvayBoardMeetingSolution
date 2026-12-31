-- C15 / formal meeting scheduling: an authoritative active board member
-- selected individually must not fail solely because the UI records the
-- actual selection source instead of a group source. Keep all permission,
-- tenant, governance, date, category, vote/quorum, proxy and leadership gates.
-- An individual selection is not a grant; resolve it against the same
-- tenant-owned, date-effective membership used for explicit board selections.
DO $preflight$ BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure(
   'convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean)'))
   IS DISTINCT FROM '61cf0fa0ca4f6dc254ee65c8505e495d'
 THEN RAISE EXCEPTION 'Roster context dependency changed'; END IF;
END $preflight$;

CREATE OR REPLACE FUNCTION convay_private.validate_staged_roster_context(
 p_value jsonb,p_tenant_id uuid,p_context jsonb,p_complete boolean
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $context$
DECLARE
 rows_json jsonb:=(p_value#>>'{}')::jsonb; item jsonb; src jsonb;
 uid uuid; sid text; kind text; day text:=p_context->>'meeting_date';
 board text:=p_context->>'committee'; role_key text; role_value text;
 role_names jsonb:='{"chairperson":"Chairperson","secretary":"Meeting Secretary","organizer":"Organizer"}';
 member_row jsonb; matches int; category_ok boolean; org_type text;
 sources_to_validate jsonb;
BEGIN
 FOR item IN SELECT a.value FROM pg_catalog.jsonb_array_elements(rows_json) a ORDER BY a.value->>'user_id' LOOP
   uid:=(item->>'user_id')::uuid;
   IF pg_catalog.jsonb_array_length(item->'selection_sources')=0 THEN
     RAISE EXCEPTION 'Participant provenance required' USING ERRCODE='23514'; END IF;
   sources_to_validate:=item->'selection_sources';
   IF (item->'voting_eligible'='true'::jsonb OR item->'quorum_eligible'='true'::jsonb)
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(sources_to_validate) a
        WHERE a.value->>'type' IN ('quorum','general')) THEN
     -- Individual is how the member was selected, not an authorization grant.
     -- Resolve the exact meeting board and category through the same locked,
     -- effective membership checks below. Never rewrite selection history and
     -- never infer eligibility from a display name or caller-supplied label.
     IF NULLIF(board,'') IS NULL
        OR (NULLIF(p_context->>'governance_body_id','') IS NOT NULL
            AND p_context->>'governance_body_id' IS DISTINCT FROM board)
        OR COALESCE(item->>'member_category','') NOT IN ('quorum','general')
        OR NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(sources_to_validate) a
            WHERE a.value->>'type'='individual'
              AND pg_catalog.lower(a.value->>'source_id')=uid::text)
     THEN
       RAISE EXCEPTION 'Governance eligibility requires tenant membership provenance' USING ERRCODE='42501';
     END IF;
     sources_to_validate:=sources_to_validate||pg_catalog.jsonb_build_array(
       pg_catalog.jsonb_build_object('type',item->>'member_category','source_id',board));
   END IF;
   IF item->'allow_proxy'='true'::jsonb
      AND p_context->'allow_proxy_attendance' IS DISTINCT FROM 'true'::jsonb THEN
     RAISE EXCEPTION 'Participant proxy is not enabled by meeting policy' USING ERRCODE='23514';
   END IF;
   FOR src IN SELECT a.value FROM pg_catalog.jsonb_array_elements(sources_to_validate) a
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
REVOKE ALL ON FUNCTION convay_private.validate_staged_roster_context(jsonb,uuid,jsonb,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
