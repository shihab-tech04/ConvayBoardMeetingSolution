-- AG-18/19 reviewed SQL candidate. NOT a hosted migration.
-- Existing RLS/transition/history protections stay in force. No data backfill,
-- tenant activation, role assignment or external side effect.
-- Private definer is only a trigger invariant: it needs to lock the actual
-- source meeting/session even when a reviewer lacks meeting update privileges.
-- No data is exposed and no elevated record mutation occurs.
CREATE OR REPLACE FUNCTION convay_private.assert_temporary_agenda_source(
  p_meeting text,p_tenant uuid,p_live boolean,p_session text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  m public.convay_entity_records%ROWTYPE;
  s record;
  v_actor uuid:=auth.uid();
  n integer:=0;
  active_count integer:=0;
  open_count integer:=0;
  selected_count integer:=0;
BEGIN
  IF v_actor IS NULL OR NOT convay_private.agenda_tenant_authorized(p_tenant)
     OR (p_tenant IS NOT NULL AND NOT convay_private.tenant_member_active(p_tenant))
     OR NOT convay_private.has_permission('agd_view') THEN
    RAISE EXCEPTION 'Authorized agenda tenant required' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT m FROM public.convay_entity_records
  WHERE entity_key='bms.meetings' AND (record_id=p_meeting OR payload->>'meeting_id'=p_meeting)
  FOR SHARE;
  IF m.tenant_id IS DISTINCT FROM p_tenant THEN
    RAISE EXCEPTION 'Temporary agenda source belongs to a different tenant' USING ERRCODE='42501';
  END IF;
  FOR s IN SELECT record_id,payload,tenant_id FROM public.convay_entity_records
    WHERE entity_key='bms.liveSessions'
    AND payload->>'meeting_id' IN (m.record_id,m.payload->>'meeting_id')
    ORDER BY record_id FOR SHARE
  LOOP
    IF s.tenant_id IS DISTINCT FROM p_tenant THEN
      RAISE EXCEPTION 'Meeting session tenant mismatch' USING ERRCODE='42501';
    END IF;
    n:=n+1;
    IF s.payload->>'session_status'='active' THEN active_count:=active_count+1; END IF;
    IF s.payload->>'session_status' IS DISTINCT FROM 'ended' THEN open_count:=open_count+1; END IF;
    IF s.record_id=p_session AND s.payload->>'session_status'='active' THEN selected_count:=selected_count+1; END IF;
  END LOOP;
  IF p_live THEN
    IF NOT convay_private.has_permission('agd_submit') OR NOT convay_private.has_permission('mtg_update')
       OR NOT convay_private.has_permission('mtg_join') OR NOT convay_private.has_permission('mtg_view')
       OR NOT COALESCE(v_actor::text IN (
          COALESCE(NULLIF(m.payload->>'chairperson_user_id',''),m.payload->>'chairperson'),
          COALESCE(NULLIF(m.payload->>'secretary_user_id',''),m.payload->>'secretary')),false) THEN
      RAISE EXCEPTION 'Only the assigned chair or secretary may add a live temporary agenda' USING ERRCODE='42501';
    END IF;
    IF m.payload->>'approval_status' IS DISTINCT FROM 'In Progress' OR active_count<>1 OR open_count<>1 OR selected_count<>1 THEN
      RAISE EXCEPTION 'One exact active meeting session is required' USING ERRCODE='23514';
    END IF;
  ELSE
    IF COALESCE(m.payload->>'approval_status','') NOT IN
       ('Awaiting Minutes','Completed','Closed','Minutes Under Review','Minutes Approved','Minutes Published','Archived')
       OR n=0 OR open_count<>0 THEN
      RAISE EXCEPTION 'The source meeting and every session must be closed before temporary review' USING ERRCODE='23514';
    END IF;
  END IF;
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  RAISE EXCEPTION 'Unique source meeting required' USING ERRCODE='23514';
END $fn$;
REVOKE ALL ON FUNCTION convay_private.assert_temporary_agenda_source(text,uuid,boolean,text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION convay_private.guard_temporary_agenda_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  v_actor uuid:=auth.uid();
  v_name text;
  old_temp boolean:=false;
  new_temp boolean:=false;
  v_old_status text;
  v_new_status text;
  v_src public.convay_entity_records%ROWTYPE;
  v_old_history jsonb;
  v_new_history jsonb;
  v_event jsonb;
  v_expected_action text;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.entity_key='bms.agenda' AND (OLD.payload->'is_temporary'='true'::jsonb OR OLD.payload ? 'source_temporary_agenda_id') THEN
      RAISE EXCEPTION 'Preserve temporary agenda and promotion provenance; use reviewed lifecycle' USING ERRCODE='42501';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND (TG_OP='INSERT'
    OR NEW.payload->>'agenda_id' IS DISTINCT FROM OLD.payload->>'agenda_id'
    OR NEW.payload->>'meeting_id' IS DISTINCT FROM OLD.payload->>'meeting_id') AND EXISTS (
    SELECT 1 FROM public.convay_entity_records a WHERE a.entity_key='bms.agenda' AND (a.record_id=NEW.payload->>'agenda_id' OR a.payload->>'agenda_id'=NEW.payload->>'agenda_id') AND a.payload->'is_temporary'='true'::jsonb
  ) THEN RAISE EXCEPTION 'Promote the approved temporary agenda before scheduling a permanent item' USING ERRCODE='23514'; END IF;
  IF NEW.entity_key<>'bms.agenda' THEN RETURN NEW; END IF;
  new_temp:=COALESCE(NEW.payload->'is_temporary'='true'::jsonb,false);
  IF TG_OP='UPDATE' THEN old_temp:=COALESCE(OLD.payload->'is_temporary'='true'::jsonb,false); END IF;
  IF NEW.payload ? 'is_temporary' AND jsonb_typeof(NEW.payload->'is_temporary') NOT IN ('boolean','null') THEN
    RAISE EXCEPTION 'Invalid temporary agenda marker' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND (old_temp IS DISTINCT FROM new_temp OR
      NEW.payload->'source_temporary_agenda_id' IS DISTINCT FROM OLD.payload->'source_temporary_agenda_id' OR
      NEW.payload->'source_meeting_id' IS DISTINCT FROM OLD.payload->'source_meeting_id') THEN
    RAISE EXCEPTION 'Temporary identity and promotion provenance cannot be rewritten' USING ERRCODE='42501';
  END IF;
  IF NULLIF(NEW.payload->>'parent_agenda_id','') IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.convay_entity_records p WHERE p.entity_key='bms.agenda'
      AND (p.record_id=NEW.payload->>'parent_agenda_id' OR p.payload->>'agenda_id'=NEW.payload->>'parent_agenda_id')
      AND p.payload->'is_temporary'='true'::jsonb
  ) THEN
    RAISE EXCEPTION 'A temporary agenda is not a permanent hierarchy parent' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' AND NEW.payload ? 'source_temporary_agenda_id' THEN
    IF new_temp OR v_actor IS NULL OR NOT convay_private.has_permission('agd_approve')
       OR NOT convay_private.has_permission('agd_submit') THEN
      RAISE EXCEPTION 'Agenda promotion requires author and approver permissions' USING ERRCODE='42501';
    END IF;
    SELECT * INTO STRICT v_src FROM public.convay_entity_records WHERE entity_key='bms.agenda'
      AND record_id=NEW.payload->>'source_temporary_agenda_id' FOR SHARE;
    IF v_src.tenant_id IS DISTINCT FROM NEW.tenant_id OR v_src.payload->'is_temporary' IS DISTINCT FROM 'true'::jsonb
      OR v_src.payload->>'approval_status' IS DISTINCT FROM 'Approved'
      OR NULLIF(v_src.payload->>'archived_at','') IS NOT NULL
      OR NEW.payload->>'source_meeting_id' IS DISTINCT FROM v_src.payload->>'meeting_id'
      OR NEW.payload->>'approval_status' IS DISTINCT FROM 'Draft'
      OR NULLIF(NEW.payload->>'meeting_id','') IS NOT NULL
      OR NULLIF(NEW.payload->>'parent_agenda_id','') IS NOT NULL
      OR NEW.payload->>'owner_user_id' IS DISTINCT FROM v_actor::text
      OR NEW.payload->>'agenda_title' IS DISTINCT FROM v_src.payload->>'agenda_title' THEN
      RAISE EXCEPTION 'Promotion must preserve an approved source and create an independent Draft' USING ERRCODE='23514';
    END IF;
    PERFORM convay_private.assert_temporary_agenda_source(v_src.payload->>'meeting_id',v_src.tenant_id,false,NULL);
  END IF;
  IF NOT new_temp THEN RETURN NEW; END IF;
  SELECT p.display_name INTO v_name FROM public.user_profiles p WHERE p.user_id=v_actor AND p.account_status='active';
  IF v_name IS NULL THEN RAISE EXCEPTION 'Active actor required' USING ERRCODE='42501'; END IF;
  v_new_status:=COALESCE(NEW.payload->>'approval_status','Draft');
  IF NULLIF(NEW.payload->>'parent_agenda_id','') IS NOT NULL OR COALESCE(NEW.payload->>'agenda_level','1')<>'1' THEN
    RAISE EXCEPTION 'Temporary agenda must be standalone' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' THEN
    IF v_new_status<>'Draft' OR NEW.payload->>'owner_user_id' IS DISTINCT FROM v_actor::text
       OR NULLIF(NEW.payload->>'source_interaction_id','') IS NULL
       OR NULLIF(NEW.payload->>'source_session_id','') IS NULL
       OR NULLIF(BTRIM(NEW.payload->>'agenda_title'),'') IS NULL
       OR COALESCE(NEW.payload->'approval_history','[]'::jsonb)<>'[]'::jsonb THEN
      RAISE EXCEPTION 'Create a valid temporary Draft with exact source and actor' USING ERRCODE='23514';
    END IF;
    PERFORM convay_private.assert_temporary_agenda_source(NEW.payload->>'meeting_id',NEW.tenant_id,true,NEW.payload->>'source_session_id');
    RETURN NEW;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR
    (NEW.payload - ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by','archived_at','archived_by','agenda_title','description','purpose','proposed_decision','financial_impact','priority','estimated_duration','voting_required','preferred_meeting_date'])
    IS DISTINCT FROM
    (OLD.payload - ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by','archived_at','archived_by','agenda_title','description','purpose','proposed_decision','financial_impact','priority','estimated_duration','voting_required','preferred_meeting_date']) THEN
    RAISE EXCEPTION 'Temporary source identity is immutable' USING ERRCODE='42501';
  END IF;
  v_old_status:=COALESCE(OLD.payload->>'approval_status','Draft');
  v_old_history:=COALESCE(OLD.payload->'approval_history','[]'::jsonb);
  v_new_history:=COALESCE(NEW.payload->'approval_history','[]'::jsonb);
  IF v_old_status='Draft' AND v_new_status='Pending Approval' AND
     OLD.payload ? 'source_session_id' AND v_old_history='[]'::jsonb THEN
    PERFORM convay_private.assert_temporary_agenda_source(NEW.payload->>'meeting_id',NEW.tenant_id,true,NEW.payload->>'source_session_id');
    IF OLD.created_by IS DISTINCT FROM v_actor OR
      (NEW.payload - ARRAY['approval_status','approval_history','updated_at','updated_by','meeting_readiness']) IS DISTINCT FROM
      (OLD.payload - ARRAY['approval_status','approval_history','updated_at','updated_by','meeting_readiness']) THEN
      RAISE EXCEPTION 'Live submission may only transition its exact Draft' USING ERRCODE='42501';
    END IF;
  ELSE
    PERFORM convay_private.assert_temporary_agenda_source(NEW.payload->>'meeting_id',NEW.tenant_id,false,NULL);
  END IF;
  IF v_old_status IS DISTINCT FROM v_new_status THEN
    v_expected_action:=CASE v_new_status WHEN 'Pending Approval' THEN 'submit' WHEN 'Approved' THEN 'approve'
      WHEN 'Rejected' THEN 'reject' WHEN 'Revision Requested' THEN 'request_revision'
      WHEN 'Reopened' THEN 'reopen' WHEN 'Archived' THEN 'archive' WHEN 'Draft' THEN 'restore' ELSE NULL END;
    IF v_expected_action IS NULL OR jsonb_typeof(v_new_history)<>'array' OR jsonb_typeof(v_old_history)<>'array'
       OR jsonb_array_length(v_new_history)<>jsonb_array_length(v_old_history)+1
       OR (v_new_history-(jsonb_array_length(v_new_history)-1))<>v_old_history THEN
      RAISE EXCEPTION 'Append exactly one temporary agenda decision event' USING ERRCODE='23514';
    END IF;
    v_event:=v_new_history->-1;
    IF v_event->>'action' IS DISTINCT FROM v_expected_action OR v_event->>'status' IS DISTINCT FROM v_new_status
       OR v_event->>'prev_status' IS DISTINCT FROM v_old_status THEN
      RAISE EXCEPTION 'Temporary agenda decision history does not match transition' USING ERRCODE='23514';
    END IF;
    NEW.payload:=jsonb_set(NEW.payload,'{approval_history}',v_old_history||jsonb_build_array(v_event||jsonb_build_object('by',v_name,'actor_id',v_actor,'at',clock_timestamp())));
  ELSIF v_new_history IS DISTINCT FROM v_old_history THEN
    RAISE EXCEPTION 'Temporary agenda history is append-only through a decision' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  RAISE EXCEPTION 'Unique approved promotion source required' USING ERRCODE='23514';
END $fn$;
REVOKE ALL ON FUNCTION convay_private.guard_temporary_agenda_write() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS convay_a0_temporary_agenda_guard ON public.convay_entity_records;
CREATE TRIGGER convay_a0_temporary_agenda_guard BEFORE INSERT OR UPDATE OF payload OR DELETE ON public.convay_entity_records
FOR EACH ROW EXECUTE FUNCTION convay_private.guard_temporary_agenda_write();

CREATE OR REPLACE FUNCTION convay_private.confirm_temporary_creation_pair()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a public.convay_entity_records%ROWTYPE; e public.convay_entity_records%ROWTYPE;
BEGIN
  SELECT * INTO STRICT a FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=NEW.record_id;
  SELECT * INTO STRICT e FROM public.convay_entity_records WHERE entity_key='bms.meetingInteractions'
    AND record_id=a.payload->>'source_interaction_id';
  IF a.payload->>'approval_status' IS DISTINCT FROM 'Pending Approval'
    OR e.tenant_id IS DISTINCT FROM a.tenant_id OR e.created_by IS DISTINCT FROM a.created_by
    OR e.payload->>'meeting_id' IS DISTINCT FROM a.payload->>'meeting_id'
    OR e.payload->>'agenda_id' IS DISTINCT FROM a.record_id
    OR e.payload->>'user_id' IS DISTINCT FROM a.created_by::text
    OR e.payload->>'interaction_type' IS DISTINCT FROM 'agenda_change'
    OR e.payload->'metadata'->'is_temporary' IS DISTINCT FROM 'true'::jsonb
    OR e.payload->'metadata'->>'session_id' IS DISTINCT FROM a.payload->>'source_session_id' THEN
    RAISE EXCEPTION 'Temporary agenda and its exact interaction must commit together' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  RAISE EXCEPTION 'Temporary agenda and its exact interaction must commit together' USING ERRCODE='23514';
END $fn$;
REVOKE ALL ON FUNCTION convay_private.confirm_temporary_creation_pair() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS convay_c2_confirm_temporary_creation_pair ON public.convay_entity_records;
CREATE CONSTRAINT TRIGGER convay_c2_confirm_temporary_creation_pair AFTER INSERT ON public.convay_entity_records
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.entity_key='bms.agenda' AND NEW.payload->'is_temporary'='true'::jsonb)
EXECUTE FUNCTION convay_private.confirm_temporary_creation_pair();

CREATE UNIQUE INDEX IF NOT EXISTS convay_one_permanent_promotion_per_temporary
ON public.convay_entity_records ((payload->>'source_temporary_agenda_id'))
WHERE entity_key='bms.agenda' AND payload ? 'source_temporary_agenda_id';

-- Invoker RPC uses existing RLS and creates only a Draft. The source and all
-- original decisions remain untouched. Retry recovers the one permanent ID.
CREATE OR REPLACE FUNCTION public.convay_promote_temporary_agenda(p_agenda_id text,p_expected_revision bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE
  a public.convay_entity_records%ROWTYPE;
  existing public.convay_entity_records%ROWTYPE;
  v_id text;
  v_name text;
  v_actor uuid:=auth.uid();
  v_payload jsonb;
BEGIN
  IF v_actor IS NULL OR NOT convay_private.has_permission('agd_submit') OR NOT convay_private.has_permission('agd_approve') THEN
    RAISE EXCEPTION 'Agenda promotion requires author and approver permissions' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT a FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_agenda_id FOR UPDATE;
  IF a.payload->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR a.payload->>'approval_status' IS DISTINCT FROM 'Approved'
     OR NULLIF(a.payload->>'archived_at','') IS NOT NULL OR a.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'An unchanged approved temporary agenda is required' USING ERRCODE='23514';
  END IF;
  -- Existing tenant activation gate remains authoritative; this RPC cannot
  -- create a tenant-owned row by bypassing the registry's INSERT grants.
  IF a.tenant_id IS NOT NULL THEN RAISE EXCEPTION 'Tenant-owned registry creation is not activated' USING ERRCODE='42501'; END IF;
  SELECT * INTO existing FROM public.convay_entity_records WHERE entity_key='bms.agenda'
    AND payload->>'source_temporary_agenda_id'=a.record_id;
  IF FOUND THEN RETURN jsonb_build_object('agenda_id',existing.record_id,'source_agenda_id',a.record_id,'replayed',true); END IF;
  SELECT display_name INTO v_name FROM public.user_profiles WHERE user_id=v_actor AND account_status='active';
  IF v_name IS NULL THEN RAISE EXCEPTION 'Active actor required' USING ERRCODE='42501'; END IF;
  v_id:='AGD-PROM-'||md5(a.record_id);
  v_payload:=jsonb_build_object(
    'id',v_id,'agenda_id',v_id,'agenda_reference',v_id,'agenda_title',a.payload->>'agenda_title',
    'description',COALESCE(a.payload->>'description',''),'committee',COALESCE(a.payload->>'committee',''),
    'meeting_type',COALESCE(a.payload->>'meeting_type',''),'agenda_category',COALESCE(a.payload->>'agenda_category','Governance'),
    'submitting_division',COALESCE(a.payload->>'submitting_division',''),'submitted_by',v_name,
    'purpose',COALESCE(a.payload->>'purpose','For Discussion'),'proposed_decision',COALESCE(a.payload->>'proposed_decision',''),
    'priority',COALESCE(a.payload->>'priority','Normal'),'confidentiality',COALESCE(a.payload->>'confidentiality','Confidential'),
    'estimated_duration',COALESCE(a.payload->>'estimated_duration',''),'voting_required',COALESCE(a.payload->>'voting_required','No'),
    'financial_impact',COALESCE(a.payload->>'financial_impact',''),'preferred_meeting_date',COALESCE(a.payload->>'preferred_meeting_date',''),
    'presenter_user_id',COALESCE(a.payload->>'presenter_user_id',''),'owner_user_id',v_actor::text,
    'meeting_id','','meeting_title','','approval_status','Draft','meeting_readiness','In Review',
    'is_temporary',false,'agenda_level',1,'approval_history','[]'::jsonb,
    'source_temporary_agenda_id',a.record_id,'source_meeting_id',a.payload->>'meeting_id',
    'created_at',clock_timestamp(),'submission_date',CURRENT_DATE);
  INSERT INTO public.convay_entity_records(entity_key,record_id,payload) VALUES ('bms.agenda',v_id,v_payload);
  RETURN jsonb_build_object('agenda_id',v_id,'source_agenda_id',a.record_id,'replayed',false);
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  RAISE EXCEPTION 'Authorized source agenda unavailable' USING ERRCODE='42501';
END $fn$;
REVOKE ALL ON FUNCTION public.convay_promote_temporary_agenda(text,bigint) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.convay_promote_temporary_agenda(text,bigint) TO authenticated;

-- Preserve original Super Admin authoring path for ordinary agendas.
CREATE OR REPLACE FUNCTION public.convay_superadmin_finalize_agenda(p_agenda_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_name text;
  v_root public.convay_entity_records%ROWTYPE;
  v_row public.convay_entity_records%ROWTYPE;
  v_node record;
  v_history jsonb;
  v_now timestamptz := clock_timestamp();
  v_count integer := 0;
  v_submit jsonb;
  v_approve jsonb;
BEGIN
  SELECT p.display_name INTO v_name FROM public.user_profiles p
  WHERE p.user_id=v_actor AND p.account_status='active' AND p.account_role='super_admin';
  IF v_name IS NULL OR NOT convay_private.has_permission('agd_submit')
    OR NOT convay_private.has_permission('agd_approve') THEN
    RAISE EXCEPTION 'Active platform Super Admin approval permission required' USING ERRCODE='42501';
  END IF;
  IF p_agenda_id IS NULL OR length(p_agenda_id) NOT BETWEEN 1 AND 180 THEN
    RAISE EXCEPTION 'Invalid agenda identity' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_root FROM public.convay_entity_records r
  WHERE r.entity_key='bms.agenda' AND r.record_id=p_agenda_id FOR UPDATE;
  IF NOT FOUND OR v_root.created_by IS DISTINCT FROM v_actor
     OR NULLIF(BTRIM(COALESCE(v_root.payload->>'parent_agenda_id','')),'') IS NOT NULL THEN
    RAISE EXCEPTION 'Only the Super Admin creator may finalize a parent agenda'
      USING ERRCODE='42501';
  END IF;
  IF v_root.payload->'is_temporary'='true'::jsonb THEN
    RAISE EXCEPTION 'Temporary agenda requires explicit post-meeting review' USING ERRCODE='42501';
  END IF;
  IF v_root.payload->>'approval_status'='Approved' THEN
    RETURN jsonb_build_object('agenda_id',p_agenda_id,'status','Approved',
      'auto_approved',true,'idempotent',true);
  END IF;
  IF COALESCE(v_root.payload->>'approval_status','Draft')<>'Draft' THEN
    RAISE EXCEPTION 'Only a saved Draft agenda may be finalized automatically'
      USING ERRCODE='23514';
  END IF;

  -- Complete descendants deepest-first. The SQL guards independently verify
  -- parent readiness, explicit approver history, tenancy and immutable content.
  FOR v_node IN
    WITH RECURSIVE tree(record_id,depth,path) AS (
      SELECT v_root.record_id,0,ARRAY[v_root.record_id]
      UNION ALL
      SELECT child.record_id,parent.depth+1,parent.path||child.record_id
      FROM public.convay_entity_records child
      JOIN tree parent ON child.payload->>'parent_agenda_id'=parent.record_id
      WHERE child.entity_key='bms.agenda'
        AND NOT child.record_id=ANY(parent.path) AND parent.depth<3
    )
    SELECT record_id,depth FROM tree ORDER BY depth DESC,record_id
  LOOP
    v_count:=v_count+1;
    IF v_count>150 THEN RAISE EXCEPTION 'Agenda tree exceeds the approval limit'
      USING ERRCODE='23514'; END IF;
    SELECT * INTO v_row FROM public.convay_entity_records r
    WHERE r.entity_key='bms.agenda' AND r.record_id=v_node.record_id FOR UPDATE;
    IF NOT FOUND OR v_row.created_by IS DISTINCT FROM v_actor
      OR v_row.tenant_id IS DISTINCT FROM v_root.tenant_id
      OR COALESCE(v_row.payload->>'approval_status','Draft')<>'Draft'
      OR NULLIF(BTRIM(COALESCE(v_row.payload->>'archived_at','')),'') IS NOT NULL THEN
      RAISE EXCEPTION 'All agenda items must be saved, editable and created by this Super Admin'
        USING ERRCODE='42501';
    END IF;
    IF LENGTH(BTRIM(COALESCE(v_row.payload->>'agenda_title','')))<2 THEN
      RAISE EXCEPTION 'An agenda item title is missing' USING ERRCODE='23514';
    END IF;
    IF v_node.depth>0 AND (
      LENGTH(BTRIM(COALESCE(v_row.payload->>'description','')))<1
      OR LENGTH(BTRIM(COALESCE(v_row.payload->>'estimated_duration','')))<1
    ) THEN
      RAISE EXCEPTION 'An agenda child is incomplete' USING ERRCODE='23514';
    END IF;
    v_history:=COALESCE(v_row.payload->'approval_history','[]'::jsonb);
    IF jsonb_typeof(v_history)<>'array' THEN
      RAISE EXCEPTION 'Agenda approval history is invalid' USING ERRCODE='23514'; END IF;
    v_submit:=jsonb_build_object(
      'status','Pending Approval','prev_status','Draft','action','submit',
      'by',v_name,'actor_id',v_actor,'actor_role','super_admin','at',v_now,
      'note','Super Admin authoring finalization','reason','');
    UPDATE public.convay_entity_records r
      SET payload=r.payload||jsonb_build_object(
        'approval_status','Pending Approval','meeting_readiness','In Review',
        'approval_history',v_history||jsonb_build_array(v_submit),
        'updated_at',v_now,'updated_by',v_name)
    WHERE r.entity_key='bms.agenda' AND r.record_id=v_node.record_id;
    v_approve:=jsonb_build_object(
      'status','Approved','prev_status','Pending Approval','action','approve',
      'by',v_name,'actor_id',v_actor,'actor_role','super_admin','at',v_now,
      'note','Automatically approved: authenticated Super Admin created this agenda',
      'reason','');
    UPDATE public.convay_entity_records r
      SET payload=r.payload||jsonb_build_object(
        'approval_status','Approved','meeting_readiness','Meeting Ready',
        'approval_history',v_history||jsonb_build_array(v_submit,v_approve),
        'approved_by',v_actor::text,'approved_at',v_now,
        'updated_at',v_now,'updated_by',v_name)
    WHERE r.entity_key='bms.agenda' AND r.record_id=v_node.record_id
      AND r.payload->>'approval_status'='Pending Approval';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Agenda status changed during finalization'
        USING ERRCODE='40001'; END IF;
  END LOOP;
  SELECT * INTO v_root FROM public.convay_entity_records r
    WHERE r.entity_key='bms.agenda' AND r.record_id=p_agenda_id;
  IF v_root.payload->>'approval_status'<>'Approved'
     OR v_root.payload->>'meeting_readiness'<>'Meeting Ready' THEN
    RAISE EXCEPTION 'Approved agenda SQL readback failed' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('agenda_id',p_agenda_id,'status','Approved',
    'auto_approved',true,'items_approved',v_count,'actor_id',v_actor);
END $fn$;
REVOKE ALL ON FUNCTION public.convay_superadmin_finalize_agenda(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_superadmin_finalize_agenda(text) TO authenticated;


