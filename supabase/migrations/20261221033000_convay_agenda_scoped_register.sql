-- Project frozen Studio versions through the existing participant and
-- classification checks. The general entity registry deliberately excludes
-- Studio rows and cannot supply the approval register.
CREATE OR REPLACE FUNCTION public.convay_agenda_studio_register(
 p_tenant uuid DEFAULT NULL, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 actor uuid:=auth.uid(); tenants uuid[]; tenant uuid; result jsonb;
BEGIN
 IF actor IS NULL OR NOT EXISTS (
  SELECT 1 FROM public.user_profiles p WHERE p.user_id=actor AND p.account_status='active'
 ) THEN RAISE EXCEPTION 'Active authenticated account required' USING ERRCODE='42501'; END IF;
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 999999999
 THEN RAISE EXCEPTION 'Invalid agenda register page' USING ERRCODE='22023'; END IF;
 SELECT array_agg(DISTINCT m.tenant_id) INTO tenants
 FROM convay_private.tenant_memberships m
 WHERE m.user_id=actor AND (p_tenant IS NULL OR m.tenant_id=p_tenant)
  AND convay_private.studio_user_has_grant(m.tenant_id,actor,'agd_view')
  AND convay_private.studio_tenant_enabled(m.tenant_id);
 IF COALESCE(cardinality(tenants),0)<>1
 THEN RAISE EXCEPTION 'Exact authorized company required' USING ERRCODE='42501'; END IF;
 tenant:=tenants[1];

 WITH visible AS (
  SELECT v.root_id,v.version_no,v.state,v.archived_at,v.created_by,s.content,
   (SELECT max(n.version_no) FROM convay_private.studio_versions n
    WHERE n.tenant_id=tenant AND n.root_id=v.root_id) AS latest_version,
   r.kind AS recipient_kind,
   COALESCE((SELECT max(e.occurred_at) FROM convay_private.studio_events e
    WHERE e.tenant_id=tenant AND e.root_id=v.root_id AND e.version_no=v.version_no),s.frozen_at) AS updated_at,
   COALESCE(NULLIF(p.display_name,''),s.content->'root'->>'submitted_by','') AS owner_name
  FROM convay_private.studio_versions v
  JOIN convay_private.studio_snapshots s USING(tenant_id,root_id,version_no)
  LEFT JOIN convay_private.studio_recipients r
   ON (r.tenant_id,r.root_id,r.version_no,r.user_id)=(v.tenant_id,v.root_id,v.version_no,actor)
  LEFT JOIN public.user_profiles p ON p.user_id=v.created_by
  WHERE v.tenant_id=tenant AND v.state<>'Draft'
   AND (v.created_by=actor OR r.user_id IS NOT NULL)
   AND NOT EXISTS (
    SELECT 1 FROM convay_private.studio_versions d WHERE d.tenant_id=tenant
     AND d.root_id=v.root_id AND d.state='Draft' AND d.archived_at IS NULL AND d.created_by=actor
   )
   AND convay_private.studio_frozen_capacity(tenant,v.root_id,v.version_no,actor) IS NOT NULL
 ), latest_visible AS (
  SELECT DISTINCT ON (root_id) * FROM visible ORDER BY root_id,version_no DESC
 ), page AS (
  SELECT * FROM latest_visible ORDER BY updated_at DESC,root_id COLLATE "C"
  LIMIT p_limit OFFSET p_offset
 ), projected AS (
  SELECT p.root_id,p.version_no,
   CASE WHEN p.archived_at IS NOT NULL THEN 'Archived' ELSE p.state END AS status,
   COALESCE(p.content->'root'->>'agenda_title','') AS title,
   COALESCE(p.content->'root'->>'agenda_reference','') AS reference,
   COALESCE(p.content->'root'->>'confidentiality','') AS confidentiality,
   COALESCE(p.content->'root'->>'purpose','') AS purpose,
   p.owner_name,p.updated_at,p.version_no<p.latest_version AS historical,
   (p.created_by=actor AND convay_private.studio_user_has_grant(tenant,actor,'agd_submit')) AS is_maker,
   COALESCE(p.recipient_kind='cc',false) AS is_cc,
   (p.version_no=p.latest_version AND p.archived_at IS NULL
    AND p.state IN ('Pending Approval','Partially Approved') AND COALESCE(p.recipient_kind='to',false)
    AND convay_private.studio_user_has_grant(tenant,actor,'agd_approve')
    AND NOT EXISTS (SELECT 1 FROM convay_private.studio_decisions d WHERE
     (d.tenant_id,d.root_id,d.version_no,d.user_id)=(tenant,p.root_id,p.version_no,actor))) AS pending_mine,
   jsonb_array_length(p.content->'items') AS child_count,
   (SELECT count(*) FROM convay_private.studio_recipients q WHERE
    (q.tenant_id,q.root_id,q.version_no)=(tenant,p.root_id,p.version_no) AND q.kind='to') AS required_count,
   (SELECT count(*) FROM convay_private.studio_decisions d WHERE
    (d.tenant_id,d.root_id,d.version_no)=(tenant,p.root_id,p.version_no) AND d.decision='approved') AS approved_count,
   COALESCE((SELECT jsonb_agg(DISTINCT i->>'purpose') FROM jsonb_array_elements(p.content->'items') i
    WHERE NULLIF(i->>'purpose','') IS NOT NULL),'[]'::jsonb) AS item_purposes
  FROM page p
 )
 SELECT jsonb_build_object('tenant_id',tenant,'actor_id',actor,'limit',p_limit,'offset',p_offset,
  'total',(SELECT count(*) FROM latest_visible),
  'rows',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.updated_at DESC,p.root_id COLLATE "C")
   FROM projected p),'[]'::jsonb)) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_studio_register(uuid,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_studio_register(uuid,integer,integer) TO authenticated;
NOTIFY pgrst, 'reload schema';
