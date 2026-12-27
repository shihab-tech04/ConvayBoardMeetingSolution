-- Platform user administration is an append-only audit source.
-- The trusted Edge service may append events, but cannot alter or erase them.
CREATE OR REPLACE FUNCTION convay_private.reject_user_admin_audit_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  RAISE EXCEPTION 'User administration audit events are immutable'
    USING errcode='55000';
END $fn$;

REVOKE ALL ON FUNCTION convay_private.reject_user_admin_audit_mutation()
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE UPDATE,DELETE,TRUNCATE ON public.user_admin_audit FROM service_role;
CREATE TRIGGER convay_user_admin_audit_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.user_admin_audit
  FOR EACH STATEMENT EXECUTE FUNCTION convay_private.reject_user_admin_audit_mutation();
