-- Built-in permission identities describe existing server-side guards. Editing
-- their mapping in the catalogue must not silently redefine those guards.
CREATE FUNCTION convay_private.protect_permission_catalog_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT OLD.is_custom THEN
      RAISE EXCEPTION 'Base permissions cannot be deleted'
        USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.is_custom IS DISTINCT FROM OLD.is_custom THEN
    RAISE EXCEPTION 'Permission identity and origin cannot be changed'
      USING ERRCODE = '23514';
  END IF;

  IF NOT OLD.is_custom AND (
       NEW.endpoint IS DISTINCT FROM OLD.endpoint
       OR NEW.method IS DISTINCT FROM OLD.method
       OR NEW.access_label IS DISTINCT FROM OLD.access_label
  ) THEN
    RAISE EXCEPTION 'Base permission guard mapping cannot be changed'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION convay_private.protect_permission_catalog_identity()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER convay_permission_catalog_identity_guard
  BEFORE UPDATE OR DELETE ON public.convay_permissions
  FOR EACH ROW
  EXECUTE FUNCTION convay_private.protect_permission_catalog_identity();
