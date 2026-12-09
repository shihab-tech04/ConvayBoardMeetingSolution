-- C01/C02/C03 private candidate. Public registry is the only mutable draft store.
-- Do not install in production without activated tenant ownership, generic-bypass
-- protection, real-schema replay, independent recovery and owner-reviewed API mapping.
CREATE OR REPLACE FUNCTION convay_private.studio_clear_template(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT p||jsonb_build_object('template_confirmed',false,'template_confirmed_sha256',NULL,'template_confirmed_revision',NULL)
$$;
CREATE OR REPLACE FUNCTION convay_private.studio_lock_tree(p_tenant uuid,p_root text,p_version int,p_expected jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; o jsonb; actor uuid;
BEGIN
 v:=convay_private.studio_lock_draft(p_tenant,p_root,p_version,p_expected);
 actor:=convay_private.studio_require_maker(p_tenant);
 -- Scope markers are server-assigned on Studio-created rows; legacy rows are never imported implicitly.
 PERFORM 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root ORDER BY e.record_id COLLATE "C" FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant
 AND e.payload->>'studio_root_id'=p_root AND (e.created_by IS DISTINCT FROM actor OR e.payload->>'id' IS DISTINCT FROM e.record_id
 OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text OR e.payload->>'approval_status' IS DISTINCT FROM 'Draft'
 OR NULLIF(e.payload->>'archived_at','') IS NOT NULL)) THEN RAISE EXCEPTION 'Invalid Studio row identity' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.record_id,'parent',NULLIF(e.payload->>'parent_agenda_id',''),'level',e.payload->'agenda_level','order',e.payload->'display_order','title',e.payload->>'agenda_title','revision',e.revision::text) ORDER BY e.record_id COLLATE "C"),'[]') INTO o
 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.tenant_id=p_tenant AND e.payload->>'studio_root_id'=p_root;
 IF NOT convay_private.studio_tree_valid(p_root,o) THEN RAISE EXCEPTION 'Incomplete or invalid Studio tree' USING ERRCODE='23514'; END IF;
 -- Never hide an attached row that lacks the expected marker/version or belongs to a foreign tenant.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agenda' AND e.payload->>'parent_agenda_id' IN (SELECT x->>'id' FROM jsonb_array_elements(o) x)
 AND (e.tenant_id IS DISTINCT FROM p_tenant OR e.payload->>'studio_root_id' IS DISTINCT FROM p_root OR e.payload->>'studio_version_no' IS DISTINCT FROM p_version::text)) THEN RAISE EXCEPTION 'Unscoped descendant detected' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version ORDER BY l.link_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM convay_private.studio_attachment_link l WHERE l.tenant_id=p_tenant AND l.root_id=p_root AND l.version_no=p_version AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(o) x WHERE x->>'id'=l.item_id)) THEN RAISE EXCEPTION 'Orphan attachment pin' USING ERRCODE='23514'; END IF;
 -- Existing generic link rows cannot silently disappear in the new projection.
 IF EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.agendaDocumentLinks' AND e.payload->>'agenda_id' IN(SELECT x->>'id' FROM jsonb_array_elements(o) x)) THEN RAISE EXCEPTION 'Legacy attachment reconciliation required' USING ERRCODE='23503'; END IF;
 RETURN o;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_read_draft(p_tenant uuid,p_root text,p_version int) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE tree jsonb; root jsonb; items jsonb; revs jsonb; lib jsonb; staged jsonb;
