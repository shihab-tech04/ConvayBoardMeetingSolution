-- Isolated fixture only. Match the existing registry's read permission.
CREATE FUNCTION convay_private.registry_authorized(k text,a text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT k='bms.conflicts' AND a='read' AND convay_private.has_permission('mtg_view')
$$;
