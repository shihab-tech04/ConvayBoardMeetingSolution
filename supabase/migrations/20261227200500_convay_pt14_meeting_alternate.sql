-- PT-14: meeting-scoped, identity-bound alternate assignment and revocation.
-- Uses the existing allow_proxy roster flag and mtg_participants permission.
-- No account provisioning and no new role or permission are introduced.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

-- One-use transaction intent for the existing manager-approved alternate path.
CREATE TABLE convay_private.meeting_alternate_rsvp_intent(
  transaction_id bigint NOT NULL, backend_pid integer NOT NULL, actor_id uuid NOT NULL,
  tenant_id uuid NOT NULL, meeting_id text NOT NULL, rsvp_record_id text NOT NULL,
  participant_id text NOT NULL, request_id uuid NOT NULL,
  payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}CREATE OR REPLACE FUNCTION public.convay_assign_meeting_alternate(
  p_tenant_id uuid,
  p_meeting_id text,
  p_original_participant_id text,
  p_alternate_record_id text,
  p_alternate_link_id text,
  p_request_id uuid,
  p_alternate_identity text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $function$
DECLARE
  v_actor uuid;
  v_meeting public.convay_entity_records%ROWTYPE;
  v_original public.convay_entity_records%ROWTYPE;
  v_original_link public.convay_entity_records%ROWTYPE;
  v_original_rsvp public.convay_entity_records%ROWTYPE;
  v_existing public.convay_entity_records%ROWTYPE;
  v_alternate_user uuid;
  v_alternate_name text;
  v_alternate_email text;
  v_alternate_rsvp_id text;
  v_original_rsvp_count integer;
  v_matches integer;
  v_proxy_rsvp_payload jsonb;
  v_original_user uuid;
  v_quorum boolean;
  v_voting boolean;
  v_payload jsonb;
BEGIN
  IF p_meeting_id IS NULL OR p_meeting_id<>btrim(p_meeting_id)
     OR length(p_meeting_id) NOT BETWEEN 1 AND 180
     OR p_original_participant_id IS NULL OR p_original_participant_id<>btrim(p_original_participant_id)
     OR length(p_original_participant_id) NOT BETWEEN 1 AND 180
     OR p_alternate_record_id IS NULL OR p_alternate_record_id !~ '^ALT-[A-Za-z0-9_-]{1,176}$'
     OR p_alternate_link_id IS NULL OR p_alternate_link_id !~ '^MPL-[A-Za-z0-9_-]{1,176}$'
     OR p_request_id IS NULL OR p_alternate_identity IS NULL
     OR p_alternate_identity<>btrim(p_alternate_identity)
     OR length(p_alternate_identity) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION 'Exact meeting and alternate identity required' USING ERRCODE='22023';
  END IF;

  v_actor:=convay_private.premeeting_actor(p_tenant_id,'mtg_participants');

  SELECT * INTO v_meeting
  FROM public.convay_entity_records m
  WHERE m.entity_key='bms.meetings'
    AND m.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND (m.record_id=p_meeting_id OR m.payload->>'meeting_id'=p_meeting_id)
  ORDER BY (m.record_id=p_meeting_id) DESC
  LIMIT 1 FOR UPDATE NOWAIT;
  IF NOT FOUND OR COALESCE(v_meeting.payload->>'meeting_id',v_meeting.record_id)<>p_meeting_id THEN
    RAISE EXCEPTION 'Current company meeting required' USING ERRCODE='42501';
  END IF;
  IF COALESCE(v_meeting.payload->>'approval_status','') NOT IN
     ('Draft','Pending Approval','Revision Requested','Approved','Scheduled','Published') THEN
    RAISE EXCEPTION 'Alternate changes are available before the meeting starts' USING ERRCODE='23514';
  END IF;
  IF lower(COALESCE(v_meeting.payload->>'allow_proxy_attendance','false')) NOT IN ('true','yes','1') THEN
    RAISE EXCEPTION 'Meeting policy does not permit alternate attendance' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.convay_entity_records v
    WHERE v.entity_key='bms.votes'
      AND v.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND v.payload->>'meeting_id'=p_meeting_id
  ) THEN
    RAISE EXCEPTION 'Alternate changes are closed after a ballot is recorded' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_original
  FROM public.convay_entity_records p
  WHERE p.entity_key='bms.participants'
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND p.record_id=p_original_participant_id
    AND p.payload->>'meeting_id'=p_meeting_id
  FOR UPDATE NOWAIT;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Original meeting participant unavailable' USING ERRCODE='42501';
  END IF;
  IF COALESCE(v_original.payload->>'user_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Original participant must have a linked account' USING ERRCODE='23514';
  END IF;
  v_original_user:=(v_original.payload->>'user_id')::uuid;
  PERFORM convay_private.premeeting_member(p_tenant_id,v_original_user);

  SELECT count(*) INTO v_matches
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks'
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
    AND l.payload->>'user_id'=v_original_user::text;
  IF v_matches<>1 THEN
    RAISE EXCEPTION 'Canonical original participant link is missing or ambiguous' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_original_link
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks'
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
    AND l.payload->>'user_id'=v_original_user::text
  FOR UPDATE NOWAIT;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Canonical original participant link unavailable' USING ERRCODE='42501';
  END IF;
  IF lower(COALESCE(v_original_link.payload->>'allow_proxy','false')) NOT IN ('true','yes','1') THEN
    RAISE EXCEPTION 'This participant has not permitted an alternate' USING ERRCODE='42501';
  END IF;

  SELECT count(*) INTO v_original_rsvp_count
  FROM public.convay_entity_records r
  WHERE r.entity_key='bms.rsvp'
    AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND r.payload->>'meeting_id'=p_meeting_id
    AND r.payload->>'participant_id'=p_original_participant_id;
  IF v_original_rsvp_count>1 THEN
    RAISE EXCEPTION 'Original participant RSVP is ambiguous' USING ERRCODE='23514';
  END IF;
  IF v_original_rsvp_count=1 THEN
    SELECT * INTO v_original_rsvp
    FROM public.convay_entity_records r
    WHERE r.entity_key='bms.rsvp'
      AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND r.payload->>'meeting_id'=p_meeting_id
      AND r.payload->>'participant_id'=p_original_participant_id
    FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'Original participant RSVP changed' USING ERRCODE='40001'; END IF;
  END IF;

  SELECT count(*),
         (array_agg(p.user_id ORDER BY p.user_id))[1],
         (array_agg(p.display_name ORDER BY p.user_id))[1],
         (array_agg(COALESCE(p.email,'') ORDER BY p.user_id))[1]
    INTO v_matches,v_alternate_user,v_alternate_name,v_alternate_email
  FROM public.user_profiles p
  WHERE p.account_status='active'
    AND (lower(btrim(p.display_name))=lower(p_alternate_identity)
      OR lower(btrim(COALESCE(p.email,'')))=lower(p_alternate_identity))
    AND (
      (p_tenant_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM convay_private.tenant_memberships tm
        JOIN convay_private.tenants t ON t.id=tm.tenant_id
        WHERE tm.tenant_id=p_tenant_id AND tm.user_id=p.user_id
          AND tm.membership_state='active' AND tm.revoked_at IS NULL
          AND tm.revision>0 AND t.lifecycle_state='active'
      ))
      OR
      (p_tenant_id IS NULL AND (p.account_role='super_admin' OR NOT EXISTS (
        SELECT 1 FROM convay_private.tenant_memberships tm
        JOIN convay_private.tenants t ON t.id=tm.tenant_id
        WHERE tm.user_id=p.user_id AND tm.membership_state='active'
          AND tm.revoked_at IS NULL AND t.lifecycle_state<>'offboarded'
      )))
    );
  IF v_matches<>1 OR v_alternate_user IS NULL THEN
    RAISE EXCEPTION 'Enter the exact name or email of one active meeting-company member' USING ERRCODE='42501';
  END IF;
  IF v_alternate_user=v_original_user THEN
    RAISE EXCEPTION 'Alternate must be a different participant' USING ERRCODE='23514';
  END IF;
  PERFORM convay_private.premeeting_member(p_tenant_id,v_alternate_user);

  SELECT * INTO v_existing
  FROM public.convay_entity_records p
  WHERE p.entity_key='bms.participants'
    AND p.record_id=p_alternate_record_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id
  FOR UPDATE NOWAIT;
  IF FOUND THEN
    IF v_existing.created_by=v_actor
       AND v_existing.payload->>'request_id'=p_request_id::text
       AND v_existing.payload->>'meeting_id'=p_meeting_id
       AND v_existing.payload->>'proxy_for_participant_id'=p_original_participant_id
       AND v_existing.payload->>'user_id'=v_alternate_user::text THEN
      RETURN jsonb_build_object('state',COALESCE(v_existing.payload->>'alternate_status','assigned'),
        'replayed',true,'alternate_id',p_alternate_record_id,'alternate_link_id',p_alternate_link_id,
        'alternate_user_id',v_alternate_user,'meeting_id',p_meeting_id);
    END IF;
    RAISE EXCEPTION 'Alternate request identity conflicts with an existing record' USING ERRCODE='40001';
  END IF;
  IF COALESCE(v_original_link.payload->>'proxy_status','')='active' THEN
    RAISE EXCEPTION 'Revoke the current alternate before assigning another' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.convay_entity_records l
    WHERE l.entity_key='bms.meetingParticipantLinks'
      AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND l.payload->>'meeting_id'=p_meeting_id
      AND l.payload->>'user_id'=v_alternate_user::text
  ) THEN
    RAISE EXCEPTION 'Alternate is already on this meeting roster' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.convay_entity_records l
    WHERE l.entity_key='bms.meetingParticipantLinks'
      AND l.record_id=p_alternate_link_id
  ) THEN
    RAISE EXCEPTION 'Alternate roster identity already exists' USING ERRCODE='40001';
  END IF;

  v_quorum:=lower(COALESCE(v_original_link.payload->>'quorum_eligible','false')) IN ('true','yes','1');
  v_voting:=lower(COALESCE(v_original_link.payload->>'voting_eligible','false')) IN ('true','yes','1');

  v_payload:=jsonb_build_object(
    'id',p_alternate_record_id,
    'participant_id',p_alternate_record_id,
    'meeting_id',p_meeting_id,
    'user_id',v_alternate_user,
    'meeting_title',COALESCE(v_meeting.payload->>'meeting_title',''),
    'name',v_alternate_name,
    'designation','Alternate',
    'organization',COALESCE(v_original.payload->>'organization',''),
    'role','Delegate',
    'attendance_requirement',COALESCE(v_original.payload->>'attendance_requirement',v_original_link.payload->>'attendance_requirement','Mandatory'),
    'quorum_eligible',CASE WHEN v_quorum THEN 'Yes' ELSE 'No' END,
    'voting_eligible',CASE WHEN v_voting THEN 'Yes' ELSE 'No' END,
    'email',v_alternate_email,
    'phone','',
    'rsvp_status','Pending',
    'attendance_status','Not Yet',
    'joined_at','',
    'left_at','',
    'proxy_for',COALESCE(v_original.payload->>'name',v_original.payload->>'participant_name',''),
    'proxy_for_participant_id',p_original_participant_id,
    'proxy_for_user_id',v_original_user,
    'is_alternate',true,
    'alternate_status','active',
    'alternate_effective_meeting_id',p_meeting_id,
    'alternate_effective_meeting_date',COALESCE(v_meeting.payload->>'meeting_date',''),
    'alternate_effective_start_time',COALESCE(v_meeting.payload->>'start_time',''),
    'alternate_effective_end_time',COALESCE(v_meeting.payload->>'end_time',''),
    'alternate_effective_time_zone',COALESCE(v_meeting.payload->>'time_zone',''),
    'request_id',p_request_id::text,
    'created_at',statement_timestamp()
  );

  UPDATE public.convay_entity_records l
  SET payload=l.payload || jsonb_build_object(
    'proxy_status','active',
    'proxy_user_id',v_alternate_user,
    'proxy_participant_id',p_alternate_record_id,
    'proxy_link_id',p_alternate_link_id,
    'proxy_request_id',p_request_id::text,
    'proxy_original_voting_eligible',v_voting,
    'proxy_original_quorum_eligible',v_quorum,
    'proxy_original_rsvp_id',CASE WHEN v_original_rsvp_count=1 THEN v_original_rsvp.record_id ELSE NULL END,
    'proxy_original_rsvp_payload',CASE WHEN v_original_rsvp_count=1 THEN v_original_rsvp.payload ELSE NULL END,
    'voting_eligible',false,
    'quorum_eligible',false
  )
  WHERE l.entity_key='bms.meetingParticipantLinks'
    AND l.record_id=v_original_link.record_id
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original roster link changed' USING ERRCODE='40001'; END IF;

  UPDATE public.convay_entity_records p
  SET payload=p.payload || jsonb_build_object(
    'proxy_status','active',
    'proxy_user_id',v_alternate_user,
    'proxy_participant_id',p_alternate_record_id,
    'quorum_eligible','No',
    'voting_eligible','No',
    'proxy_request_id',p_request_id::text,
    'proxy_nominee',v_alternate_name,
    'proxy_effective_meeting_id',p_meeting_id,
    'proxy_effective_meeting_date',COALESCE(v_meeting.payload->>'meeting_date',''),
    'proxy_effective_start_time',COALESCE(v_meeting.payload->>'start_time',''),
    'proxy_effective_end_time',COALESCE(v_meeting.payload->>'end_time',''),
    'proxy_effective_time_zone',COALESCE(v_meeting.payload->>'time_zone','')
  )
  WHERE p.entity_key='bms.participants'
    AND p.record_id=v_original.record_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original participant changed' USING ERRCODE='40001'; END IF;

  IF v_original_rsvp_count=1 THEN
    v_proxy_rsvp_payload:=v_original_rsvp.payload || jsonb_build_object(
      'response','Proxy','response_date',to_char(current_date,'YYYY-MM-DD'),
      'proxy_nominee',v_alternate_name,'proxy_assignment_request_id',p_request_id::text
    );
    INSERT INTO convay_private.meeting_alternate_rsvp_intent(
      transaction_id,backend_pid,actor_id,tenant_id,meeting_id,rsvp_record_id,participant_id,request_id,payload_sha256
    ) VALUES (
      txid_current(),pg_backend_pid(),v_actor,p_tenant_id,p_meeting_id,v_original_rsvp.record_id,
      p_original_participant_id,p_request_id,encode(sha256(convert_to(v_proxy_rsvp_payload::text,'UTF8')),'hex')
    );
    UPDATE public.convay_entity_records r
    SET payload=v_proxy_rsvp_payload
    WHERE r.entity_key='bms.rsvp' AND r.record_id=v_original_rsvp.record_id
      AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id AND r.payload=v_original_rsvp.payload;
    IF NOT FOUND THEN RAISE EXCEPTION 'Original participant RSVP changed during alternate assignment' USING ERRCODE='40001'; END IF;
  END IF;

  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload)
  VALUES('bms.participants',p_alternate_record_id,p_tenant_id,v_actor,v_payload);

  v_alternate_rsvp_id:='RSVP-'||substr(md5(COALESCE(p_tenant_id::text,'global')||':'||p_meeting_id||':'||p_alternate_record_id),1,32);
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload)
  VALUES('bms.rsvp',v_alternate_rsvp_id,p_tenant_id,v_actor,jsonb_build_object(
    'id',v_alternate_rsvp_id,'rsvp_id',v_alternate_rsvp_id,
    'meeting_id',p_meeting_id,'participant_id',p_alternate_record_id,'response','Pending'
  ));

  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload)
  VALUES('bms.meetingParticipantLinks',p_alternate_link_id,p_tenant_id,v_actor,
    jsonb_build_object(
      'id',p_alternate_link_id,
      'meeting_id',p_meeting_id,
      'user_id',v_alternate_user,
      'participant_type','Delegate',
      'member_category',COALESCE(v_original_link.payload->>'member_category','general'),
      'attendance_requirement',COALESCE(v_original_link.payload->>'attendance_requirement','Mandatory'),
      'is_required',lower(COALESCE(v_original_link.payload->>'is_required','false')) IN ('true','yes','1'),
      'quorum_eligible',v_quorum,
      'voting_eligible',v_voting,
      'allow_proxy',false,
      'selection_source_type','proxy',
      'selection_source_id',p_original_participant_id,
      'selection_sources_json',jsonb_build_array(jsonb_build_object(
        'type','proxy','source_id',p_original_participant_id,
        'source_label',COALESCE(v_original.payload->>'name',v_original.payload->>'participant_name','Original participant')
      ))::text,
      'proxy_for_participant_id',p_original_participant_id,
      'proxy_for_user_id',v_original_user,
      'proxy_status','active',
      'proxy_request_id',p_request_id::text,
      'proxy_effective_meeting_id',p_meeting_id,
      'proxy_effective_meeting_date',COALESCE(v_meeting.payload->>'meeting_date',''),
      'proxy_effective_start_time',COALESCE(v_meeting.payload->>'start_time',''),
      'proxy_effective_end_time',COALESCE(v_meeting.payload->>'end_time',''),
      'proxy_effective_time_zone',COALESCE(v_meeting.payload->>'time_zone','')
    )
  );

  IF NOT EXISTS (
    SELECT 1 FROM public.convay_entity_records p
    WHERE p.entity_key='bms.participants' AND p.record_id=p_alternate_record_id
      AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id AND p.created_by=v_actor
      AND p.payload->>'user_id'=v_alternate_user::text
      AND p.payload->>'proxy_for_participant_id'=p_original_participant_id
      AND p.payload->>'alternate_status'='active'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.convay_entity_records l
    WHERE l.entity_key='bms.meetingParticipantLinks' AND l.record_id=p_alternate_link_id
      AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id AND l.payload->>'meeting_id'=p_meeting_id
      AND l.payload->>'user_id'=v_alternate_user::text
      AND l.payload->>'proxy_for_participant_id'=p_original_participant_id
      AND lower(COALESCE(l.payload->>'proxy_status',''))='active'
      AND lower(COALESCE(l.payload->>'quorum_eligible','false')) IN ('true','yes','1')=v_quorum
      AND lower(COALESCE(l.payload->>'voting_eligible','false')) IN ('true','yes','1')=v_voting
  ) THEN
    RAISE EXCEPTION 'Alternate assignment did not persist exactly' USING ERRCODE='40001';
  END IF;

  RETURN jsonb_build_object('state','assigned','replayed',false,
    'alternate_id',p_alternate_record_id,'alternate_link_id',p_alternate_link_id,
    'alternate_user_id',v_alternate_user,'meeting_id',p_meeting_id);
