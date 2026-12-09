-- Frozen A03/A04, C02 validation. Internal helpers, no application grants.
-- A draft may remain incomplete. Validating a patch never confers progression readiness.
CREATE OR REPLACE FUNCTION convay_private.studio_parse_revision(p_value jsonb)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v text;
BEGIN
 IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Expected revision must be a decimal string' USING ERRCODE='22023'; END IF;
 v:=p_value#>>'{}';
 IF v !~ '^[1-9][0-9]{0,18}$' THEN RAISE EXCEPTION 'Invalid expected revision' USING ERRCODE='22023'; END IF;
 IF v::numeric>9223372036854775807::numeric THEN RAISE EXCEPTION 'Invalid expected revision' USING ERRCODE='22023'; END IF;
 RETURN v::bigint;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_confidentiality_rank(p_value text)
RETURNS integer LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE p_value WHEN 'Public' THEN 1 WHEN 'Internal' THEN 2 WHEN 'Confidential' THEN 3 WHEN 'Strictly Confidential' THEN 4 WHEN 'Restricted' THEN 4 END
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_cover(p_cover jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; v jsonb; t text; o jsonb:='{}';
BEGIN
 IF jsonb_typeof(p_cover) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid cover' USING ERRCODE='22023'; END IF;
 FOR k,v IN SELECT key,value FROM jsonb_each(p_cover) LOOP
  IF k NOT IN ('subject','message') OR jsonb_typeof(v) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid cover field' USING ERRCODE='22023'; END IF;
  t:=btrim(v#>>'{}', E' \t\r\n');
  IF length(t)>(CASE WHEN k='subject' THEN 180 ELSE 4000 END) THEN RAISE EXCEPTION 'Cover field is too long' USING ERRCODE='22023'; END IF;
  o:=o||jsonb_build_object(k,t);
 END LOOP;
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_field_patch(p_patch jsonb,p_level integer,p_root_confidentiality text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; v jsonb; t text; n integer; d date; o jsonb:='{}';
BEGIN
 IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_level IS NULL OR p_level NOT BETWEEN 1 AND 3 THEN
  RAISE EXCEPTION 'Invalid field patch' USING ERRCODE='22023';
 END IF;
 FOR k,v IN SELECT key,value FROM jsonb_each(p_patch) LOOP
  IF k NOT IN ('agenda_title','governance_body_id','meeting_type','agenda_category','submitting_division',
      'owner_user_id','presenter_user_id','purpose','priority','confidentiality','estimated_duration',
      'preferred_meeting_date','voting_required','proposed_decision','financial_impact','description','background_summary') THEN
   RAISE EXCEPTION 'Read-only or unknown agenda field' USING ERRCODE='22023';
  END IF;
  IF p_level<>1 AND k IN ('governance_body_id','meeting_type','submitting_division','owner_user_id','preferred_meeting_date') THEN
   RAISE EXCEPTION 'Field belongs to root' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(v)='null' AND k IN ('preferred_meeting_date','owner_user_id','presenter_user_id','governance_body_id','estimated_duration') THEN
   t:='';
  ELSIF jsonb_typeof(v)='number' AND k='estimated_duration' THEN
   t:=v#>>'{}';
  ELSIF jsonb_typeof(v)='string' THEN
   t:=btrim(v#>>'{}', E' \t\r\n');
  ELSE
   RAISE EXCEPTION 'Invalid agenda field type' USING ERRCODE='22023';
  END IF;
  CASE k
   WHEN 'agenda_title' THEN
    IF length(t) NOT BETWEEN 1 AND 250 OR t ~ '[<>]' THEN RAISE EXCEPTION 'Title must be plain text, 1 to 250 characters' USING ERRCODE='22023'; END IF;
   WHEN 'submitting_division' THEN
    IF length(t)>250 OR t ~ '[<>]' THEN RAISE EXCEPTION 'Invalid division text' USING ERRCODE='22023'; END IF;
   WHEN 'governance_body_id' THEN
    IF length(t)>180 THEN RAISE EXCEPTION 'Invalid governance body identity' USING ERRCODE='22023'; END IF;
   WHEN 'owner_user_id','presenter_user_id' THEN
    IF t<>'' THEN
     IF t !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid user identity' USING ERRCODE='22023'; END IF;
     t:=(t::uuid)::text;
    END IF;
   WHEN 'meeting_type' THEN
    IF t NOT IN ('','Regular','Special','Emergency','Annual','Extraordinary') THEN RAISE EXCEPTION 'Invalid meeting type' USING ERRCODE='22023'; END IF;
   WHEN 'agenda_category' THEN
    IF t NOT IN ('','Governance','Financial','Compliance','Operational','Strategic','Regulatory','Human Resources','Technology','Risk Management') THEN RAISE EXCEPTION 'Invalid category' USING ERRCODE='22023'; END IF;
   WHEN 'purpose' THEN
    IF t NOT IN ('','For Information','For Discussion','For Review','For Approval','For Decision') THEN RAISE EXCEPTION 'Invalid agenda purpose' USING ERRCODE='22023'; END IF;
   WHEN 'priority' THEN
    IF t NOT IN ('High','Normal','Low') THEN RAISE EXCEPTION 'Invalid priority' USING ERRCODE='22023'; END IF;
   WHEN 'confidentiality' THEN
    IF t='Restricted' THEN t:='Strictly Confidential'; END IF;
    IF convay_private.studio_confidentiality_rank(t) IS NULL OR
       (p_level<>1 AND (convay_private.studio_confidentiality_rank(p_root_confidentiality) IS NULL OR
        convay_private.studio_confidentiality_rank(t)<convay_private.studio_confidentiality_rank(p_root_confidentiality))) THEN
       RAISE EXCEPTION 'Invalid confidentiality or lower than root restriction' USING ERRCODE='22023';
    END IF;
   WHEN 'estimated_duration' THEN
    IF t<>'' THEN
     IF t !~ '^[1-9][0-9]{0,2}( min)?$' THEN RAISE EXCEPTION 'Duration must be whole minutes' USING ERRCODE='22023'; END IF;
     n:=split_part(t,' ',1)::int;
     IF n NOT BETWEEN 1 AND 480 THEN RAISE EXCEPTION 'Duration must be 1 to 480 minutes' USING ERRCODE='22023'; END IF;
     t:=n::text||' min';
    END IF;
   WHEN 'preferred_meeting_date' THEN
    IF t<>'' THEN
     IF t !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR left(t,4)='0000' THEN RAISE EXCEPTION 'Invalid preferred date' USING ERRCODE='22023'; END IF;
     BEGIN d:=t::date; EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'Invalid calendar date' USING ERRCODE='22023'; END;
     IF to_char(d,'YYYY-MM-DD')<>t THEN RAISE EXCEPTION 'Invalid preferred date' USING ERRCODE='22023'; END IF;
    END IF;
   WHEN 'voting_required' THEN
    IF t NOT IN ('Yes','No') THEN RAISE EXCEPTION 'Voting must be Yes or No' USING ERRCODE='22023'; END IF;
   WHEN 'proposed_decision','financial_impact','background_summary' THEN
    IF length(t)>4000 THEN RAISE EXCEPTION 'Agenda text exceeds 4,000 characters' USING ERRCODE='22023'; END IF;
   WHEN 'description' THEN
    IF length(t)>100000 THEN RAISE EXCEPTION 'Description exceeds 100,000 characters' USING ERRCODE='22023'; END IF;
    -- Rich text must be passed through the approved server HTML sanitizer before persistence.
    -- This helper validates shape/size only. Do NOT treat this result as XSS-safe HTML.
   ELSE RAISE EXCEPTION 'Unsupported field' USING ERRCODE='22023';
  END CASE;
  o:=o||jsonb_build_object(k,t);
 END LOOP;
 RETURN o;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_parse_revision(jsonb),convay_private.studio_confidentiality_rank(text),convay_private.studio_validate_cover(jsonb),convay_private.studio_validate_field_patch(jsonb,integer,text) FROM PUBLIC,anon,authenticated;
-- Governance/owner/presenter identity is not established by syntactic validation.
-- A C02 write must validate these against the effective tenant/body directory after locking;
-- it must derive committee label from the selected authorized body and reject unverified HTML.
 THEN RAISE EXCEPTION 'Invalid expected revision' USING ERRCODE='22023'; END IF;
 IF v::numeric>9223372036854775807::numeric THEN RAISE EXCEPTION 'Invalid expected revision' USING ERRCODE='22023'; END IF;
 RETURN v::bigint;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_confidentiality_rank(p_value text)
RETURNS integer LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE p_value WHEN 'Public' THEN 1 WHEN 'Internal' THEN 2 WHEN 'Confidential' THEN 3 WHEN 'Strictly Confidential' THEN 4 WHEN 'Restricted' THEN 4 END
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_cover(p_cover jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; v jsonb; t text; o jsonb:='{}';
BEGIN
 IF jsonb_typeof(p_cover) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid cover' USING ERRCODE='22023'; END IF;
 FOR k,v IN SELECT key,value FROM jsonb_each(p_cover) LOOP
  IF k NOT IN ('subject','message') OR jsonb_typeof(v) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid cover field' USING ERRCODE='22023'; END IF;
  t:=btrim(v#>>'{}', E' \t\r\n');
  IF length(t)>(CASE WHEN k='subject' THEN 180 ELSE 4000 END) THEN RAISE EXCEPTION 'Cover field is too long' USING ERRCODE='22023'; END IF;
  o:=o||jsonb_build_object(k,t);
 END LOOP;
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_field_patch(p_patch jsonb,p_level integer,p_root_confidentiality text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; v jsonb; t text; n integer; d date; o jsonb:='{}';
BEGIN
 IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_level IS NULL OR p_level NOT BETWEEN 1 AND 3 THEN
  RAISE EXCEPTION 'Invalid field patch' USING ERRCODE='22023';
 END IF;
 FOR k,v IN SELECT key,value FROM jsonb_each(p_patch) LOOP
  IF k NOT IN ('agenda_title','governance_body_id','meeting_type','agenda_category','submitting_division',
      'owner_user_id','presenter_user_id','purpose','priority','confidentiality','estimated_duration',
      'preferred_meeting_date','voting_required','proposed_decision','financial_impact','description','background_summary') THEN
   RAISE EXCEPTION 'Read-only or unknown agenda field' USING ERRCODE='22023';
  END IF;
  IF p_level<>1 AND k IN ('governance_body_id','meeting_type','submitting_division','owner_user_id','preferred_meeting_date') THEN
   RAISE EXCEPTION 'Field belongs to root' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(v)='null' AND k IN ('preferred_meeting_date','owner_user_id','presenter_user_id','governance_body_id','estimated_duration') THEN
   t:='';
  ELSIF jsonb_typeof(v)='number' AND k='estimated_duration' THEN
   t:=v#>>'{}';
  ELSIF jsonb_typeof(v)='string' THEN
   t:=btrim(v#>>'{}', E' \t\r\n');
  ELSE
   RAISE EXCEPTION 'Invalid agenda field type' USING ERRCODE='22023';
  END IF;
  CASE k
   WHEN 'agenda_title' THEN
    IF length(t) NOT BETWEEN 1 AND 250 OR t ~ '[<>]' THEN RAISE EXCEPTION 'Title must be plain text, 1 to 250 characters' USING ERRCODE='22023'; END IF;
   WHEN 'submitting_division' THEN
    IF length(t)>250 OR t ~ '[<>]' THEN RAISE EXCEPTION 'Invalid division text' USING ERRCODE='22023'; END IF;
   WHEN 'governance_body_id' THEN
    IF length(t)>180 THEN RAISE EXCEPTION 'Invalid governance body identity' USING ERRCODE='22023'; END IF;
   WHEN 'owner_user_id','presenter_user_id' THEN
    IF t<>'' THEN
     IF t !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid user identity' USING ERRCODE='22023'; END IF;
     t:=(t::uuid)::text;
    END IF;
   WHEN 'meeting_type' THEN
    IF t NOT IN ('','Regular','Special','Emergency','Annual','Extraordinary') THEN RAISE EXCEPTION 'Invalid meeting type' USING ERRCODE='22023'; END IF;
   WHEN 'agenda_category' THEN
    IF t NOT IN ('','Governance','Financial','Compliance','Operational','Strategic','Regulatory','Human Resources','Technology','Risk Management') THEN RAISE EXCEPTION 'Invalid category' USING ERRCODE='22023'; END IF;
   WHEN 'purpose' THEN
    IF t NOT IN ('','For Information','For Discussion','For Review','For Approval','For Decision') THEN RAISE EXCEPTION 'Invalid agenda purpose' USING ERRCODE='22023'; END IF;
   WHEN 'priority' THEN
    IF t NOT IN ('High','Normal','Low') THEN RAISE EXCEPTION 'Invalid priority' USING ERRCODE='22023'; END IF;
   WHEN 'confidentiality' THEN
    IF t='Restricted' THEN t:='Strictly Confidential'; END IF;
    IF convay_private.studio_confidentiality_rank(t) IS NULL OR
       (p_level<>1 AND (convay_private.studio_confidentiality_rank(p_root_confidentiality) IS NULL OR
        convay_private.studio_confidentiality_rank(t)<convay_private.studio_confidentiality_rank(p_root_confidentiality))) THEN
       RAISE EXCEPTION 'Invalid confidentiality or lower than root restriction' USING ERRCODE='22023';
    END IF;
   WHEN 'estimated_duration' THEN
    IF t<>'' THEN
     IF t !~ '^[1-9][0-9]{0,2}( min)?$' THEN RAISE EXCEPTION 'Duration must be whole minutes' USING ERRCODE='22023'; END IF;
     n:=split_part(t,' ',1)::int;
     IF n NOT BETWEEN 1 AND 480 THEN RAISE EXCEPTION 'Duration must be 1 to 480 minutes' USING ERRCODE='22023'; END IF;
     t:=n::text||' min';
    END IF;
   WHEN 'preferred_meeting_date' THEN
    IF t<>'' THEN
     IF t !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR left(t,4)='0000' THEN RAISE EXCEPTION 'Invalid preferred date' USING ERRCODE='22023'; END IF;
     BEGIN d:=t::date; EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'Invalid calendar date' USING ERRCODE='22023'; END;
     IF to_char(d,'YYYY-MM-DD')<>t THEN RAISE EXCEPTION 'Invalid preferred date' USING ERRCODE='22023'; END IF;
    END IF;
   WHEN 'voting_required' THEN
    IF t NOT IN ('Yes','No') THEN RAISE EXCEPTION 'Voting must be Yes or No' USING ERRCODE='22023'; END IF;
   WHEN 'proposed_decision','financial_impact','background_summary' THEN
    IF length(t)>4000 THEN RAISE EXCEPTION 'Agenda text exceeds 4,000 characters' USING ERRCODE='22023'; END IF;
   WHEN 'description' THEN
    IF length(t)>100000 THEN RAISE EXCEPTION 'Description exceeds 100,000 characters' USING ERRCODE='22023'; END IF;
    -- Rich text must be passed through the approved server HTML sanitizer before persistence.
    -- This helper validates shape/size only. Do NOT treat this result as XSS-safe HTML.
   ELSE RAISE EXCEPTION 'Unsupported field' USING ERRCODE='22023';
  END CASE;
  o:=o||jsonb_build_object(k,t);
 END LOOP;
 RETURN o;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_parse_revision(jsonb),convay_private.studio_confidentiality_rank(text),convay_private.studio_validate_cover(jsonb),convay_private.studio_validate_field_patch(jsonb,integer,text) FROM PUBLIC,anon,authenticated;
-- Governance/owner/presenter identity is not established by syntactic validation.
-- A C02 write must validate these against the effective tenant/body directory after locking;
-- it must derive committee label from the selected authorized body and reject unverified HTML.