BEGIN
 tree:=convay_private.studio_lock_tree(p_tenant,p_root,p_version,NULL);
 SELECT payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant;
 SELECT COALESCE(jsonb_agg(payload||jsonb_build_object('tenant_id',tenant_id,'created_by',created_by) ORDER BY (payload->>'agenda_level')::int,payload->>'parent_agenda_id',(payload->>'display_order')::int,record_id),'[]') INTO items
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND payload->>'studio_root_id'=p_root AND record_id<>p_root;
 SELECT jsonb_object_agg(x->>'id',x->'revision') INTO revs FROM jsonb_array_elements(tree) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'document_id',document_id,'document_version_id',document_version_id,'display_order',display_order,'origin','library','tenant_id',tenant_id) ORDER BY item_id,display_order,link_id),'[]') INTO lib FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='library';
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',link_id,'agenda_id',item_id,'upload_id',upload_id,'file_name',file_name,'mime_type',mime_type,'bytes',bytes,'sha256',sha256,'display_order',display_order,'origin','staged','tenant_id',tenant_id) ORDER BY item_id,display_order,link_id),'[]') INTO staged FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND origin='staged';
 root:=jsonb_set(root,'{agenda_studio,staged_attachments}',staged,true);
 RETURN jsonb_build_object('root',root,'items',items,'revisions',revs,'links',lib,'staged_attachments',staged,'tenant_id',p_tenant,'actor_id',auth.uid(),'version_no',p_version);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_next_root_id() RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE prefix text:='AGD-'||to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY')||'-'; n bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('convay-agenda-reference:'||prefix,0));
 SELECT COALESCE(max(substring(record_id from length(prefix)+1)::bigint),0)+1 INTO n
 FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND record_id LIKE prefix||'%' AND substring(record_id from length(prefix)+1) ~ '^[0-9]{1,15}$';
 RETURN prefix||lpad(n::text,greatest(length(n::text),4),'0');
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_create_draft(p_tenant uuid,p_title text,p_to jsonb,p_cc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid:=convay_private.studio_require_maker(p_tenant); id text; root jsonb; meta jsonb; recipients jsonb; name text; rev bigint; title text;
BEGIN
 title:=convay_private.studio_validate_field_patch(jsonb_build_object('agenda_title',p_title),1,'Internal')->>'agenda_title';
 recipients:=convay_private.studio_validate_recipient_ids(p_tenant,NULL,'Internal',p_to,p_cc);
 SELECT display_name INTO name FROM public.user_profiles WHERE user_id=actor AND account_status='active';
 IF name IS NULL THEN RAISE EXCEPTION 'Current actor profile required' USING ERRCODE='42501'; END IF;
 id:=convay_private.studio_next_root_id();
 meta:=convay_private.studio_clear_template(jsonb_build_object('business_version',1,'approved_version',NULL,'template_key','classic_board','template_revision',1,'recipients_to',recipients->'recipients_to','recipients_cc',recipients->'recipients_cc','subject','','message','','round_version',1,'round_decisions','[]'::jsonb,'comments','[]'::jsonb,'timeline','[]'::jsonb,'snapshots','[]'::jsonb,'staged_attachments','[]'::jsonb));
 root:=jsonb_build_object('id',id,'agenda_id',id,'agenda_title',title,'agenda_reference',id,'parent_agenda_id',NULL,'agenda_level',1,'display_order',1,'approval_status','Draft','meeting_id','','meeting_title','','committee','','governance_body_id','','meeting_type','','agenda_category','Governance','submitted_by',name,'submitting_division','','owner_user_id',actor::text,'presenter_user_id','','purpose','For Discussion','proposed_decision','','priority','Normal','confidentiality','Internal','estimated_duration','','voting_required','No','financial_impact','','description','','background_summary','','preferred_meeting_date','','submission_date','','created_at',statement_timestamp(),'studio_root_id',id,'studio_version_no',1,'agenda_studio',meta);
 -- Existing tenant-activation guard remains in force. No bypass or unscoped fallback.
 INSERT INTO public.convay_entity_records(entity_key,record_id,payload,tenant_id,created_by) VALUES('bms.agenda',id,root,p_tenant,actor) RETURNING revision INTO rev;
 INSERT INTO convay_private.studio_versions(tenant_id,root_id,version_no,state,created_by,revision) VALUES(p_tenant,id,1,'Draft',actor,rev);
 RETURN convay_private.studio_read_draft(p_tenant,id,1);
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_update_root_revision(p_tenant uuid,p_root text,p_version int,p_root_payload jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE rev bigint; oldrev bigint;
BEGIN
 SELECT revision INTO oldrev FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND state='Draft' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft not editable' USING ERRCODE='23514'; END IF;
 UPDATE public.convay_entity_records SET payload=p_root_payload WHERE entity_key='bms.agenda' AND record_id=p_root AND tenant_id=p_tenant AND revision=oldrev RETURNING revision INTO rev;
 IF NOT FOUND OR rev IS DISTINCT FROM oldrev+1 THEN RAISE EXCEPTION 'Registry revision did not advance exactly once' USING ERRCODE='40001'; END IF;
 UPDATE convay_private.studio_versions SET revision=rev WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 RETURN rev;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_setup_update(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_title text,p_to jsonb,p_cc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE root jsonb; meta jsonb; recipients jsonb; title text;
BEGIN
 PERFORM convay_private.studio_lock_tree(p_tenant,p_root,p_version,p_expected);
 SELECT payload INTO root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 title:=convay_private.studio_validate_field_patch(jsonb_build_object('agenda_title',p_title),1,root->>'confidentiality')->>'agenda_title';
 recipients:=convay_private.studio_validate_recipient_ids(p_tenant,NULLIF(root->>'governance_body_id',''),root->>'confidentiality',p_to,p_cc);
 meta:=convay_private.studio_clear_template(root->'agenda_studio'||jsonb_build_object('recipients_to',recipients->'recipients_to','recipients_cc',recipients->'recipients_cc'));
 root:=root||jsonb_build_object('agenda_title',title,'agenda_studio',meta);
 PERFORM convay_private.studio_update_root_revision(p_tenant,p_root,p_version,root);
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_clear_template(jsonb),convay_private.studio_lock_tree(uuid,text,int,jsonb),convay_private.studio_read_draft(uuid,text,int),convay_private.studio_next_root_id(),convay_private.studio_create_draft(uuid,text,jsonb,jsonb),convay_private.studio_update_root_revision(uuid,text,int,jsonb),convay_private.studio_setup_update(uuid,text,int,jsonb,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
