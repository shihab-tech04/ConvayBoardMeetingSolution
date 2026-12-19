-- Agenda governance setup uses the existing company membership and permissions.
-- Legacy unscoped records are never adopted or changed.
CREATE TABLE convay_private.studio_governance_write_intent (
 transaction_id bigint NOT NULL, backend_pid integer NOT NULL, actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL, entity_key text NOT NULL, record_id text NOT NULL,
 payload_sha256 text NOT NULL,
 PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id)
);
ALTER TABLE convay_private.studio_governance_write_intent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.studio_governance_write_intent FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.studio_write_governance_record(
 p_tenant uuid,p_actor uuid,p_entity text,p_id text,p_payload jsonb
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF p_actor IS NULL OR p_actor IS DISTINCT FROM auth.uid()
  OR p_entity NOT IN ('bms.govbodies','bms.governance_memberships')
  OR p_payload->>'id' IS DISTINCT FROM p_id
  OR NOT convay_private.studio_tenant_enabled(p_tenant)
  OR NOT convay_private.studio_user_has_grant(p_tenant,p_actor,'gov_body_manage')
 THEN RAISE EXCEPTION 'Governance management permission required' USING ERRCODE='42501'; END IF;
 INSERT INTO convay_private.studio_governance_write_intent
 VALUES(txid_current(),pg_backend_pid(),p_actor,p_tenant,p_entity,p_id,encode(sha256(convert_to(p_payload::text,'UTF8')),'hex'));
 INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,created_by,updated_by,payload)
 VALUES(p_entity,p_id,p_tenant,p_actor,p_actor,p_payload);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_write_governance_record(uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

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
  IF NEW.entity_key IN ('bms.govbodies','bms.governance_memberships')
   AND NEW.created_by=auth.uid()
   AND convay_private.studio_tenant_enabled(NEW.tenant_id)
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'gov_body_manage') THEN
   DELETE FROM convay_private.studio_governance_write_intent z
   WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()
    AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.entity_key=NEW.entity_key
    AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.convay_agenda_governance(
 p_tenant uuid DEFAULT NULL, p_action text DEFAULT 'list', p_body text DEFAULT NULL,
 p_name text DEFAULT NULL, p_type text DEFAULT NULL, p_user uuid DEFAULT NULL, p_role text DEFAULT 'member'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 a uuid:=auth.uid(); t uuid; candidates uuid[]; can_manage boolean; id_new text;
 body_name text; n text:=btrim(p_name); role_name text:=COALESCE(p_role,'member'); member_name text;
 body_rows jsonb; managed_rows jsonb:='[]'; member_rows jsonb:='[]'; payload jsonb;
BEGIN
 IF a IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='42501'; END IF;
 SELECT array_agg(m.tenant_id ORDER BY m.tenant_id) INTO candidates
 FROM convay_private.tenant_memberships m
 WHERE m.user_id=a AND (p_tenant IS NULL OR m.tenant_id=p_tenant)
  AND convay_private.studio_tenant_enabled(m.tenant_id)
  AND convay_private.studio_user_has_grant(m.tenant_id,a,'agd_view')
  AND convay_private.studio_user_has_grant(m.tenant_id,a,'gov_body_view');
 IF COALESCE(cardinality(candidates),0)<>1 THEN
  RAISE EXCEPTION 'Exact authorized company context required' USING ERRCODE='42501';
 END IF;
 t:=candidates[1]; can_manage:=convay_private.studio_user_has_grant(t,a,'gov_body_manage');
 IF p_action IS NULL OR p_action NOT IN ('list','create_body','add_member') THEN
  RAISE EXCEPTION 'Invalid governance action' USING ERRCODE='22023';
 END IF;
 IF p_action<>'list' THEN
  IF NOT can_manage THEN RAISE EXCEPTION 'Governance management permission required' USING ERRCODE='42501'; END IF;
  -- Serialize duplicate checks and body membership updates within this company.
  PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':agenda-governance',0));
  IF p_action='create_body' THEN
   IF n IS NULL OR length(n) NOT BETWEEN 1 AND 180 OR n ~ '[[:cntrl:]]'
    OR p_type IS NULL OR p_type NOT IN ('Board','Committee','Sub-Committee','Advisory Panel','Working Group')
    OR p_body IS NOT NULL OR p_user IS NOT NULL THEN
    RAISE EXCEPTION 'Valid body name and type required' USING ERRCODE='22023';
   END IF;
   IF EXISTS(SELECT 1 FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies' AND b.tenant_id=t
    AND lower(btrim(b.payload->>'body_name'))=lower(n) AND b.payload->>'status'='Active') THEN
    RAISE EXCEPTION 'An active body with this name already exists' USING ERRCODE='23505';
   END IF;
   id_new:='GB-'||gen_random_uuid()::text;
   payload:=jsonb_build_object('id',id_new,'body_id',id_new,'body_name',n,'body_type',p_type,
    'status','Active','member_count','0','establishment_date',current_date::text,
    'created_at',now(),'updated_at',now());
   PERFORM convay_private.studio_write_governance_record(t,a,'bms.govbodies',id_new,payload);
  ELSE
   SELECT b.payload->>'body_name' INTO body_name FROM public.convay_entity_records b
    WHERE b.entity_key='bms.govbodies' AND b.tenant_id=t AND b.record_id=p_body AND b.payload->>'status'='Active'
    FOR UPDATE;
   IF NOT FOUND OR p_user IS NULL OR role_name NOT IN ('chair','vice_chair','secretary','member','observer','alternate') THEN
    RAISE EXCEPTION 'Active body, member and valid role required' USING ERRCODE='22023';
   END IF;
   SELECT u.display_name INTO member_name FROM public.user_profiles u
    JOIN convay_private.tenant_memberships m ON m.user_id=u.user_id
    WHERE u.user_id=p_user AND u.account_status='active' AND m.tenant_id=t
     AND m.membership_state='active' AND m.revoked_at IS NULL AND m.revision>0;
   IF NOT FOUND THEN RAISE EXCEPTION 'Active company member required' USING ERRCODE='42501'; END IF;
   IF EXISTS(SELECT 1 FROM public.convay_entity_records m WHERE m.entity_key='bms.governance_memberships'
    AND m.tenant_id=t AND m.payload->>'gov_body_id'=p_body AND m.payload->>'user_id'=p_user::text
    AND m.payload->>'status'='active' AND (NULLIF(m.payload->>'end_date','') IS NULL
     OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date)) THEN
    RAISE EXCEPTION 'This member already belongs to the body' USING ERRCODE='23505';
   END IF;
   IF role_name='chair' AND EXISTS(SELECT 1 FROM public.convay_entity_records m
    WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=t
     AND m.payload->>'gov_body_id'=p_body AND m.payload->>'status'='active'
     AND m.payload->>'membership_role'='chair' AND (NULLIF(m.payload->>'end_date','') IS NULL
      OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date)) THEN
    RAISE EXCEPTION 'This body already has an active chair' USING ERRCODE='23505';
   END IF;
   id_new:='GM-'||gen_random_uuid()::text;
   payload:=jsonb_build_object('id',id_new,'membership_id',id_new,'gov_body_id',p_body,
    'gov_body_name',body_name,'user_id',p_user,'member_name',member_name,'membership_role',role_name,
    'status','active','start_date',current_date::text,'end_date','',
    'is_voting_member',role_name<>'observer','counts_for_quorum',role_name<>'observer','appointed_by',a,
    'created_at',now(),'updated_at',now());
   PERFORM convay_private.studio_write_governance_record(t,a,'bms.governance_memberships',id_new,payload);
   UPDATE public.convay_entity_records b SET payload=b.payload||jsonb_build_object(
    'member_count',(SELECT count(*)::text FROM public.convay_entity_records m
      WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=t
       AND m.payload->>'gov_body_id'=p_body AND m.payload->>'status'='active'),
    'updated_at',now()),updated_by=a
    WHERE b.entity_key='bms.govbodies' AND b.tenant_id=t AND b.record_id=p_body;
   id_new:=p_body;
  END IF;
 END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',b.record_id,'name',b.payload->>'body_name')
   ORDER BY b.payload->>'body_name',b.record_id),'[]'::jsonb) INTO body_rows
 FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies' AND b.tenant_id=t
  AND b.payload->>'status'='Active'
  AND convay_private.studio_recipient_eligible(t,a,a,b.record_id,'Internal','cc');
 IF can_manage THEN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',b.record_id,'name',b.payload->>'body_name')
   ORDER BY b.payload->>'body_name',b.record_id),'[]'::jsonb) INTO managed_rows
  FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies' AND b.tenant_id=t
   AND b.payload->>'status'='Active';
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',u.user_id,'name',u.display_name)
   ORDER BY u.display_name,u.user_id),'[]'::jsonb) INTO member_rows
  FROM public.user_profiles u JOIN convay_private.tenant_memberships m ON m.user_id=u.user_id
  WHERE m.tenant_id=t AND m.membership_state='active' AND m.revoked_at IS NULL AND m.revision>0
   AND u.account_status='active';
 END IF;
 RETURN jsonb_build_object('tenant_id',t,'can_manage',can_manage,'bodies',body_rows,
  'managed_bodies',managed_rows,'members',member_rows,'changed_body_id',CASE WHEN p_action='list' THEN NULL ELSE id_new END);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_governance(uuid,text,text,text,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_governance(uuid,text,text,text,text,uuid,text) TO authenticated;
NOTIFY pgrst,'reload schema';
