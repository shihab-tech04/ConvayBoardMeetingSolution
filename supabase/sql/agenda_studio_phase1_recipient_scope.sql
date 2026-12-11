-- C04 internal eligibility. No public grant or implicit Super Admin bypass.
-- Use the canonical bms.governance_memberships UUID identity contract from the
-- authoritative template runtime and lifecycle source. Never infer legacy names.
-- If its registry is not deployed/populated, body-scoped access fails closed.
CREATE OR REPLACE FUNCTION convay_private.studio_user_has_grant(p_tenant uuid,p_user uuid,p_permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS (
  SELECT 1 FROM convay_private.tenant_memberships m
  JOIN convay_private.tenants t ON t.id=m.tenant_id
  JOIN public.user_profiles u ON u.user_id=m.user_id
  JOIN public.convay_user_roles ur ON ur.user_id=u.user_id
  JOIN public.convay_roles r ON r.id=ur.role_id
  JOIN public.convay_role_permissions rp ON rp.role_id=r.id
  JOIN public.convay_permissions p ON p.id=rp.permission_id
  WHERE m.tenant_id=p_tenant AND m.user_id=p_user AND m.membership_state='active'
    AND m.revoked_at IS NULL AND m.revision>0 AND t.lifecycle_state='active'
    AND u.account_status='active' AND r.status='Active' AND p.status='Active' AND p.id=p_permission
 )
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_require_maker(p_tenant uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_actor uuid:=auth.uid();
BEGIN
 IF v_actor IS NULL OR p_tenant IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,v_actor,'agd_view')
  OR NOT convay_private.studio_user_has_grant(p_tenant,v_actor,'agd_submit') THEN
   RAISE EXCEPTION 'Current maker and active company membership required' USING ERRCODE='42501';
 END IF;
 RETURN v_actor;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_membership_date(p_value text) RETURNS date
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE d date;
BEGIN
 IF p_value IS NULL OR p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN NULL; END IF;
 BEGIN d:=p_value::date; EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RETURN NULL; END;
 IF to_char(d,'YYYY-MM-DD')<>p_value THEN RETURN NULL; END IF;
 RETURN d;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_membership_date(text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION convay_private.studio_recipient_eligible(
 p_tenant uuid,p_actor uuid,p_user uuid,p_body text,p_confidentiality text,p_kind text
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE b jsonb;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('to','cc') OR p_user IS NULL OR
    NOT convay_private.studio_user_has_grant(p_tenant,p_user,CASE WHEN p_kind='to' THEN 'agd_approve' ELSE 'agd_view' END) THEN RETURN false; END IF;
 IF p_kind='to' AND p_user=p_actor AND NOT EXISTS(
    SELECT 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=p_tenant AND m.user_id=p_actor
     AND m.membership_role='tenant_admin' AND m.membership_state='active' AND m.revoked_at IS NULL
 ) THEN RETURN false; END IF;
 -- No confirmed classification-specific grant mapping exists in current hosted
 -- permission catalog. Higher classifications intentionally fail closed until mapped.
 IF p_confidentiality IS NULL OR p_confidentiality NOT IN ('Public','Internal') THEN RETURN false; END IF;
 IF p_body IS NOT NULL THEN
  SELECT payload INTO b FROM public.convay_entity_records
   WHERE entity_key='bms.govbodies' AND tenant_id=p_tenant AND record_id=p_body AND payload->>'status'='Active';
  IF NOT FOUND OR NOT convay_private.studio_user_has_grant(p_tenant,p_actor,'gov_body_view') OR
     (SELECT count(*) FROM public.convay_entity_records m WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=p_tenant
       AND m.payload->>'user_id'=p_actor::text AND m.payload->>'status'='active'
       AND m.payload->>'gov_body_id'=COALESCE(NULLIF(b->>'body_id',''),p_body)
       AND convay_private.studio_membership_date(m.payload->>'start_date')<=current_date
       AND (NULLIF(m.payload->>'end_date','') IS NULL OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date)
     )<>1 OR (
      SELECT count(*) FROM public.convay_entity_records m WHERE m.entity_key='bms.governance_memberships' AND m.tenant_id=p_tenant
       AND m.payload->>'user_id'=p_user::text AND m.payload->>'status'='active'
       AND m.payload->>'gov_body_id'=COALESCE(NULLIF(b->>'body_id',''),p_body)
       AND convay_private.studio_membership_date(m.payload->>'start_date')<=current_date
       AND (NULLIF(m.payload->>'end_date','') IS NULL OR convay_private.studio_membership_date(m.payload->>'end_date')>=current_date)
     )<>1 THEN RETURN false; END IF;
 END IF;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_validate_recipient_ids(
 p_tenant uuid,p_body text,p_confidentiality text,p_to jsonb,p_cc jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_actor uuid:=convay_private.studio_require_maker(p_tenant); e jsonb; k text; u uuid;
 v_to jsonb:='[]';v_cc jsonb:='[]';v_seen uuid[]:=ARRAY[]::uuid[]; n text;role_label text;
BEGIN
 IF jsonb_typeof(p_to) IS DISTINCT FROM 'array' OR jsonb_typeof(p_cc) IS DISTINCT FROM 'array' OR jsonb_array_length(p_to)=0 THEN
   RAISE EXCEPTION 'At least one To recipient required' USING ERRCODE='22023';
 END IF;
 IF p_confidentiality NOT IN ('Public','Internal') OR p_confidentiality IS NULL THEN
   RAISE EXCEPTION 'Classification-specific eligibility not certified' USING ERRCODE='23503';
 END IF;
 FOR k,e IN SELECT 'to',value FROM jsonb_array_elements(p_to) UNION ALL SELECT 'cc',value FROM jsonb_array_elements(p_cc) LOOP
   IF jsonb_typeof(e) IS DISTINCT FROM 'string' OR e#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
     RAISE EXCEPTION 'Invalid recipient identity' USING ERRCODE='22023';
   END IF;
   u:=(e#>>'{}')::uuid;
   IF u=ANY(v_seen) THEN RAISE EXCEPTION 'Duplicate or overlapping recipients' USING ERRCODE='22023'; END IF;
   IF NOT convay_private.studio_recipient_eligible(p_tenant,v_actor,u,p_body,p_confidentiality,k) THEN
     RAISE EXCEPTION 'Recipient no longer eligible in this scope' USING ERRCODE='42501';
   END IF;
   SELECT p.display_name INTO n FROM public.user_profiles p WHERE p.user_id=u;
   SELECT string_agg(DISTINCT r.name,', ' ORDER BY r.name) INTO role_label FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id WHERE ur.user_id=u AND r.status='Active';
   v_seen:=array_append(v_seen,u);
   IF k='to' THEN v_to:=v_to||jsonb_build_array(jsonb_build_object('user_id',u,'name',n,'role',COALESCE(role_label,''),'kind',k));
   ELSE v_cc:=v_cc||jsonb_build_array(jsonb_build_object('user_id',u,'name',n,'role',COALESCE(role_label,''),'kind',k)); END IF;
 END LOOP;
 RETURN jsonb_build_object('recipients_to',v_to,'recipients_cc',v_cc,'provisional',p_body IS NULL);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_search_recipients(
 p_tenant uuid,p_body text,p_confidentiality text,p_kind text,p_query text,p_cursor uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant);rows jsonb;more boolean;next_cursor text;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('to','cc') OR length(COALESCE(p_query,''))>250 THEN RAISE EXCEPTION 'Invalid recipient query' USING ERRCODE='22023'; END IF;
 IF p_confidentiality IS NULL OR p_confidentiality NOT IN ('Public','Internal') THEN RAISE EXCEPTION 'Classification-specific eligibility not certified' USING ERRCODE='23503'; END IF;
 IF p_body IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.convay_entity_records b WHERE b.entity_key='bms.govbodies' AND b.tenant_id=p_tenant AND b.record_id=p_body AND b.payload->>'status'='Active') THEN
   RAISE EXCEPTION 'Governance body unavailable' USING ERRCODE='42501';
 END IF;
 WITH allowed AS (
  SELECT p.user_id,p.display_name,
   COALESCE((SELECT string_agg(DISTINCT r.name,', ' ORDER BY r.name) FROM public.convay_user_roles ur JOIN public.convay_roles r ON r.id=ur.role_id WHERE ur.user_id=p.user_id AND r.status='Active'),'') role
   FROM public.user_profiles p
   WHERE (p_cursor IS NULL OR p.user_id>p_cursor) AND p.account_status='active'
     AND (COALESCE(p_query,'')='' OR position(lower(p_query) in lower(COALESCE(p.display_name,'')))>0)
     AND convay_private.studio_recipient_eligible(p_tenant,actor,p.user_id,p_body,p_confidentiality,p_kind)
   ORDER BY p.user_id LIMIT 51
 ), first_page AS (SELECT * FROM allowed ORDER BY user_id LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id',user_id,'name',display_name,'role',role,'kind',p_kind) ORDER BY user_id) FROM first_page),'[]'),
  (SELECT count(*)>50 FROM allowed),(SELECT user_id::text FROM first_page ORDER BY user_id DESC LIMIT 1)
 INTO rows,more,next_cursor;
 RETURN jsonb_build_object('recipients',rows,'cursor',CASE WHEN more THEN next_cursor ELSE NULL END,'provisional',p_body IS NULL);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_user_has_grant(uuid,uuid,text),convay_private.studio_require_maker(uuid),convay_private.studio_recipient_eligible(uuid,uuid,uuid,text,text,text),convay_private.studio_validate_recipient_ids(uuid,text,text,jsonb,jsonb),convay_private.studio_search_recipients(uuid,text,text,text,text,uuid) FROM PUBLIC,anon,authenticated;
