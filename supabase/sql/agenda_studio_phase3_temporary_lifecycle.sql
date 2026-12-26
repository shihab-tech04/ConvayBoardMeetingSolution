-- C16: exact tenant-owned live temporary agenda creation and closed review.
-- Candidate only. No membership creation, backfill, classification downgrade
-- or new activation policy. The existing C16 flag controls this path.
CREATE TABLE convay_private.studio_temporary_write_intent(
 transaction_id bigint NOT NULL,backend_pid int NOT NULL,actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL,entity_key text NOT NULL CHECK(entity_key IN ('bms.agenda','bms.meetingInteractions')),
 record_id text NOT NULL,action text NOT NULL CHECK(action IN ('INSERT','SUBMIT')),
 payload_sha256 text NOT NULL CHECK(payload_sha256~'^[0-9a-f]{64}$'),
 PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id,action)
);
ALTER TABLE convay_private.studio_temporary_write_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_temporary_write_intent FROM PUBLIC,anon,authenticated,service_role;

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
  IF NEW.entity_key IN ('bms.documents','bms.docversions','bms.doc.access') AND NEW.created_by=auth.uid()
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_view')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_upload')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_approve')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_share')
   AND convay_private.studio_tenant_enabled(NEW.tenant_id) THEN
   DELETE FROM convay_private.studio_publication_intent i WHERE i.transaction_id=txid_current() AND i.backend_pid=pg_backend_pid()
    AND i.actor_id=auth.uid() AND i.tenant_id=NEW.tenant_id AND i.entity_key=NEW.entity_key AND i.record_id=NEW.record_id
    AND i.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  IF NEW.entity_key IN ('bms.agenda','bms.meetingInteractions') AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND convay_private.studio_tenant_enabled(NEW.tenant_id)
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit') THEN
   DELETE FROM convay_private.studio_temporary_write_intent z WHERE z.transaction_id=txid_current()
    AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id
    AND z.entity_key=NEW.entity_key AND z.record_id=NEW.record_id AND z.action='INSERT'
    AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION convay_private.studio_temporary_source_scope(p_tenant uuid,p_meeting text,p_session text,p_live boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();m public.convay_entity_records;s record;n int:=0;active_count int:=0;open_count int:=0;selected_count int:=0;
BEGIN
 IF a IS NULL OR p_tenant IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') THEN
  RAISE EXCEPTION 'Authorized temporary agenda tenant required' USING ERRCODE='42501';END IF;
 SELECT * INTO m FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=p_meeting AND tenant_id=p_tenant FOR SHARE NOWAIT;
 IF NOT FOUND OR m.payload->>'meeting_id' IS DISTINCT FROM p_meeting THEN RAISE EXCEPTION 'Exact source meeting required' USING ERRCODE='23514';END IF;
 FOR s IN SELECT record_id,payload,tenant_id FROM public.convay_entity_records WHERE entity_key='bms.liveSessions'
  AND payload->>'meeting_id'=p_meeting ORDER BY record_id FOR SHARE NOWAIT LOOP
  IF s.tenant_id IS DISTINCT FROM p_tenant THEN RAISE EXCEPTION 'Meeting session tenant mismatch' USING ERRCODE='42501';END IF;
  n:=n+1;
  IF s.payload->>'session_status'='active' THEN active_count:=active_count+1;END IF;
  IF s.payload->>'session_status' IS DISTINCT FROM 'ended' THEN open_count:=open_count+1;END IF;
  IF s.record_id=p_session AND s.payload->>'session_status'=(CASE WHEN p_live THEN 'active' ELSE 'ended' END) THEN selected_count:=selected_count+1;END IF;
 END LOOP;
 IF p_live THEN
  IF NOT convay_private.studio_tenant_enabled(p_tenant)
   OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND phase3_temporary_promotion_enabled)
   OR EXISTS(SELECT 1 FROM unnest(ARRAY['agd_submit','mtg_view','mtg_update','mtg_join']) code WHERE NOT convay_private.studio_user_has_grant(p_tenant,a,code))
   OR NOT COALESCE(a::text IN (COALESCE(NULLIF(m.payload->>'chairperson_user_id',''),m.payload->>'chairperson'),COALESCE(NULLIF(m.payload->>'secretary_user_id',''),m.payload->>'secretary')),false)
  THEN RAISE EXCEPTION 'Assigned active meeting leader required' USING ERRCODE='42501';END IF;
  IF m.payload->>'approval_status' IS DISTINCT FROM 'In Progress' OR active_count<>1 OR open_count<>1 OR selected_count<>1 THEN
   RAISE EXCEPTION 'One exact active meeting session required' USING ERRCODE='23514';END IF;
 ELSE
  IF COALESCE(m.payload->>'approval_status','') NOT IN ('Awaiting Minutes','Completed','Closed','Minutes Under Review','Minutes Approved','Minutes Published','Archived')
   OR n=0 OR open_count<>0 OR selected_count<>1 THEN RAISE EXCEPTION 'Source meeting and every session must be closed before temporary review' USING ERRCODE='23514';END IF;
 END IF;
 RETURN m.payload;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_temporary_source_scope(uuid,text,text,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_guard_temporary_lifecycle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();old_temp boolean:=false;new_temp boolean:=false;old_status text;new_status text;old_history jsonb;new_history jsonb;event jsonb;action text;name text;source uuid;mid text;sid text;
BEGIN
 -- Leave existing unscoped legacy records untouched. A temporary tenant row
 -- cannot be converted into another record type or a permanent hierarchy.
 IF TG_OP<>'INSERT' THEN old_temp:=OLD.entity_key='bms.agenda' AND OLD.tenant_id IS NOT NULL AND OLD.payload->'is_temporary'='true'::jsonb;END IF;
 IF TG_OP<>'DELETE' THEN new_temp:=NEW.entity_key='bms.agenda' AND NEW.tenant_id IS NOT NULL AND NEW.payload->'is_temporary'='true'::jsonb;END IF;
 IF TG_OP='DELETE' THEN
  IF old_temp THEN RAISE EXCEPTION 'Preserve temporary source history' USING ERRCODE='42501';END IF;RETURN OLD;
 END IF;
 IF NEW.entity_key IN ('bms.meetingAgendaLinks','bms.agenda') AND NEW.tenant_id IS NOT NULL
  AND EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=NEW.tenant_id AND e.payload->'is_temporary'='true'::jsonb
   AND e.record_id=CASE WHEN NEW.entity_key='bms.agenda' THEN NEW.payload->>'parent_agenda_id' ELSE NEW.payload->>'agenda_id' END)
 THEN RAISE EXCEPTION 'Promote temporary agenda before permanent hierarchy or scheduling' USING ERRCODE='23514';END IF;
 IF TG_OP='INSERT' OR (NOT COALESCE(old_temp,false) AND NOT COALESCE(new_temp,false)) THEN RETURN NEW;END IF;
 IF old_temp IS DISTINCT FROM new_temp OR (NEW.entity_key,NEW.record_id,NEW.tenant_id,NEW.created_by) IS DISTINCT FROM (OLD.entity_key,OLD.record_id,OLD.tenant_id,OLD.created_by)
  OR (NEW.payload - ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by','archived_at','archived_by','agenda_title','description','purpose','proposed_decision','financial_impact','priority','estimated_duration','voting_required','preferred_meeting_date'])
   IS DISTINCT FROM (OLD.payload - ARRAY['approval_status','approval_history','meeting_readiness','updated_at','updated_by','archived_at','archived_by','agenda_title','description','purpose','proposed_decision','financial_impact','priority','estimated_duration','voting_required','preferred_meeting_date'])
 THEN RAISE EXCEPTION 'Temporary source identity is immutable' USING ERRCODE='42501';END IF;
 IF EXISTS(SELECT 1 FROM convay_private.studio_temporary_promotions p WHERE p.tenant_id=OLD.tenant_id AND p.source_id=OLD.record_id) THEN
  RAISE EXCEPTION 'Promoted temporary source is immutable' USING ERRCODE='42501';END IF;
 source:=OLD.tenant_id;mid:=OLD.payload->>'meeting_id';sid:=OLD.payload->>'source_session_id';
 old_status:=OLD.payload->>'approval_status';new_status:=NEW.payload->>'approval_status';
 old_history:=COALESCE(OLD.payload->'approval_history','[]'::jsonb);new_history:=COALESCE(NEW.payload->'approval_history','[]'::jsonb);
 IF old_status='Draft' AND new_status='Pending Approval' AND old_history='[]'::jsonb THEN
  DELETE FROM convay_private.studio_temporary_write_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()
   AND z.actor_id=a AND z.tenant_id=source AND z.entity_key='bms.agenda' AND z.record_id=OLD.record_id AND z.action='SUBMIT'
   AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
  IF NOT FOUND OR OLD.created_by IS DISTINCT FROM a THEN RAISE EXCEPTION 'Initial temporary submission requires exact transaction' USING ERRCODE='42501';END IF;
  PERFORM convay_private.studio_temporary_source_scope(source,mid,sid,true);
 ELSE
  PERFORM convay_private.studio_temporary_source_scope(source,mid,sid,false);
 END IF;
 IF old_status IS DISTINCT FROM new_status THEN
  IF NOT convay_private.studio_user_has_grant(source,a,CASE new_status WHEN 'Pending Approval' THEN 'agd_submit' WHEN 'Revision Requested' THEN 'agd_review' ELSE 'agd_approve' END) THEN
   RAISE EXCEPTION 'Current tenant lifecycle permission required' USING ERRCODE='42501';END IF;
  action:=CASE new_status WHEN 'Pending Approval' THEN 'submit' WHEN 'Approved' THEN 'approve' WHEN 'Rejected' THEN 'reject'
   WHEN 'Revision Requested' THEN 'request_revision' WHEN 'Reopened' THEN 'reopen' WHEN 'Archived' THEN 'archive' WHEN 'Draft' THEN 'restore' ELSE NULL END;
  IF action IS NULL OR jsonb_typeof(old_history) IS DISTINCT FROM 'array' OR jsonb_typeof(new_history) IS DISTINCT FROM 'array'
   OR jsonb_array_length(new_history)<>jsonb_array_length(old_history)+1 OR new_history-(jsonb_array_length(new_history)-1)<>old_history
  THEN RAISE EXCEPTION 'Append exactly one temporary agenda lifecycle event' USING ERRCODE='23514';END IF;
  event:=new_history->-1;
  IF event->>'action' IS DISTINCT FROM action OR event->>'status' IS DISTINCT FROM new_status OR event->>'prev_status' IS DISTINCT FROM old_status THEN
   RAISE EXCEPTION 'Temporary decision evidence does not match transition' USING ERRCODE='23514';END IF;
  SELECT display_name INTO name FROM public.user_profiles WHERE user_id=a AND account_status='active';
  IF name IS NULL THEN RAISE EXCEPTION 'Active review actor required' USING ERRCODE='42501';END IF;
  NEW.payload:=jsonb_set(NEW.payload,'{approval_history}',old_history||jsonb_build_array(event||jsonb_build_object('by',name,'actor_id',a,'at',statement_timestamp())));
 ELSIF new_history IS DISTINCT FROM old_history THEN RAISE EXCEPTION 'Temporary history is append-only' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_guard_temporary_lifecycle() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_a0_studio_temporary_lifecycle BEFORE INSERT OR UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW EXECUTE FUNCTION convay_private.studio_guard_temporary_lifecycle();

-- This narrow definer boundary derives tenant, body, actor and source from the
-- existing meeting. It accepts no arbitrary row/tenant/approval payload.
CREATE FUNCTION public.convay_create_temporary_agenda(p_meeting_id text,p_session_id text,p_agenda_id text,p_interaction_id text,p_title text,p_description text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid();t uuid;m jsonb;body text;name text;actor_role text;agenda jsonb;event jsonb;submitted jsonb;existing public.convay_entity_records;interaction public.convay_entity_records;at_time timestamptz:=now();
BEGIN
 IF a IS NULL OR p_meeting_id IS NULL OR p_session_id IS NULL OR p_agenda_id IS NULL OR p_interaction_id IS NULL
  OR p_meeting_id !~ '^[A-Za-z0-9_-]{1,180}$' OR p_session_id !~ '^[A-Za-z0-9_-]{1,180}$'
  OR p_agenda_id !~ '^TAGD-[A-Za-z0-9_-]{1,175}$' OR p_interaction_id !~ '^IA-[A-Za-z0-9_-]{1,177}$'
  OR p_title IS NULL OR p_title<>btrim(p_title) OR length(p_title) NOT BETWEEN 1 AND 250 OR p_description IS NULL OR length(p_description)>100000
 THEN RAISE EXCEPTION 'Exact temporary agenda arguments required' USING ERRCODE='22023';END IF;
 PERFORM convay_private.studio_validate_field_patch(jsonb_build_object('agenda_title',p_title),1,'Confidential');
 SELECT tenant_id INTO t FROM public.convay_entity_records WHERE entity_key='bms.meetings' AND record_id=p_meeting_id;
 IF t IS NULL OR NOT convay_private.studio_user_has_grant(t,a,'agd_submit') OR NOT convay_private.studio_user_has_grant(t,a,'agd_view')
  OR NOT convay_private.studio_user_has_grant(t,a,'mtg_view') THEN RAISE EXCEPTION 'Authorized tenant meeting required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':temporary:'||p_agenda_id,0));
 SELECT * INTO existing FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_agenda_id FOR SHARE;
 SELECT * INTO interaction FROM public.convay_entity_records WHERE entity_key='bms.meetingInteractions' AND record_id=p_interaction_id FOR SHARE;
 IF existing.record_id IS NOT NULL OR interaction.record_id IS NOT NULL THEN
  IF existing.tenant_id IS DISTINCT FROM t OR interaction.tenant_id IS DISTINCT FROM t OR existing.created_by IS DISTINCT FROM a OR interaction.created_by IS DISTINCT FROM a
   OR existing.payload->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR existing.payload->>'approval_status' IS DISTINCT FROM 'Pending Approval'
   OR existing.payload->>'meeting_id' IS DISTINCT FROM p_meeting_id OR existing.payload->>'source_session_id' IS DISTINCT FROM p_session_id OR existing.payload->>'source_interaction_id' IS DISTINCT FROM p_interaction_id
   OR existing.payload->>'agenda_title' IS DISTINCT FROM p_title OR existing.payload->>'description' IS DISTINCT FROM p_description
   OR interaction.payload->>'meeting_id' IS DISTINCT FROM p_meeting_id OR interaction.payload->>'agenda_id' IS DISTINCT FROM p_agenda_id
   OR interaction.payload->>'user_id' IS DISTINCT FROM a::text OR interaction.payload->>'interaction_type' IS DISTINCT FROM 'agenda_change'
   OR interaction.payload->'metadata'->'is_temporary' IS DISTINCT FROM 'true'::jsonb OR interaction.payload->'metadata'->>'session_id' IS DISTINCT FROM p_session_id
  THEN RAISE EXCEPTION 'Temporary request identity conflict' USING ERRCODE='40001';END IF;
  RETURN 3;
 END IF;
 m:=convay_private.studio_temporary_source_scope(t,p_meeting_id,p_session_id,true);
 body:=NULLIF(m->>'governance_body_id','');
 IF body IS NULL OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=t AND e.record_id=body AND e.payload->>'status'='Active')
 THEN RAISE EXCEPTION 'Existing active governance body required' USING ERRCODE='42501';END IF;
 SELECT display_name INTO name FROM public.user_profiles WHERE user_id=a AND account_status='active';
 IF name IS NULL THEN RAISE EXCEPTION 'Active author required' USING ERRCODE='42501';END IF;
 actor_role:=CASE WHEN a::text=COALESCE(NULLIF(m->>'chairperson_user_id',''),m->>'chairperson') THEN 'Chairperson' ELSE 'Secretary' END;
 agenda:=jsonb_build_object('id',p_agenda_id,'agenda_id',p_agenda_id,'agenda_reference',p_agenda_id,'agenda_title',p_title,'meeting_id',p_meeting_id,'meeting_title',COALESCE(m->>'meeting_title',''),
  'committee',COALESCE(m->>'committee',''),'meeting_type',COALESCE(m->>'meeting_type',''),'governance_body_id',body,'agenda_category','For Discussion','submitted_by',name,'submitting_division','',
  'owner_user_id',a::text,'purpose','For Discussion','proposed_decision','','priority','Normal','confidentiality','Confidential','estimated_duration','15 min','voting_required','No','financial_impact','None',
  'submission_date',current_date,'approval_status','Draft','meeting_readiness','In Review','description',p_description,'is_temporary',true,'agenda_level',1,'created_at',at_time,'approval_history','[]'::jsonb,
  'source_meeting_id',p_meeting_id,'source_session_id',p_session_id,'source_interaction_id',p_interaction_id);
 event:=jsonb_build_object('id',p_interaction_id,'meeting_id',p_meeting_id,'agenda_id',p_agenda_id,'user_id',a::text,'interaction_type','agenda_change','content','Temporary agenda created: '||p_title,
  'metadata',jsonb_build_object('agenda_id',p_agenda_id,'is_temporary',true,'session_id',p_session_id),'created_at',at_time);
 submitted:=agenda||jsonb_build_object('approval_status','Pending Approval','updated_at',at_time,'updated_by',name,'approval_history',jsonb_build_array(jsonb_build_object('status','Pending Approval','prev_status','Draft','action','submit','by',name,'actor_role',actor_role,'at',at_time,'note','Temporary agenda — post-meeting review','reason','')));
 INSERT INTO convay_private.studio_temporary_write_intent VALUES
  (txid_current(),pg_backend_pid(),a,t,'bms.agenda',p_agenda_id,'INSERT',encode(sha256(convert_to(agenda::text,'UTF8')),'hex')),
  (txid_current(),pg_backend_pid(),a,t,'bms.agenda',p_agenda_id,'SUBMIT',encode(sha256(convert_to(submitted::text,'UTF8')),'hex')),
  (txid_current(),pg_backend_pid(),a,t,'bms.meetingInteractions',p_interaction_id,'INSERT',encode(sha256(convert_to(event::text,'UTF8')),'hex'));
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES('bms.agenda',p_agenda_id,t,a,agenda);
 UPDATE public.convay_entity_records SET payload=submitted WHERE entity_key='bms.agenda' AND record_id=p_agenda_id AND tenant_id=t;
 IF NOT FOUND THEN RAISE EXCEPTION 'Temporary submission did not persist' USING ERRCODE='40001';END IF;
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,payload) VALUES('bms.meetingInteractions',p_interaction_id,t,a,event);
 IF EXISTS(SELECT 1 FROM convay_private.studio_temporary_write_intent WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid())
  OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.record_id=p_agenda_id AND e.tenant_id=t AND e.created_by=a AND e.payload->>'approval_status'='Pending Approval' AND e.payload->>'source_interaction_id'=p_interaction_id AND e.payload->>'source_session_id'=p_session_id)
  OR NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.meetingInteractions' AND e.record_id=p_interaction_id AND e.tenant_id=t AND e.created_by=a AND e.payload->>'meeting_id'=p_meeting_id AND e.payload->>'agenda_id'=p_agenda_id AND e.payload->'metadata'->>'session_id'=p_session_id AND e.payload->'metadata'->'is_temporary'='true'::jsonb)
 THEN RAISE EXCEPTION 'Exact temporary pair was not committed' USING ERRCODE='40001';END IF;
 RETURN 3;
