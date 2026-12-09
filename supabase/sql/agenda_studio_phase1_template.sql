-- C06 server-owned confirmation. No client-supplied root, item or pin payload.
CREATE OR REPLACE FUNCTION convay_private.studio_validate_progression(p_tenant uuid,p_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE root jsonb:=p_data->'root'; meta jsonb:=root->'agenda_studio'; actor uuid:=convay_private.studio_require_maker(p_tenant); body_id text; conf text; row_data jsonb; k text; user_id text; html text; visible text;
BEGIN
 body_id:=NULLIF(root->>'governance_body_id','');conf:=root->>'confidentiality';
 FOREACH k IN ARRAY ARRAY['agenda_title','governance_body_id','committee','meeting_type','agenda_category','submitting_division','owner_user_id','presenter_user_id','purpose','priority','confidentiality'] LOOP
  IF NULLIF(convay_private.studio_js_trim(root->>k),'') IS NULL THEN RAISE EXCEPTION 'Required root field missing: %',k USING ERRCODE='22023'; END IF;
 END LOOP;
 IF root->>'owner_user_id'=root->>'presenter_user_id' THEN RAISE EXCEPTION 'Owner and presenter must be distinct' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.convay_entity_records e WHERE e.entity_key='bms.govbodies' AND e.tenant_id=p_tenant AND e.record_id=body_id AND e.payload->>'status'='Active' AND e.payload->>'body_name'=root->>'committee')
 OR NOT convay_private.studio_recipient_eligible(p_tenant,actor,actor,body_id,conf,'cc') THEN RAISE EXCEPTION 'Governance scope not certified' USING ERRCODE='42501'; END IF;
 FOREACH k IN ARRAY ARRAY['owner_user_id','presenter_user_id'] LOOP
  IF NOT convay_private.studio_recipient_eligible(p_tenant,actor,(root->>k)::uuid,body_id,conf,'cc') THEN RAISE EXCEPTION 'Owner or presenter unavailable' USING ERRCODE='42501'; END IF;
 END LOOP;
 PERFORM convay_private.studio_validate_recipient_ids(p_tenant,body_id,conf,
 (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_to') x),
 (SELECT COALESCE(jsonb_agg(x->'user_id'),'[]') FROM jsonb_array_elements(meta->'recipients_cc') x));
 IF jsonb_array_length(p_data->'items')=0 THEN RAISE EXCEPTION 'At least one active agenda item required' USING ERRCODE='22023'; END IF;
 FOR row_data IN SELECT root UNION ALL SELECT value FROM jsonb_array_elements(p_data->'items') LOOP
  IF NULLIF(convay_private.studio_js_trim(row_data->>'agenda_title'),'') IS NULL OR NULLIF(convay_private.studio_js_trim(row_data->>'purpose'),'') IS NULL
  OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality') IS NULL OR convay_private.studio_confidentiality_rank(row_data->>'confidentiality')<convay_private.studio_confidentiality_rank(conf) THEN RAISE EXCEPTION 'Item fields or confidentiality invalid' USING ERRCODE='22023'; END IF;
  IF row_data->>'voting_required'='Yes' OR row_data->>'purpose' IN ('For Decision','For Approval') THEN
   IF NULLIF(convay_private.studio_js_trim(row_data->>'proposed_decision'),'') IS NULL THEN RAISE EXCEPTION 'Proposed decision required' USING ERRCODE='22023'; END IF;
  END IF;
  IF row_data->>'id'<>root->>'id' THEN
   IF COALESCE(row_data->>'estimated_duration','') !~ '^[1-9][0-9]{0,2} min$' OR split_part(row_data->>'estimated_duration',' ',1)::int>480 THEN RAISE EXCEPTION 'Item duration required' USING ERRCODE='22023'; END IF;
   html:=convay_private.studio_sanitize_rich_text(COALESCE(row_data->>'description',''));
   visible:=regexp_replace(regexp_replace(html,'<[^>]*>','','g'),'&(nbsp|#0*160|#x0*[aA]0|#0*32|#x0*20);',' ','gi');
   IF convay_private.studio_js_trim(visible)='' THEN RAISE EXCEPTION 'Item description required' USING ERRCODE='22023'; END IF;
   user_id:=NULLIF(row_data->>'presenter_user_id','');
   IF user_id IS NOT NULL AND NOT convay_private.studio_recipient_eligible(p_tenant,actor,user_id::uuid,body_id,row_data->>'confidentiality','cc') THEN RAISE EXCEPTION 'Item presenter unavailable' USING ERRCODE='42501'; END IF;
  END IF;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION convay_private.studio_confirm_template(p_tenant uuid,p_root text,p_version int,p_expected jsonb,p_key text,p_template_revision int,p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v convay_private.studio_versions; d jsonb; root jsonb; meta jsonb; actual text; rev bigint; l record; raw_root jsonb;
BEGIN
 v:=convay_private.studio_lock_draft(p_tenant,p_root,p_version,p_expected);
 IF p_key IS NULL OR p_key NOT IN ('classic_board','modern_corporate','formal_governance','compact_agenda') OR p_template_revision IS DISTINCT FROM 1 OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid template identity or SHA-256' USING ERRCODE='22023'; END IF;
 d:=convay_private.studio_read_draft(p_tenant,p_root,p_version);
 PERFORM convay_private.studio_validate_progression(p_tenant,d);
 FOR l IN SELECT item_id,link_id FROM convay_private.studio_attachment_link WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version ORDER BY link_id LOOP
  PERFORM convay_private.studio_attachment_object(p_tenant,p_root,p_version,l.item_id,l.link_id);
 END LOOP;
 root:=d->'root';meta:=root->'agenda_studio'||jsonb_build_object('template_key',p_key,'template_revision',p_template_revision);
 IF meta->'business_version' IS DISTINCT FROM to_jsonb(p_version) THEN RAISE EXCEPTION 'Template business version mismatch' USING ERRCODE='23514'; END IF;
 actual:=convay_private.studio_content_hash(root,d->'items',meta,d->'links',d->'staged_attachments');
 IF actual<>p_hash THEN RAISE EXCEPTION 'Authoritative content SHA-256 does not match preview' USING ERRCODE='40001'; END IF;
 SELECT payload INTO raw_root FROM public.convay_entity_records WHERE entity_key='bms.agenda' AND tenant_id=p_tenant AND record_id=p_root;
 meta:=raw_root->'agenda_studio'||jsonb_build_object('template_key',p_key,'template_revision',p_template_revision,'template_confirmed',true,'template_confirmed_sha256',actual,'template_confirmed_revision',(v.revision+1)::text);
 rev:=convay_private.studio_update_root_revision(p_tenant,p_root,p_version,raw_root||jsonb_build_object('agenda_studio',meta));
 IF rev<>v.revision+1 THEN RAISE EXCEPTION 'Confirmation revision mismatch' USING ERRCODE='40001'; END IF;
 RETURN convay_private.studio_read_draft(p_tenant,p_root,p_version)||jsonb_build_object('content_sha256',actual,'template_confirmed_sha256',actual,'template_confirmed_revision',rev::text,'template_key',p_key,'template_revision',p_template_revision);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_validate_progression(uuid,jsonb),convay_private.studio_confirm_template(uuid,text,int,jsonb,text,int,text) FROM PUBLIC,anon,authenticated;
