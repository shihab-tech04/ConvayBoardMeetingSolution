-- Persist the authenticated maker as owner for hierarchy-created and duplicated agenda rows.
-- Keep the versioned production function aligned with the reviewed Phase 1 SQL source.

CREATE OR REPLACE FUNCTION convay_private.studio_apply_hierarchy(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; plan jsonb; root jsonb; q jsonb; row_data jsonb; id text; source text; rev bigint; oldrev bigint; actor uuid:=convay_private.studio_require_maker(p_tenant); v_name text; created jsonb; deleted jsonb; pin record;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 plan:=convay_private.studio_plan_hierarchy(p_root,tree,p_args);
 SELECT payload INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 SELECT display_name INTO v_name FROM public.user_profiles WHERE user_id=actor;
 created:=plan->'created_ids';deleted:=plan->'deleted_ids';
 -- Revalidate every copied pin against the currently authorized exact provider object.
 IF p_args->>'action'='duplicate' THEN
  FOR pin IN SELECT l.item_id,l.link_id FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version AND (plan->'copy_map') ? l.item_id ORDER BY l.link_id LOOP
   PERFORM convay_private.studio_attachment_object(p_tenant,p_root,p_version,pin.item_id,pin.link_id);
  END LOOP;
 END IF;
 FOR q IN SELECT value FROM jsonb_array_elements(plan->'tree') WHERE created ? (value->>'id') ORDER BY (value->>'level')::int,value->>'id' LOOP
  id:=q->>'id';
  SELECT key INTO source FROM jsonb_each_text(plan->'copy_map') WHERE value=id;
  IF FOUND THEN
   SELECT payload INTO row_data FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=source;
   SELECT COALESCE(jsonb_object_agg(key,value),'{}') INTO row_data FROM jsonb_each(row_data) WHERE key IN ('agenda_category','priority','confidentiality','purpose','proposed_decision','financial_impact','estimated_duration','voting_required','description','background_summary','preferred_meeting_date','presenter_user_id');
  ELSE
   row_data:=jsonb_build_object('agenda_category',root->>'agenda_category','priority','Normal','confidentiality',root->>'confidentiality','purpose','For Discussion','proposed_decision','','financial_impact','','estimated_duration','','voting_required','No','description','','background_summary','','preferred_meeting_date','','presenter_user_id','');
  END IF;
  row_data:=row_data||jsonb_build_object('id',id,'agenda_id',id,'agenda_reference',root->>'agenda_reference','agenda_title',q->>'title','parent_agenda_id',q->>'parent','agenda_level',q->'level','display_order',q->'order','approval_status','Draft','meeting_id','','meeting_title','','committee','','meeting_type','','submitted_by',v_name,'submitting_division','','submission_date','','created_at',statement_timestamp(),'studio_root_id',p_root,'studio_version_no',p_version,'owner_user_id',actor::text);
  PERFORM convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'INSERT',row_data,NULL);
  IF source IS NOT NULL THEN
   INSERT INTO convay_private.studio_attachment_link(tenant_id,root_id,version_no,item_id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes)
   SELECT p_tenant,p_root,p_version,id,origin,upload_id,document_id,document_version_id,library_storage_path,library_storage_version,display_order,sha256,file_name,mime_type,bytes FROM convay_private.studio_attachment_link
   WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=source;
  END IF;
 END LOOP;
 FOR q IN SELECT value FROM jsonb_array_elements(plan->'tree') WHERE (plan->'changed_ids') ? (value->>'id') AND value->>'id'<>p_root ORDER BY (value->>'level')::int,value->>'id' LOOP
  id:=q->>'id'; oldrev:=(q->>'revision')::bigint;
  SELECT payload||jsonb_build_object('agenda_title',q->>'title','parent_agenda_id',q->>'parent','agenda_level',q->'level','display_order',q->'order') INTO row_data
  FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=id;
  rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'UPDATE',row_data,oldrev);
  IF rev IS DISTINCT FROM oldrev+1 THEN RAISE EXCEPTION 'Hierarchy revision conflict' USING ERRCODE='40001'; END IF;
 END LOOP;
 FOR q IN SELECT value FROM jsonb_array_elements(tree) WHERE deleted ? (value->>'id') ORDER BY (value->>'level')::int DESC,value->>'id' LOOP
  id:=q->>'id';
  DELETE FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND item_id=id;
  rev:=convay_private.studio_write_agenda_row(p_tenant,p_root,p_version,id,'DELETE',NULL,(q->>'revision')::bigint);
  IF rev IS DISTINCT FROM (q->>'revision')::bigint THEN RAISE EXCEPTION 'Hierarchy deletion conflict' USING ERRCODE='40001'; END IF;
 END LOOP;
 SELECT value INTO q FROM jsonb_array_elements(plan->'tree') WHERE value->>'id'=p_root;
 root:=root||jsonb_build_object('agenda_title',q->>'title','agenda_studio',convay_private.studio_clear_template(root->'agenda_studio'));
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version)||jsonb_build_object('created_ids',created,'deleted_ids',deleted,'changed_ids',plan->'changed_ids','copy_map',plan->'copy_map');
END $$;

REVOKE ALL ON FUNCTION convay_private.studio_apply_hierarchy(uuid,text,int,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