END $$;
REVOKE ALL ON FUNCTION public.convay_create_temporary_agenda(text,text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_create_temporary_agenda(text,text,text,text,text,text) TO authenticated;

-- Final release capability projection. This creates no activation records,
-- does not flip runtime flags, and grants no write authority. Operations are
-- advertised only when the existing authorized tenant/configuration and
-- certified artifact prerequisites have all been independently enabled.
CREATE FUNCTION convay_private.studio_release_capabilities(p_tenant uuid,p_actor uuid,p_cap jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE c convay_private.studio_runtime_contract; ready boolean:=false; binding boolean:=false; scheduling boolean:=false;
 promotion boolean:=false; notifications boolean:=false; ops jsonb;
BEGIN
 IF p_actor IS NULL OR p_actor IS DISTINCT FROM auth.uid() OR NOT convay_private.studio_user_has_grant(p_tenant,p_actor,'agd_view')
 THEN RAISE EXCEPTION 'Exact authorized capability actor required' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT c FROM convay_private.studio_runtime_contract WHERE singleton;
 ops:=COALESCE(p_cap->'operations','[]'::jsonb)-'notifications_resolve';
 IF convay_private.studio_tenant_enabled(p_tenant) AND c.phase2_workflow_enabled AND c.phase2_submission_enabled
  AND c.phase2_publication_enabled AND convay_private.studio_c05_browser_enabled(p_tenant)
  AND (SELECT count(*) FROM convay_private.studio_render_certifications r WHERE r.tenant_id=p_tenant AND r.enabled
   AND r.organization<>'{}'::jsonb
   AND COALESCE(r.assets->>'bundle_sha256','')~'^[0-9a-f]{64}$'
   AND COALESCE(r.assets->>'css_sha256','')~'^[0-9a-f]{64}$'
   AND COALESCE(r.assets->>'font_css_sha256','')~'^[0-9a-f]{64}$'
   AND NULLIF(btrim(r.assets->>'chromium_version'),'') IS NOT NULL)=2
 THEN
  ready:=true;
  ops:=ops||'["send_submit"]'::jsonb;
  notifications:=c.phase2_notification_delivery_enabled;
  IF notifications THEN ops:=ops||'["notifications_resolve"]'::jsonb;END IF;
  binding:=c.phase3_meeting_binding_enabled AND convay_private.studio_user_has_grant(p_tenant,p_actor,'mtg_update');
  IF binding THEN
   ops:=ops||'["meeting_bind_approved","meeting_bind_approved_set"]'::jsonb;
   scheduling:=c.phase3_meeting_schedule_enabled
    AND to_regprocedure('convay_private.premeeting_actor(uuid,text)') IS NOT NULL
    AND to_regprocedure('convay_private.premeeting_manager(public.convay_entity_records)') IS NOT NULL
    AND to_regprocedure('convay_private.premeeting_roster(public.convay_entity_records)') IS NOT NULL
    AND to_regprocedure('convay_private.meeting_window(text,text,text,text)') IS NOT NULL;
  END IF;
  promotion:=c.phase3_temporary_promotion_enabled
    AND convay_private.studio_user_has_grant(p_tenant,p_actor,'agd_submit')
    AND convay_private.studio_user_has_grant(p_tenant,p_actor,'agd_approve')
    AND convay_private.studio_user_has_grant(p_tenant,p_actor,'mtg_view');
  IF promotion THEN ops:=ops||'["temp_agenda_promote"]'::jsonb;END IF;
 END IF;
 RETURN p_cap||jsonb_build_object('operations',ops,'phase2_workflow_enabled',ready,'phase3_lifecycle_enabled',ready,
  'phase3_meeting_schedule_enabled',scheduling,'atomic_self_approval',ready);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_release_capabilities(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
