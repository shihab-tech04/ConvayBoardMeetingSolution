-- Disposable test doubles for existing registry, document and Studio authorization.
CREATE TABLE convay_private.studio_versions(tenant_id uuid,root_id text,version_no int,state text,PRIMARY KEY(tenant_id,root_id,version_no));
CREATE TABLE convay_private.studio_snapshots(tenant_id uuid,root_id text,version_no int,content jsonb,content_sha256 text,PRIMARY KEY(tenant_id,root_id,version_no));
CREATE FUNCTION convay_private.registry_authorized(k text,a text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT a='read' AND convay_private.has_permission(CASE k
    WHEN 'bms.meetings' THEN 'mtg_view' WHEN 'bms.agenda' THEN 'agd_view'
    WHEN 'bms.minutes' THEN 'arc_view' WHEN 'bms.decisions' THEN 'dec_view'
    WHEN 'bms.resolutions' THEN 'res_view' WHEN 'bms.actionitems' THEN 'act_view'
    WHEN 'bms.documents' THEN 'doc_view' ELSE 'mtg_view' END)
$$;
CREATE FUNCTION convay_private.document_scope_authorized(d text,a text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT a='view' AND d<>'secret-doc' AND convay_private.has_permission('doc_view')
$$;
CREATE FUNCTION convay_private.studio_frozen_capacity(t uuid,r text,v int,u uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN u='10000000-0000-0000-0000-000000000001' AND r='studio-1' THEN 'maker' END
$$;