END
$function$;

CREATE OR REPLACE FUNCTION public.convay_revoke_meeting_alternate(
  p_tenant_id uuid,
  p_meeting_id text,
  p_original_participant_id text,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $function$
DECLARE
  v_actor uuid;
  v_meeting public.convay_entity_records%ROWTYPE;
  v_original public.convay_entity_records%ROWTYPE;
  v_original_link public.convay_entity_records%ROWTYPE;
  v_alternate public.convay_entity_records%ROWTYPE;
  v_alternate_link public.convay_entity_records%ROWTYPE;
  v_original_rsvp public.convay_entity_records%ROWTYPE;
  v_original_rsvp_payload jsonb;
  v_original_rsvp_id text;
  v_matches integer;
  v_original_voting boolean;
  v_original_quorum boolean;
  v_alt_id text;
  v_alt_link_id text;
BEGIN
  IF p_meeting_id IS NULL OR p_meeting_id<>btrim(p_meeting_id)
     OR length(p_meeting_id) NOT BETWEEN 1 AND 180
     OR p_original_participant_id IS NULL OR p_original_participant_id<>btrim(p_original_participant_id)
     OR length(p_original_participant_id) NOT BETWEEN 1 AND 180
     OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Exact meeting alternate identity required' USING ERRCODE='22023';
  END IF;

  v_actor:=convay_private.premeeting_actor(p_tenant_id,'mtg_participants');

  SELECT * INTO v_meeting
  FROM public.convay_entity_records m
  WHERE m.entity_key='bms.meetings' AND m.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND (m.record_id=p_meeting_id OR m.payload->>'meeting_id'=p_meeting_id)
  ORDER BY (m.record_id=p_meeting_id) DESC LIMIT 1 FOR UPDATE NOWAIT;
  IF NOT FOUND OR COALESCE(v_meeting.payload->>'meeting_id',v_meeting.record_id)<>p_meeting_id THEN
    RAISE EXCEPTION 'Current company meeting required' USING ERRCODE='42501';
  END IF;
  IF COALESCE(v_meeting.payload->>'approval_status','') NOT IN
     ('Draft','Pending Approval','Revision Requested','Approved','Scheduled','Published') THEN
    RAISE EXCEPTION 'Alternate changes are available before the meeting starts' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.convay_entity_records v
    WHERE v.entity_key='bms.votes'
      AND v.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND v.payload->>'meeting_id'=p_meeting_id
  ) THEN
    RAISE EXCEPTION 'A recorded ballot cannot be reassigned by proxy revocation' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_original
  FROM public.convay_entity_records p
  WHERE p.entity_key='bms.participants' AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND p.record_id=p_original_participant_id AND p.payload->>'meeting_id'=p_meeting_id
  FOR UPDATE NOWAIT;
  IF NOT FOUND OR COALESCE(v_original.payload->>'user_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Original meeting participant unavailable' USING ERRCODE='42501';
  END IF;

  SELECT count(*) INTO v_matches
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
    AND l.payload->>'user_id'=v_original.payload->>'user_id';
  IF v_matches<>1 THEN
    RAISE EXCEPTION 'Original participant link is missing or ambiguous' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_original_link
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
    AND l.payload->>'user_id'=v_original.payload->>'user_id'
  FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original participant link unavailable' USING ERRCODE='42501'; END IF;

  IF COALESCE(v_original_link.payload->>'proxy_status','')='revoked' THEN
    RETURN jsonb_build_object('state','revoked','replayed',true,'meeting_id',p_meeting_id,
      'alternate_id',v_original_link.payload->>'proxy_participant_id');
  END IF;
  IF COALESCE(v_original_link.payload->>'proxy_status','')<>'active' THEN
    RETURN jsonb_build_object('state','not_assigned','replayed',false,'meeting_id',p_meeting_id);
  END IF;

  v_alt_id:=v_original_link.payload->>'proxy_participant_id';
  v_alt_link_id:=v_original_link.payload->>'proxy_link_id';
  IF v_alt_id IS NULL OR v_alt_link_id IS NULL THEN
    RAISE EXCEPTION 'Alternate lineage is incomplete' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_alternate
  FROM public.convay_entity_records p
  WHERE p.entity_key='bms.participants' AND p.record_id=v_alt_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND p.payload->>'meeting_id'=p_meeting_id
  FOR UPDATE NOWAIT;
  SELECT * INTO v_alternate_link
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.record_id=v_alt_link_id
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
  FOR UPDATE NOWAIT;
  IF NOT FOUND OR v_alternate.record_id IS NULL THEN
    RAISE EXCEPTION 'Current alternate lineage unavailable' USING ERRCODE='23514';
  END IF;

  v_original_voting:=lower(COALESCE(v_original_link.payload->>'proxy_original_voting_eligible','false')) IN ('true','yes','1');
  v_original_quorum:=lower(COALESCE(v_original_link.payload->>'proxy_original_quorum_eligible','false')) IN ('true','yes','1');

  v_original_rsvp_id:=NULLIF(v_original_link.payload->>'proxy_original_rsvp_id','');
  v_original_rsvp_payload:=v_original_link.payload->'proxy_original_rsvp_payload';
  IF v_original_rsvp_id IS NOT NULL THEN
    IF jsonb_typeof(v_original_rsvp_payload)<>'object' THEN
      RAISE EXCEPTION 'Original participant RSVP snapshot is unavailable' USING ERRCODE='23514';
    END IF;
    SELECT * INTO v_original_rsvp
    FROM public.convay_entity_records r
    WHERE r.entity_key='bms.rsvp'
      AND r.record_id=v_original_rsvp_id
      AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND r.payload->>'meeting_id'=p_meeting_id
      AND r.payload->>'participant_id'=p_original_participant_id
    FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'Original participant RSVP is unavailable' USING ERRCODE='23514'; END IF;
    IF v_original_rsvp.payload->>'proxy_assignment_request_id'=v_original_link.payload->>'proxy_request_id' THEN
      IF v_original_rsvp.payload->>'response'='Proxy' THEN
        UPDATE public.convay_entity_records r
        SET payload=v_original_rsvp_payload
        WHERE r.entity_key='bms.rsvp' AND r.record_id=v_original_rsvp_id
          AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
          AND r.payload=v_original_rsvp.payload;
      ELSE
        UPDATE public.convay_entity_records r
        SET payload=r.payload-'proxy_nominee'-'proxy_assignment_request_id'
        WHERE r.entity_key='bms.rsvp' AND r.record_id=v_original_rsvp_id
          AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
          AND r.payload=v_original_rsvp.payload;
      END IF;
      IF NOT FOUND THEN RAISE EXCEPTION 'Original participant RSVP changed during alternate revocation' USING ERRCODE='40001'; END IF;
    END IF;
  END IF;

  UPDATE public.convay_entity_records l
  SET payload=l.payload || jsonb_build_object(
    'proxy_status','revoked',
    'proxy_revocation_request_id',p_request_id::text,
    'proxy_revoked_at',statement_timestamp(),
    'voting_eligible',v_original_voting,
    'quorum_eligible',v_original_quorum
  )
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.record_id=v_original_link.record_id
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original roster link changed' USING ERRCODE='40001'; END IF;

  UPDATE public.convay_entity_records l
  SET payload=l.payload || jsonb_build_object(
    'proxy_status','revoked','proxy_active',false,
    'voting_eligible',false,'quorum_eligible',false,
    'proxy_revocation_request_id',p_request_id::text,
    'proxy_revoked_at',statement_timestamp()
  )
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.record_id=v_alt_link_id
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Alternate roster link changed' USING ERRCODE='40001'; END IF;

  UPDATE public.convay_entity_records p
  SET payload=p.payload || jsonb_build_object(
    'alternate_status','revoked','proxy_status','revoked',
    'quorum_eligible','No','voting_eligible','No',
    'proxy_revocation_request_id',p_request_id::text,
    'proxy_revoked_at',statement_timestamp()
  )
  WHERE p.entity_key='bms.participants' AND p.record_id=v_alt_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Alternate participant changed' USING ERRCODE='40001'; END IF;

  UPDATE public.convay_entity_records p
  SET payload=p.payload || jsonb_build_object(
    'proxy_status','revoked',
    'quorum_eligible',CASE WHEN v_original_quorum THEN 'Yes' ELSE 'No' END,
    'voting_eligible',CASE WHEN v_original_voting THEN 'Yes' ELSE 'No' END,
    'proxy_revocation_request_id',p_request_id::text,
    'proxy_revoked_at',statement_timestamp()
  )
  WHERE p.entity_key='bms.participants' AND p.record_id=v_original.record_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original participant changed' USING ERRCODE='40001'; END IF;

  RETURN jsonb_build_object('state','revoked','replayed',false,'meeting_id',p_meeting_id,
    'alternate_id',v_alt_id,'alternate_link_id',v_alt_link_id);
END
$function$;

REVOKE ALL ON FUNCTION public.convay_assign_meeting_alternate(uuid,text,text,text,text,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_assign_meeting_alternate(uuid,text,text,text,text,uuid,text) TO authenticated;
REVOKE ALL ON FUNCTION public.convay_revoke_meeting_alternate(uuid,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_revoke_meeting_alternate(uuid,text,text,uuid) TO authenticated;

COMMIT;
),
  PRIMARY KEY(transaction_id,backend_pid,rsvp_record_id,request_id)
);
ALTER TABLE convay_private.meeting_alternate_rsvp_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.meeting_alternate_rsvp_intent FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION convay_private.guard_scoped_rsvp_response()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $
DECLARE owner_name name; user_text text; proxy_authorized boolean:=false;
BEGIN
 IF new.tenant_id IS NULL OR new.entity_key NOT IN ('bms.rsvp','bms.participants') THEN RETURN new; END IF;
 IF new.entity_key='bms.rsvp' THEN
   IF old.payload->'response' IS NOT DISTINCT FROM new.payload->'response'
    AND old.payload->'response_date' IS NOT DISTINCT FROM new.payload->'response_date'
    AND old.payload->'response_at' IS NOT DISTINCT FROM new.payload->'response_at'
    AND old.payload->'decline_reason' IS NOT DISTINCT FROM new.payload->'decline_reason'
    AND old.payload->'response_actor_id' IS NOT DISTINCT FROM new.payload->'response_actor_id'
    AND old.payload->'proxy_nominee' IS NOT DISTINCT FROM new.payload->'proxy_nominee' THEN RETURN new; END IF;
 ELSE
   IF old.payload->'rsvp_status' IS NOT DISTINCT FROM new.payload->'rsvp_status' THEN RETURN new; END IF;
 END IF;
 SELECT pg_catalog.pg_get_userbyid(p.proowner) INTO owner_name FROM pg_catalog.pg_proc p
  WHERE p.oid='convay_private.premeeting_manage(text,uuid,text,uuid,jsonb)'::regprocedure;
 IF current_user IS DISTINCT FROM owner_name OR auth.uid() IS NULL
    OR NOT convay_private.tenant_member_active(new.tenant_id)
 THEN RAISE EXCEPTION 'Use the revisioned RSVP response RPC' USING ERRCODE='42501'; END IF;
 IF new.entity_key='bms.rsvp' THEN
   SELECT p.payload->>'user_id' INTO user_text FROM public.convay_entity_records p
    WHERE p.entity_key='bms.participants' AND p.tenant_id=new.tenant_id AND p.record_id=new.payload->>'participant_id'
    AND p.payload->>'meeting_id'=new.payload->>'meeting_id';
 ELSE user_text:=new.payload->>'user_id'; END IF;
 IF user_text IS DISTINCT FROM auth.uid()::text THEN
   DELETE FROM convay_private.meeting_alternate_rsvp_intent i
   WHERE i.transaction_id=txid_current() AND i.backend_pid=pg_backend_pid()
     AND i.actor_id=auth.uid() AND i.tenant_id=new.tenant_id
     AND i.meeting_id=new.payload->>'meeting_id' AND i.rsvp_record_id=new.record_id
     AND i.participant_id=new.payload->>'participant_id'
     AND i.request_id=new.payload->>'proxy_assignment_request_id'
     AND i.payload_sha256=encode(sha256(convert_to(new.payload::text,'UTF8')),'hex')
   RETURNING true INTO proxy_authorized;
   IF NOT COALESCE(proxy_authorized,false) THEN RAISE EXCEPTION 'RSVP actor mismatch' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN new;
END $;

CREATE OR REPLACE FUNCTION public.convay_assign_meeting_alternate(
  p_tenant_id uuid,
  p_meeting_id text,
  p_original_participant_id text,
  p_alternate_record_id text,
  p_alternate_link_id text,
  p_request_id uuid,
  p_alternate_identity text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $function$
DECLARE
  v_actor uuid;
  v_meeting public.convay_entity_records%ROWTYPE;
  v_original public.convay_entity_records%ROWTYPE;
  v_original_link public.convay_entity_records%ROWTYPE;
  v_original_rsvp public.convay_entity_records%ROWTYPE;
  v_existing public.convay_entity_records%ROWTYPE;
  v_alternate_user uuid;
  v_alternate_name text;
  v_alternate_email text;
  v_alternate_rsvp_id text;
  v_original_rsvp_count integer;
  v_matches integer;
  v_original_user uuid;
  v_quorum boolean;
  v_voting boolean;
  v_payload jsonb;
BEGIN
  IF p_meeting_id IS NULL OR p_meeting_id<>btrim(p_meeting_id)
     OR length(p_meeting_id) NOT BETWEEN 1 AND 180
     OR p_original_participant_id IS NULL OR p_original_participant_id<>btrim(p_original_participant_id)
     OR length(p_original_participant_id) NOT BETWEEN 1 AND 180
     OR p_alternate_record_id IS NULL OR p_alternate_record_id !~ '^ALT-[A-Za-z0-9_-]{1,176}$'
     OR p_alternate_link_id IS NULL OR p_alternate_link_id !~ '^MPL-[A-Za-z0-9_-]{1,176}$'
     OR p_request_id IS NULL OR p_alternate_identity IS NULL
     OR p_alternate_identity<>btrim(p_alternate_identity)
     OR length(p_alternate_identity) NOT BETWEEN 1 AND 320 THEN
    RAISE EXCEPTION 'Exact meeting and alternate identity required' USING ERRCODE='22023';
  END IF;

  v_actor:=convay_private.premeeting_actor(p_tenant_id,'mtg_participants');

  SELECT * INTO v_meeting
  FROM public.convay_entity_records m
  WHERE m.entity_key='bms.meetings'
    AND m.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND (m.record_id=p_meeting_id OR m.payload->>'meeting_id'=p_meeting_id)
  ORDER BY (m.record_id=p_meeting_id) DESC
  LIMIT 1 FOR UPDATE NOWAIT;
  IF NOT FOUND OR COALESCE(v_meeting.payload->>'meeting_id',v_meeting.record_id)<>p_meeting_id THEN
    RAISE EXCEPTION 'Current company meeting required' USING ERRCODE='42501';
  END IF;
  IF COALESCE(v_meeting.payload->>'approval_status','') NOT IN
     ('Draft','Pending Approval','Revision Requested','Approved','Scheduled','Published') THEN
    RAISE EXCEPTION 'Alternate changes are available before the meeting starts' USING ERRCODE='23514';
  END IF;
  IF lower(COALESCE(v_meeting.payload->>'allow_proxy_attendance','false')) NOT IN ('true','yes','1') THEN
    RAISE EXCEPTION 'Meeting policy does not permit alternate attendance' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.convay_entity_records v
    WHERE v.entity_key='bms.votes'
      AND v.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND v.payload->>'meeting_id'=p_meeting_id
  ) THEN
    RAISE EXCEPTION 'Alternate changes are closed after a ballot is recorded' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_original
  FROM public.convay_entity_records p
  WHERE p.entity_key='bms.participants'
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND p.record_id=p_original_participant_id
    AND p.payload->>'meeting_id'=p_meeting_id
  FOR UPDATE NOWAIT;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Original meeting participant unavailable' USING ERRCODE='42501';
  END IF;
  IF COALESCE(v_original.payload->>'user_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Original participant must have a linked account' USING ERRCODE='23514';
  END IF;
  v_original_user:=(v_original.payload->>'user_id')::uuid;
  PERFORM convay_private.premeeting_member(p_tenant_id,v_original_user);

  SELECT count(*) INTO v_matches
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks'
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
    AND l.payload->>'user_id'=v_original_user::text;
  IF v_matches<>1 THEN
    RAISE EXCEPTION 'Canonical original participant link is missing or ambiguous' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_original_link
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks'
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
    AND l.payload->>'user_id'=v_original_user::text
  FOR UPDATE NOWAIT;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Canonical original participant link unavailable' USING ERRCODE='42501';
  END IF;
  IF lower(COALESCE(v_original_link.payload->>'allow_proxy','false')) NOT IN ('true','yes','1') THEN
    RAISE EXCEPTION 'This participant has not permitted an alternate' USING ERRCODE='42501';
  END IF;

  SELECT count(*) INTO v_original_rsvp_count
  FROM public.convay_entity_records r
  WHERE r.entity_key='bms.rsvp'
    AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND r.payload->>'meeting_id'=p_meeting_id
    AND r.payload->>'participant_id'=p_original_participant_id;
  IF v_original_rsvp_count>1 THEN
    RAISE EXCEPTION 'Original participant RSVP is ambiguous' USING ERRCODE='23514';
  END IF;
  IF v_original_rsvp_count=1 THEN
    SELECT * INTO v_original_rsvp
    FROM public.convay_entity_records r
    WHERE r.entity_key='bms.rsvp'
      AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND r.payload->>'meeting_id'=p_meeting_id
      AND r.payload->>'participant_id'=p_original_participant_id
    FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'Original participant RSVP changed' USING ERRCODE='40001'; END IF;
  END IF;

  SELECT count(*),
         (array_agg(p.user_id ORDER BY p.user_id))[1],
         (array_agg(p.display_name ORDER BY p.user_id))[1],
         (array_agg(COALESCE(p.email,'') ORDER BY p.user_id))[1]
    INTO v_matches,v_alternate_user,v_alternate_name,v_alternate_email
  FROM public.user_profiles p
  WHERE p.account_status='active'
    AND (lower(btrim(p.display_name))=lower(p_alternate_identity)
      OR lower(btrim(COALESCE(p.email,'')))=lower(p_alternate_identity))
    AND (
      (p_tenant_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM convay_private.tenant_memberships tm
        JOIN convay_private.tenants t ON t.id=tm.tenant_id
        WHERE tm.tenant_id=p_tenant_id AND tm.user_id=p.user_id
          AND tm.membership_state='active' AND tm.revoked_at IS NULL
          AND tm.revision>0 AND t.lifecycle_state='active'
      ))
      OR
      (p_tenant_id IS NULL AND (p.account_role='super_admin' OR NOT EXISTS (
        SELECT 1 FROM convay_private.tenant_memberships tm
        JOIN convay_private.tenants t ON t.id=tm.tenant_id
        WHERE tm.user_id=p.user_id AND tm.membership_state='active'
          AND tm.revoked_at IS NULL AND t.lifecycle_state<>'offboarded'
      )))
    );
  IF v_matches<>1 OR v_alternate_user IS NULL THEN
    RAISE EXCEPTION 'Enter the exact name or email of one active meeting-company member' USING ERRCODE='42501';
  END IF;
  IF v_alternate_user=v_original_user THEN
    RAISE EXCEPTION 'Alternate must be a different participant' USING ERRCODE='23514';
  END IF;
  PERFORM convay_private.premeeting_member(p_tenant_id,v_alternate_user);

  SELECT * INTO v_existing
  FROM public.convay_entity_records p
  WHERE p.entity_key='bms.participants'
    AND p.record_id=p_alternate_record_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id
  FOR UPDATE NOWAIT;
  IF FOUND THEN
    IF v_existing.created_by=v_actor
       AND v_existing.payload->>'request_id'=p_request_id::text
       AND v_existing.payload->>'meeting_id'=p_meeting_id
       AND v_existing.payload->>'proxy_for_participant_id'=p_original_participant_id
       AND v_existing.payload->>'user_id'=v_alternate_user::text THEN
      RETURN jsonb_build_object('state',COALESCE(v_existing.payload->>'alternate_status','assigned'),
        'replayed',true,'alternate_id',p_alternate_record_id,'alternate_link_id',p_alternate_link_id,
        'alternate_user_id',v_alternate_user,'meeting_id',p_meeting_id);
    END IF;
    RAISE EXCEPTION 'Alternate request identity conflicts with an existing record' USING ERRCODE='40001';
  END IF;
  IF COALESCE(v_original_link.payload->>'proxy_status','')='active' THEN
    RAISE EXCEPTION 'Revoke the current alternate before assigning another' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.convay_entity_records l
    WHERE l.entity_key='bms.meetingParticipantLinks'
      AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND l.payload->>'meeting_id'=p_meeting_id
      AND l.payload->>'user_id'=v_alternate_user::text
  ) THEN
    RAISE EXCEPTION 'Alternate is already on this meeting roster' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.convay_entity_records l
    WHERE l.entity_key='bms.meetingParticipantLinks'
      AND l.record_id=p_alternate_link_id
  ) THEN
    RAISE EXCEPTION 'Alternate roster identity already exists' USING ERRCODE='40001';
  END IF;

  v_quorum:=lower(COALESCE(v_original_link.payload->>'quorum_eligible','false')) IN ('true','yes','1');
  v_voting:=lower(COALESCE(v_original_link.payload->>'voting_eligible','false')) IN ('true','yes','1');

  v_payload:=jsonb_build_object(
    'id',p_alternate_record_id,
    'participant_id',p_alternate_record_id,
    'meeting_id',p_meeting_id,
    'user_id',v_alternate_user,
    'meeting_title',COALESCE(v_meeting.payload->>'meeting_title',''),
    'name',v_alternate_name,
    'designation','Alternate',
    'organization',COALESCE(v_original.payload->>'organization',''),
    'role','Delegate',
    'attendance_requirement',COALESCE(v_original.payload->>'attendance_requirement',v_original_link.payload->>'attendance_requirement','Mandatory'),
    'quorum_eligible',CASE WHEN v_quorum THEN 'Yes' ELSE 'No' END,
    'voting_eligible',CASE WHEN v_voting THEN 'Yes' ELSE 'No' END,
    'email',v_alternate_email,
    'phone','',
    'rsvp_status','Pending',
    'attendance_status','Not Yet',
    'joined_at','',
    'left_at','',
    'proxy_for',COALESCE(v_original.payload->>'name',v_original.payload->>'participant_name',''),
    'proxy_for_participant_id',p_original_participant_id,
    'proxy_for_user_id',v_original_user,
    'is_alternate',true,
    'alternate_status','active',
    'alternate_effective_meeting_id',p_meeting_id,
    'alternate_effective_meeting_date',COALESCE(v_meeting.payload->>'meeting_date',''),
    'alternate_effective_start_time',COALESCE(v_meeting.payload->>'start_time',''),
    'alternate_effective_end_time',COALESCE(v_meeting.payload->>'end_time',''),
    'alternate_effective_time_zone',COALESCE(v_meeting.payload->>'time_zone',''),
    'request_id',p_request_id::text,
    'created_at',statement_timestamp()
  );

  UPDATE public.convay_entity_records l
  SET payload=l.payload || jsonb_build_object(
    'proxy_status','active',
    'proxy_user_id',v_alternate_user,
    'proxy_participant_id',p_alternate_record_id,
    'proxy_link_id',p_alternate_link_id,
    'proxy_request_id',p_request_id::text,
    'proxy_original_voting_eligible',v_voting,
    'proxy_original_quorum_eligible',v_quorum,
    'proxy_original_rsvp_id',CASE WHEN v_original_rsvp_count=1 THEN v_original_rsvp.record_id ELSE NULL END,
    'proxy_original_rsvp_payload',CASE WHEN v_original_rsvp_count=1 THEN v_original_rsvp.payload ELSE NULL END,
    'voting_eligible',false,
    'quorum_eligible',false
  )
  WHERE l.entity_key='bms.meetingParticipantLinks'
    AND l.record_id=v_original_link.record_id
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original roster link changed' USING ERRCODE='40001'; END IF;

  UPDATE public.convay_entity_records p
  SET payload=p.payload || jsonb_build_object(
    'proxy_status','active',
    'proxy_user_id',v_alternate_user,
    'proxy_participant_id',p_alternate_record_id,
    'quorum_eligible','No',
    'voting_eligible','No',
    'proxy_request_id',p_request_id::text,
    'proxy_nominee',v_alternate_name,
    'proxy_effective_meeting_id',p_meeting_id,
    'proxy_effective_meeting_date',COALESCE(v_meeting.payload->>'meeting_date',''),
    'proxy_effective_start_time',COALESCE(v_meeting.payload->>'start_time',''),
    'proxy_effective_end_time',COALESCE(v_meeting.payload->>'end_time',''),
    'proxy_effective_time_zone',COALESCE(v_meeting.payload->>'time_zone','')
  )
  WHERE p.entity_key='bms.participants'
    AND p.record_id=v_original.record_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original participant changed' USING ERRCODE='40001'; END IF;

  IF v_original_rsvp_count=1 THEN
    UPDATE public.convay_entity_records r
    SET payload=r.payload || jsonb_build_object(
      'response','Proxy',
      'response_date',to_char(current_date,'YYYY-MM-DD'),
      'proxy_nominee',v_alternate_name,
      'proxy_assignment_request_id',p_request_id::text
    )
    WHERE r.entity_key='bms.rsvp'
      AND r.record_id=v_original_rsvp.record_id
      AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND r.payload=v_original_rsvp.payload;
    IF NOT FOUND THEN RAISE EXCEPTION 'Original participant RSVP changed during alternate assignment' USING ERRCODE='40001'; END IF;
  END IF;

  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload)
  VALUES('bms.participants',p_alternate_record_id,p_tenant_id,v_actor,v_payload);

  v_alternate_rsvp_id:='RSVP-'||substr(md5(COALESCE(p_tenant_id::text,'global')||':'||p_meeting_id||':'||p_alternate_record_id),1,32);
  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload)
  VALUES('bms.rsvp',v_alternate_rsvp_id,p_tenant_id,v_actor,jsonb_build_object(
    'id',v_alternate_rsvp_id,'rsvp_id',v_alternate_rsvp_id,
    'meeting_id',p_meeting_id,'participant_id',p_alternate_record_id,'response','Pending'
  ));

  INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload)
  VALUES('bms.meetingParticipantLinks',p_alternate_link_id,p_tenant_id,v_actor,
    jsonb_build_object(
      'id',p_alternate_link_id,
      'meeting_id',p_meeting_id,
      'user_id',v_alternate_user,
      'participant_type','Delegate',
      'member_category',COALESCE(v_original_link.payload->>'member_category','general'),
      'attendance_requirement',COALESCE(v_original_link.payload->>'attendance_requirement','Mandatory'),
      'is_required',lower(COALESCE(v_original_link.payload->>'is_required','false')) IN ('true','yes','1'),
      'quorum_eligible',v_quorum,
      'voting_eligible',v_voting,
      'allow_proxy',false,
      'selection_source_type','proxy',
      'selection_source_id',p_original_participant_id,
      'selection_sources_json',jsonb_build_array(jsonb_build_object(
        'type','proxy','source_id',p_original_participant_id,
        'source_label',COALESCE(v_original.payload->>'name',v_original.payload->>'participant_name','Original participant')
      ))::text,
      'proxy_for_participant_id',p_original_participant_id,
      'proxy_for_user_id',v_original_user,
      'proxy_status','active',
      'proxy_request_id',p_request_id::text,
      'proxy_effective_meeting_id',p_meeting_id,
      'proxy_effective_meeting_date',COALESCE(v_meeting.payload->>'meeting_date',''),
      'proxy_effective_start_time',COALESCE(v_meeting.payload->>'start_time',''),
      'proxy_effective_end_time',COALESCE(v_meeting.payload->>'end_time',''),
      'proxy_effective_time_zone',COALESCE(v_meeting.payload->>'time_zone','')
    )
  );

  IF NOT EXISTS (
    SELECT 1 FROM public.convay_entity_records p
    WHERE p.entity_key='bms.participants' AND p.record_id=p_alternate_record_id
      AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id AND p.created_by=v_actor
      AND p.payload->>'user_id'=v_alternate_user::text
      AND p.payload->>'proxy_for_participant_id'=p_original_participant_id
      AND p.payload->>'alternate_status'='active'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.convay_entity_records l
    WHERE l.entity_key='bms.meetingParticipantLinks' AND l.record_id=p_alternate_link_id
      AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id AND l.payload->>'meeting_id'=p_meeting_id
      AND l.payload->>'user_id'=v_alternate_user::text
      AND l.payload->>'proxy_for_participant_id'=p_original_participant_id
      AND lower(COALESCE(l.payload->>'proxy_status',''))='active'
      AND lower(COALESCE(l.payload->>'quorum_eligible','false')) IN ('true','yes','1')=v_quorum
      AND lower(COALESCE(l.payload->>'voting_eligible','false')) IN ('true','yes','1')=v_voting
  ) THEN
    RAISE EXCEPTION 'Alternate assignment did not persist exactly' USING ERRCODE='40001';
  END IF;

  RETURN jsonb_build_object('state','assigned','replayed',false,
    'alternate_id',p_alternate_record_id,'alternate_link_id',p_alternate_link_id,
    'alternate_user_id',v_alternate_user,'meeting_id',p_meeting_id);
