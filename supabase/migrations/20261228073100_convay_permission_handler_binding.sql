ALTER TABLE public.convay_permissions
  ADD COLUMN IF NOT EXISTS parent_permission_id text
    REFERENCES public.convay_permissions(id) ON DELETE RESTRICT;

UPDATE public.convay_permissions custom
   SET parent_permission_id = base.id
  FROM public.convay_permissions base
 WHERE custom.is_custom
   AND custom.parent_permission_id IS NULL
   AND NOT base.is_custom
   AND base.endpoint = custom.endpoint
   AND base.method = custom.method
   AND base.access_label = custom.access_label;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.convay_permissions
     WHERE is_custom AND parent_permission_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Existing custom permissions need a matching secured Base operation before handler binding can be enabled';
  END IF;
END;
$$;

ALTER TABLE public.convay_permissions
  ADD CONSTRAINT convay_permissions_handler_parent_shape
  CHECK (is_custom = (parent_permission_id IS NOT NULL));

DROP INDEX public.convay_permission_api_method;
CREATE UNIQUE INDEX convay_permission_base_api_method
  ON public.convay_permissions(endpoint, method)
  WHERE NOT is_custom;
CREATE UNIQUE INDEX convay_permission_custom_handler_parent
  ON public.convay_permissions(parent_permission_id)
  WHERE is_custom;

CREATE OR REPLACE FUNCTION convay_private.validate_permission_handler_binding()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  parent public.convay_permissions%ROWTYPE;
BEGIN
  IF NOT NEW.is_custom THEN
    IF NEW.parent_permission_id IS NOT NULL THEN
      RAISE EXCEPTION 'Base permission cannot bind to another operation'
        USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Base permission lifecycle cannot be disabled through metadata editing'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.parent_permission_id IS NULL THEN
    RAISE EXCEPTION 'Custom permission must bind to a known secured Base operation'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO parent
    FROM public.convay_permissions
   WHERE id = NEW.parent_permission_id AND NOT is_custom;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Custom permission handler must reference an existing Base operation'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.endpoint IS DISTINCT FROM parent.endpoint
     OR NEW.method IS DISTINCT FROM parent.method
     OR NEW.access_label IS DISTINCT FROM parent.access_label THEN
    RAISE EXCEPTION 'Custom permission mapping must exactly match its secured Base operation'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'Active' AND parent.status <> 'Active' THEN
    RAISE EXCEPTION 'Custom permission cannot activate an inactive Base operation'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION convay_private.validate_permission_handler_binding()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER convay_permission_handler_binding_guard
  BEFORE INSERT OR UPDATE ON public.convay_permissions
  FOR EACH ROW
  EXECUTE FUNCTION convay_private.validate_permission_handler_binding();

CREATE OR REPLACE FUNCTION convay_private.has_permission(permission_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT COALESCE((
  SELECT CASE
    WHEN profile.account_role = 'super_admin' THEN true
    ELSE EXISTS (
      SELECT 1
        FROM public.convay_user_roles user_role
        JOIN public.convay_roles role
          ON role.id = user_role.role_id
        JOIN public.convay_role_permissions role_permission
          ON role_permission.role_id = role.id
        JOIN public.convay_permissions permission
          ON permission.id = role_permission.permission_id
       WHERE user_role.user_id = profile.user_id
         AND role.status = 'Active'
         AND permission.status = 'Active'
         AND (
           permission.id = permission_code
           OR (
             permission.parent_permission_id = permission_code
             AND EXISTS (
               SELECT 1
                 FROM public.convay_permissions base
                WHERE base.id = permission_code
                  AND NOT base.is_custom
                  AND base.status = 'Active'
             )
           )
         )
    )
  END
  FROM public.user_profiles profile
  WHERE profile.user_id = (SELECT auth.uid())
    AND profile.account_status = 'active'
), false);
$$;
