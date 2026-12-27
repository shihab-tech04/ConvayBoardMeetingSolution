-- RAM-08: read the actual users affected by a role change before confirmation.
-- The existing platform Super Admin boundary applies. This RPC grants no access
-- to the role tables and never modifies assignments or permissions.
CREATE FUNCTION public.convay_role_impact_preview(
  p_role_id uuid, p_after uuid DEFAULT NULL, p_limit integer DEFAULT 50
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  v_role public.convay_roles%rowtype;
  v_users jsonb;
  v_next uuid;
  v_total bigint;
  v_effective bigint;
  v_permissions jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_profiles p
    WHERE p.user_id=auth.uid() AND p.account_role='super_admin' AND p.account_status='active'
  ) THEN
    RAISE EXCEPTION 'Active Super Admin required' USING ERRCODE='42501';
  END IF;
  IF p_role_id IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Role ID and page size from 1 to 100 required' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_role FROM public.convay_roles WHERE id=p_role_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Role not found' USING ERRCODE='P0002'; END IF;

  SELECT count(*),count(*) FILTER (WHERE p.account_status='active' AND v_role.status='Active')
    INTO v_total,v_effective
  FROM public.convay_user_roles ur JOIN public.user_profiles p ON p.user_id=ur.user_id
  WHERE ur.role_id=p_role_id;
  SELECT coalesce(jsonb_agg(rp.permission_id ORDER BY rp.permission_id),'[]'::jsonb)
    INTO v_permissions FROM public.convay_role_permissions rp
    WHERE rp.role_id=p_role_id;

  WITH page AS (
    SELECT p.user_id,p.display_name,p.account_status,ur.assigned_at
    FROM public.convay_user_roles ur JOIN public.user_profiles p ON p.user_id=ur.user_id
    WHERE ur.role_id=p_role_id AND (p_after IS NULL OR ur.user_id>p_after)
    ORDER BY ur.user_id LIMIT p_limit+1
  ), ranked AS (
    SELECT *,row_number() OVER (ORDER BY user_id) AS rn FROM page
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'user_id',user_id,'display_name',display_name,'account_status',account_status,
      'assigned_at',assigned_at,'role_effective',account_status='active' AND v_role.status='Active'
    ) ORDER BY user_id) FILTER (WHERE rn<=p_limit),'[]'::jsonb),
    CASE WHEN count(*)>p_limit THEN (SELECT user_id FROM ranked WHERE rn=p_limit) ELSE NULL END
  INTO v_users,v_next FROM ranked;

  RETURN jsonb_build_object(
    'role_id',v_role.id,'name',v_role.name,'status',v_role.status,
    'is_system_role',v_role.is_system_role,'updated_at',v_role.updated_at,
    'assigned_user_count',v_total,'effective_user_count',v_effective,
    'permission_ids',v_permissions,'users',v_users,'next_after',v_next,
    'can_delete',NOT v_role.is_system_role AND v_total=0
  );
END $fn$;
REVOKE ALL ON FUNCTION public.convay_role_impact_preview(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.convay_role_impact_preview(uuid,uuid,integer) TO authenticated;
