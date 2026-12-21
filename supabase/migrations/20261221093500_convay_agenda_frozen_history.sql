-- Return the complete authorized frozen lineage in review.
-- Keep the single-version projector for draft readback and exact integrity checks.
DO $rename$
BEGIN
  IF to_regprocedure('convay_private.studio_project_frozen_tree_current(uuid,text,integer)') IS NULL THEN
    ALTER FUNCTION convay_private.studio_project_frozen_tree(uuid,text,integer)
      RENAME TO studio_project_frozen_tree_current;
  END IF;
END
$rename$;

CREATE OR REPLACE FUNCTION convay_private.studio_project_frozen_tree(p_tenant uuid,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  current_tree jsonb; old_tree jsonb; meta jsonb; old_meta jsonb;
  snapshots jsonb:='[]'; comments jsonb:='[]'; timeline jsonb:='[]'; h record;
BEGIN
  -- The current version is checked first by the existing single-version projector.
  current_tree:=convay_private.studio_project_frozen_tree_current(p_tenant,p_root,p_version);
  meta:=current_tree#>'{root,agenda_studio}';
  IF jsonb_typeof(meta) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid frozen review projection' USING ERRCODE='23514';
  END IF;
  FOR h IN
    SELECT s.version_no FROM convay_private.studio_snapshots s
    WHERE s.tenant_id=p_tenant AND s.root_id=p_root AND s.version_no<p_version
      AND convay_private.studio_frozen_capacity(p_tenant,p_root,s.version_no,auth.uid()) IS NOT NULL
    ORDER BY s.version_no
  LOOP
    old_tree:=convay_private.studio_project_frozen_tree_current(p_tenant,p_root,h.version_no);
    old_meta:=old_tree#>'{root,agenda_studio}';
    snapshots:=snapshots||COALESCE(old_meta->'snapshots','[]'::jsonb);
    comments:=comments||COALESCE(old_meta->'comments','[]'::jsonb);
    timeline:=timeline||COALESCE(old_meta->'timeline','[]'::jsonb);
  END LOOP;
  meta:=meta||jsonb_build_object(
    'snapshots',snapshots||COALESCE(meta->'snapshots','[]'::jsonb),
    'comments',comments||COALESCE(meta->'comments','[]'::jsonb),
    'timeline',timeline||COALESCE(meta->'timeline','[]'::jsonb)
  );
  RETURN jsonb_set(current_tree,'{root,agenda_studio}',meta,false);
END $$;

CREATE OR REPLACE FUNCTION convay_private.studio_read_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb; h record; p jsonb; meta jsonb; snaps jsonb:='[]'; comments jsonb:='[]'; timeline jsonb:='[]';
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id,'linked_at',linked_at,'linked_by',linked_by) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 meta:=root->'agenda_studio';
 FOR h IN SELECT s.version_no FROM convay_private.studio_snapshots s WHERE s.tenant_id=p_tenant AND s.root_id=p_root AND s.version_no<p_version AND convay_private.studio_frozen_capacity(p_tenant,p_root,s.version_no,auth.uid()) IS NOT NULL ORDER BY s.version_no LOOP
  p:=convay_private.studio_project_frozen_tree_current(p_tenant,p_root,h.version_no);
  snaps:=snaps||(p->'root'->'agenda_studio'->'snapshots');
  comments:=comments||(p->'root'->'agenda_studio'->'comments');
  timeline:=timeline||(p->'root'->'agenda_studio'->'timeline');
 END LOOP;
 root:=root||jsonb_build_object('agenda_studio',meta||jsonb_build_object('staged_attachments',staged,'snapshots',snaps,'comments',comments,'timeline',timeline));
 IF meta->'lifecycle_reopened'='true'::jsonb THEN root:=root||jsonb_build_object('approval_status','Reopened'); END IF;
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version);
END $$;

REVOKE ALL ON FUNCTION convay_private.studio_project_frozen_tree(uuid,text,int),
  convay_private.studio_project_frozen_tree_current(uuid,text,int),
  convay_private.studio_read_draft(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;