END
$function$;

CREATE OR REPLACE FUNCTION public.convay_revoke_meeting_alternate(
  p_tenant_id uuid,
  p_meeting_id text,
  p_original_participant_id text,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $function$
DECLARE
  v_actor uuid;
  v_meeting public.convay_entity_records%ROWTYPE;
  v_original public.convay_entity_records%ROWTYPE;
  v_original_link public.convay_entity_records%ROWTYPE;
  v_alternate public.convay_entity_records%ROWTYPE;
  v_alternate_link public.convay_entity_records%ROWTYPE;
  v_original_rsvp public.convay_entity_records%ROWTYPE;
  v_original_rsvp_payload jsonb;
  v_original_rsvp_id text;
  v_matches integer;
  v_original_voting boolean;
  v_original_quorum boolean;
  v_alt_id text;
  v_alt_link_id text;
BEGIN
  IF p_meeting_id IS NULL OR p_meeting_id<>btrim(p_meeting_id)
     OR length(p_meeting_id) NOT BETWEEN 1 AND 180
     OR p_original_participant_id IS NULL OR p_original_participant_id<>btrim(p_original_participant_id)
     OR length(p_original_participant_id) NOT BETWEEN 1 AND 180
     OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Exact meeting alternate identity required' USING ERRCODE='22023';
  END IF;

  v_actor:=convay_private.premeeting_actor(p_tenant_id,'mtg_participants');

  SELECT * INTO v_meeting
  FROM public.convay_entity_records m
  WHERE m.entity_key='bms.meetings' AND m.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND (m.record_id=p_meeting_id OR m.payload->>'meeting_id'=p_meeting_id)
  ORDER BY (m.record_id=p_meeting_id) DESC LIMIT 1 FOR UPDATE NOWAIT;
  IF NOT FOUND OR COALESCE(v_meeting.payload->>'meeting_id',v_meeting.record_id)<>p_meeting_id THEN
    RAISE EXCEPTION 'Current company meeting required' USING ERRCODE='42501';
  END IF;
  IF COALESCE(v_meeting.payload->>'approval_status','') NOT IN
     ('Draft','Pending Approval','Revision Requested','Approved','Scheduled','Published') THEN
    RAISE EXCEPTION 'Alternate changes are available before the meeting starts' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.convay_entity_records v
    WHERE v.entity_key='bms.votes'
      AND v.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND v.payload->>'meeting_id'=p_meeting_id
  ) THEN
    RAISE EXCEPTION 'A recorded ballot cannot be reassigned by proxy revocation' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_original
  FROM public.convay_entity_records p
  WHERE p.entity_key='bms.participants' AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND p.record_id=p_original_participant_id AND p.payload->>'meeting_id'=p_meeting_id
  FOR UPDATE NOWAIT;
  IF NOT FOUND OR COALESCE(v_original.payload->>'user_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Original meeting participant unavailable' USING ERRCODE='42501';
  END IF;

  SELECT count(*) INTO v_matches
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
    AND l.payload->>'user_id'=v_original.payload->>'user_id';
  IF v_matches<>1 THEN
    RAISE EXCEPTION 'Original participant link is missing or ambiguous' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_original_link
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
    AND l.payload->>'user_id'=v_original.payload->>'user_id'
  FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original participant link unavailable' USING ERRCODE='42501'; END IF;

  IF COALESCE(v_original_link.payload->>'proxy_status','')='revoked' THEN
    RETURN jsonb_build_object('state','revoked','replayed',true,'meeting_id',p_meeting_id,
      'alternate_id',v_original_link.payload->>'proxy_participant_id');
  END IF;
  IF COALESCE(v_original_link.payload->>'proxy_status','')<>'active' THEN
    RETURN jsonb_build_object('state','not_assigned','replayed',false,'meeting_id',p_meeting_id);
  END IF;

  v_alt_id:=v_original_link.payload->>'proxy_participant_id';
  v_alt_link_id:=v_original_link.payload->>'proxy_link_id';
  IF v_alt_id IS NULL OR v_alt_link_id IS NULL THEN
    RAISE EXCEPTION 'Alternate lineage is incomplete' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_alternate
  FROM public.convay_entity_records p
  WHERE p.entity_key='bms.participants' AND p.record_id=v_alt_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND p.payload->>'meeting_id'=p_meeting_id
  FOR UPDATE NOWAIT;
  SELECT * INTO v_alternate_link
  FROM public.convay_entity_records l
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.record_id=v_alt_link_id
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id
    AND l.payload->>'meeting_id'=p_meeting_id
  FOR UPDATE NOWAIT;
  IF NOT FOUND OR v_alternate.record_id IS NULL THEN
    RAISE EXCEPTION 'Current alternate lineage unavailable' USING ERRCODE='23514';
  END IF;

  v_original_voting:=lower(COALESCE(v_original_link.payload->>'proxy_original_voting_eligible','false')) IN ('true','yes','1');
  v_original_quorum:=lower(COALESCE(v_original_link.payload->>'proxy_original_quorum_eligible','false')) IN ('true','yes','1');

  v_original_rsvp_id:=NULLIF(v_original_link.payload->>'proxy_original_rsvp_id','');
  v_original_rsvp_payload:=v_original_link.payload->'proxy_original_rsvp_payload';
  IF v_original_rsvp_id IS NOT NULL THEN
    IF jsonb_typeof(v_original_rsvp_payload)<>'object' THEN
      RAISE EXCEPTION 'Original participant RSVP snapshot is unavailable' USING ERRCODE='23514';
    END IF;
    SELECT * INTO v_original_rsvp
    FROM public.convay_entity_records r
    WHERE r.entity_key='bms.rsvp'
      AND r.record_id=v_original_rsvp_id
      AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
      AND r.payload->>'meeting_id'=p_meeting_id
      AND r.payload->>'participant_id'=p_original_participant_id
    FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'Original participant RSVP is unavailable' USING ERRCODE='23514'; END IF;
    IF v_original_rsvp.payload->>'proxy_assignment_request_id'=v_original_link.payload->>'proxy_request_id' THEN
      IF v_original_rsvp.payload->>'response'='Proxy' THEN
        UPDATE public.convay_entity_records r
        SET payload=v_original_rsvp_payload
        WHERE r.entity_key='bms.rsvp' AND r.record_id=v_original_rsvp_id
          AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
          AND r.payload=v_original_rsvp.payload;
      ELSE
        UPDATE public.convay_entity_records r
        SET payload=r.payload-'proxy_nominee'-'proxy_assignment_request_id'
        WHERE r.entity_key='bms.rsvp' AND r.record_id=v_original_rsvp_id
          AND r.tenant_id IS NOT DISTINCT FROM p_tenant_id
          AND r.payload=v_original_rsvp.payload;
      END IF;
      IF NOT FOUND THEN RAISE EXCEPTION 'Original participant RSVP changed during alternate revocation' USING ERRCODE='40001'; END IF;
    END IF;
  END IF;

  UPDATE public.convay_entity_records l
  SET payload=l.payload || jsonb_build_object(
    'proxy_status','revoked',
    'proxy_revocation_request_id',p_request_id::text,
    'proxy_revoked_at',statement_timestamp(),
    'voting_eligible',v_original_voting,
    'quorum_eligible',v_original_quorum
  )
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.record_id=v_original_link.record_id
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original roster link changed' USING ERRCODE='40001'; END IF;

  UPDATE public.convay_entity_records l
  SET payload=l.payload || jsonb_build_object(
    'proxy_status','revoked','proxy_active',false,
    'voting_eligible',false,'quorum_eligible',false,
    'proxy_revocation_request_id',p_request_id::text,
    'proxy_revoked_at',statement_timestamp()
  )
  WHERE l.entity_key='bms.meetingParticipantLinks' AND l.record_id=v_alt_link_id
    AND l.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Alternate roster link changed' USING ERRCODE='40001'; END IF;

  UPDATE public.convay_entity_records p
  SET payload=p.payload || jsonb_build_object(
    'alternate_status','revoked','proxy_status','revoked',
    'quorum_eligible','No','voting_eligible','No',
    'proxy_revocation_request_id',p_request_id::text,
    'proxy_revoked_at',statement_timestamp()
  )
  WHERE p.entity_key='bms.participants' AND p.record_id=v_alt_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Alternate participant changed' USING ERRCODE='40001'; END IF;

  UPDATE public.convay_entity_records p
  SET payload=p.payload || jsonb_build_object(
    'proxy_status','revoked',
    'quorum_eligible',CASE WHEN v_original_quorum THEN 'Yes' ELSE 'No' END,
    'voting_eligible',CASE WHEN v_original_voting THEN 'Yes' ELSE 'No' END,
    'proxy_revocation_request_id',p_request_id::text,
    'proxy_revoked_at',statement_timestamp()
  )
  WHERE p.entity_key='bms.participants' AND p.record_id=v_original.record_id
    AND p.tenant_id IS NOT DISTINCT FROM p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original participant changed' USING ERRCODE='40001'; END IF;

  RETURN jsonb_build_object('state','revoked','replayed',false,'meeting_id',p_meeting_id,
    'alternate_id',v_alt_id,'alternate_link_id',v_alt_link_id);
END
$function$;

REVOKE ALL ON FUNCTION public.convay_assign_meeting_alternate(uuid,text,text,text,text,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_assign_meeting_alternate(uuid,text,text,text,text,uuid,text) TO authenticated;
REVOKE ALL ON FUNCTION public.convay_revoke_meeting_alternate(uuid,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_revoke_meeting_alternate(uuid,text,text,uuid) TO authenticated;

COMMIT;
