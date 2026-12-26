-- A tenant meeting batch uses the existing registry permissions, row policies,
-- lifecycle guards and submission receipts. No general tenant insert is enabled.
CREATE TABLE convay_private.scoped_meeting_insert_authority (
 transaction_id xid8 NOT NULL, backend_pid integer NOT NULL, actor_id uuid NOT NULL,
 tenant_id uuid NOT NULL, entity_key text NOT NULL, record_id text NOT NULL,
 payload_hash text NOT NULL,
 PRIMARY KEY(transaction_id,backend_pid,entity_key,record_id)
);
ALTER TABLE convay_private.scoped_meeting_insert_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON convay_private.scoped_meeting_insert_authority FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION convay_private.scoped_meeting_insert_allowed(r public.convay_entity_records)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM convay_private.scoped_meeting_insert_authority a
  WHERE a.transaction_id=pg_current_xact_id() AND a.backend_pid=pg_backend_pid()
   AND a.actor_id=auth.uid() AND a.actor_id=r.created_by AND a.tenant_id=r.tenant_id
   AND a.entity_key=r.entity_key AND a.record_id=r.record_id
   AND a.payload_hash=encode(sha256(convert_to(r.payload::text,'UTF8')),'hex'))
$$;
REVOKE ALL ON FUNCTION convay_private.scoped_meeting_insert_allowed(public.convay_entity_records)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.scoped_meeting_insert_allowed(public.convay_entity_records) TO authenticated;

CREATE FUNCTION convay_private.prepare_scoped_meeting_batch(p_tenant uuid,p_ops jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); op jsonb; first_op jsonb; root_id text; meeting_id text;
 entity text; action text; rec_id text; old_row public.convay_entity_records%ROWTYPE;
 seen text[]:='{}'; deleted text[]:='{}'; recreated text[]:='{}'; item_key text; uid_text text; n integer:=0; ctx jsonb;
BEGIN
 IF p_tenant IS NULL OR a IS NULL OR jsonb_typeof(p_ops) IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_ops) NOT BETWEEN 1 AND 500 THEN
  RAISE EXCEPTION 'Invalid scoped meeting submission' USING errcode='22023'; END IF;
 ctx:=nullif(current_setting('convay.submission_context',true),'')::jsonb;
 IF ctx IS NULL OR ctx->>'actor_id' IS DISTINCT FROM a::text
  OR ctx->>'tenant_id' IS DISTINCT FROM p_tenant::text OR ctx->'ops' IS DISTINCT FROM p_ops
  OR ctx->>'batch_hash' IS DISTINCT FROM encode(sha256(convert_to(p_ops::text,'UTF8')),'hex')
 THEN RAISE EXCEPTION 'Scoped submission context mismatch' USING errcode='42501'; END IF;
 first_op:=p_ops->0;
 root_id:=coalesce(first_op->>'record_id',first_op->>'id',first_op->'payload'->>'id');
 IF first_op->>'entity_key' IS DISTINCT FROM 'bms.meetings'
  OR first_op->>'action' NOT IN ('create','update') OR root_id IS NULL
  OR first_op->'payload'->>'request_id' IS DISTINCT FROM ctx->>'request_id'
 THEN RAISE EXCEPTION 'Invalid scoped meeting root' USING errcode='22023'; END IF;
 PERFORM convay_private.premeeting_actor(p_tenant,
   CASE first_op->>'action' WHEN 'create' THEN 'mtg_create' ELSE 'mtg_update' END);
 IF first_op->>'action'='update' THEN
  SELECT * INTO old_row FROM public.convay_entity_records
   WHERE entity_key='bms.meetings' AND record_id=root_id AND tenant_id=p_tenant FOR UPDATE NOWAIT;
  IF NOT FOUND OR old_row.payload->>'approval_status' NOT IN ('Draft','Revision Requested') THEN
   RAISE EXCEPTION 'Meeting draft unavailable' USING errcode='42501'; END IF;
  IF coalesce(first_op->'payload'->>'approval_status','') NOT IN ('Draft','Pending Approval','Scheduled') THEN
   RAISE EXCEPTION 'Invalid submitted meeting status' USING errcode='23514'; END IF;
  meeting_id:=old_row.payload->>'meeting_id';
  IF first_op->'payload' ? 'meeting_id' AND first_op->'payload'->>'meeting_id' IS DISTINCT FROM meeting_id THEN
   RAISE EXCEPTION 'Meeting identity cannot change' USING errcode='23514'; END IF;
 ELSE
  meeting_id:=first_op->'payload'->>'meeting_id';
  IF coalesce(first_op->'payload'->>'approval_status','') NOT IN ('Draft','Pending Approval','Scheduled') THEN
   RAISE EXCEPTION 'Invalid initial meeting status' USING errcode='23514'; END IF;
 END IF;
 IF meeting_id IS NULL OR length(meeting_id) NOT BETWEEN 1 AND 180 THEN
  RAISE EXCEPTION 'Canonical meeting identity required' USING errcode='23514'; END IF;
 FOR op IN SELECT value FROM jsonb_array_elements(p_ops) LOOP
  entity:=op->>'entity_key'; action:=op->>'action';
  rec_id:=coalesce(op->>'record_id',op->>'id',op->'payload'->>'id');
  IF entity IS NULL OR rec_id IS NULL OR length(rec_id) NOT BETWEEN 1 AND 180
   OR action IS NULL OR action NOT IN ('create','update','delete')
   OR (n>0 AND entity NOT IN ('bms.meetingParticipantLinks','bms.participants','bms.rsvp',
      'bms.meetingAgendaLinks','bms.meetingDocumentLinks'))
   OR (n=0 AND action='delete')
  THEN RAISE EXCEPTION 'Invalid or repeated scoped operation' USING errcode='22023'; END IF;
  item_key:=entity||':'||rec_id;
  IF item_key=ANY(seen) THEN
   -- Draft edits replace child links by deleting and recreating the same ID.
   IF action<>'create' OR NOT item_key=ANY(deleted) OR item_key=ANY(recreated) THEN
    RAISE EXCEPTION 'Repeated scoped operation' USING errcode='22023'; END IF;
   recreated:=array_append(recreated,item_key);
  ELSE
   seen:=array_append(seen,item_key);
   IF action='delete' THEN deleted:=array_append(deleted,item_key); END IF;
  END IF;
  n:=n+1;
  IF NOT coalesce(convay_private.registry_authorized(entity,action),false) THEN
   RAISE EXCEPTION 'Meeting operation permission required' USING errcode='42501'; END IF;
  IF action<>'delete' AND (jsonb_typeof(op->'payload') IS DISTINCT FROM 'object'
   OR (op->'payload' ? 'id' AND op->'payload'->>'id' IS DISTINCT FROM rec_id)
   OR (n>1 AND op->'payload' ? 'meeting_id' AND op->'payload'->>'meeting_id' IS DISTINCT FROM meeting_id))
  THEN RAISE EXCEPTION 'Invalid scoped operation payload' USING errcode='22023'; END IF;
  IF action<>'delete' AND entity IN ('bms.meetingParticipantLinks','bms.participants')
   AND (action='create' OR op->'payload' ? 'user_id') THEN
   uid_text:=op->'payload'->>'user_id';
   IF coalesce(uid_text,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Canonical participant identity required' USING errcode='23514'; END IF;
   PERFORM convay_private.premeeting_member(p_tenant,uid_text::uuid);
  END IF;
  IF action<>'delete' AND entity='bms.meetingAgendaLinks' AND (action='create' OR op->'payload' ? 'agenda_id') THEN
   PERFORM 1 FROM public.convay_entity_records r WHERE r.entity_key='bms.agenda' AND r.tenant_id=p_tenant
    AND (r.record_id=op->'payload'->>'agenda_id' OR r.payload->>'agenda_id'=op->'payload'->>'agenda_id')
    FOR SHARE NOWAIT;
   IF NOT FOUND THEN RAISE EXCEPTION 'Company agenda unavailable' USING errcode='42501'; END IF;
  END IF;
  IF action='create' THEN
   IF op->'payload'->>'id' IS DISTINCT FROM rec_id
    OR (n>1 AND op->'payload'->>'meeting_id' IS DISTINCT FROM meeting_id) THEN
    RAISE EXCEPTION 'Child must belong to the submitted meeting' USING errcode='42501'; END IF;
   INSERT INTO convay_private.scoped_meeting_insert_authority
    VALUES(pg_current_xact_id(),pg_backend_pid(),a,p_tenant,entity,rec_id,
     encode(sha256(convert_to((op->'payload')::text,'UTF8')),'hex'));
  ELSE
   SELECT * INTO old_row FROM public.convay_entity_records
    WHERE entity_key=entity AND record_id=rec_id AND tenant_id=p_tenant FOR UPDATE NOWAIT;
   IF NOT FOUND OR (n>1 AND old_row.payload->>'meeting_id' IS DISTINCT FROM meeting_id) THEN
    RAISE EXCEPTION 'Meeting child unavailable' USING errcode='42501'; END IF;
  END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION convay_private.prepare_scoped_meeting_batch(uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.prepare_scoped_meeting_batch(uuid,jsonb) TO authenticated;

CREATE FUNCTION convay_private.finish_scoped_meeting_batch()
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
 DELETE FROM convay_private.scoped_meeting_insert_authority
 WHERE transaction_id=pg_current_xact_id() AND backend_pid=pg_backend_pid() AND actor_id=auth.uid()
$$;
REVOKE ALL ON FUNCTION convay_private.finish_scoped_meeting_batch() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.finish_scoped_meeting_batch() TO authenticated;

CREATE FUNCTION convay_private.apply_scoped_meeting_batch(p_tenant uuid,p_ops jsonb)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE op jsonb; entity text; action text; rec_id text; data jsonb; affected integer; total integer:=0;
BEGIN
 PERFORM convay_private.prepare_scoped_meeting_batch(p_tenant,p_ops);
 FOR op IN SELECT value FROM jsonb_array_elements(p_ops) LOOP
  entity:=op->>'entity_key'; action:=op->>'action';
  rec_id:=coalesce(op->>'record_id',op->>'id',op->'payload'->>'id'); data:=op->'payload';
  IF action='create' THEN
   INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload)
    VALUES(entity,rec_id,p_tenant,data);
  ELSIF action='update' THEN
   UPDATE public.convay_entity_records SET payload=payload||(data-'id')
    WHERE entity_key=entity AND record_id=rec_id AND tenant_id=p_tenant;
   GET DIAGNOSTICS affected=ROW_COUNT;
   IF affected<>1 THEN RAISE EXCEPTION 'Scoped record unavailable' USING errcode='42501'; END IF;
  ELSE
   DELETE FROM public.convay_entity_records
    WHERE entity_key=entity AND record_id=rec_id AND tenant_id=p_tenant;
   GET DIAGNOSTICS affected=ROW_COUNT;
   IF affected<>1 THEN RAISE EXCEPTION 'Scoped record unavailable' USING errcode='42501'; END IF;
  END IF;
  total:=total+1;
 END LOOP;
 PERFORM convay_private.finish_scoped_meeting_batch();
 RETURN total;
END $$;
REVOKE ALL ON FUNCTION convay_private.apply_scoped_meeting_batch(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION convay_private.apply_scoped_meeting_batch(uuid,jsonb) TO authenticated;
-- Only column access is added. RLS and the ownership trigger still apply.
GRANT INSERT(tenant_id) ON public.convay_entity_records TO authenticated;
CREATE OR REPLACE FUNCTION convay_private.deny_unactivated_tenant_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.tenant_id IS NOT NULL THEN
  -- Permit only the exact row authorized by the scoped meeting transaction.
  IF convay_private.scoped_meeting_insert_allowed(NEW) THEN RETURN NEW; END IF;
  IF NEW.entity_key='bms.agenda' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND NEW.payload->>'id'=NEW.record_id AND NEW.payload->>'approval_status'='Draft'
   AND NEW.payload->>'studio_version_no' ~ '^[1-9][0-9]{0,8}$' AND NULLIF(NEW.payload->>'studio_root_id','') IS NOT NULL THEN
   IF convay_private.studio_tenant_enabled(NEW.tenant_id)
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_view')
    AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit')
    AND EXISTS(SELECT 1 FROM convay_private.studio_registry_write_authority m
     WHERE m.transaction_id=txid_current() AND m.backend_pid=pg_backend_pid()
     AND m.actor_id=auth.uid() AND m.tenant_id=NEW.tenant_id AND m.record_id=NEW.record_id
     AND m.root_id=NEW.payload->>'studio_root_id' AND m.version_no::text=NEW.payload->>'studio_version_no'
     AND m.action='INSERT' AND m.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')) THEN
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key='bms.meetingAgendaLinks' AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid() THEN
   DELETE FROM convay_private.studio_meeting_link_intent z WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN
    PERFORM convay_private.studio_validate_meeting_pin(NEW);
    RETURN NEW;
   END IF;
  END IF;
  IF NEW.entity_key IN ('bms.documents','bms.docversions','bms.doc.access') AND NEW.created_by=auth.uid()
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_view')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_upload')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_approve')
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'doc_share')
   AND convay_private.studio_tenant_enabled(NEW.tenant_id) THEN
   DELETE FROM convay_private.studio_publication_intent i WHERE i.transaction_id=txid_current() AND i.backend_pid=pg_backend_pid()
    AND i.actor_id=auth.uid() AND i.tenant_id=NEW.tenant_id AND i.entity_key=NEW.entity_key AND i.record_id=NEW.record_id
    AND i.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  IF NEW.entity_key IN ('bms.agenda','bms.meetingInteractions') AND auth.uid() IS NOT NULL AND NEW.created_by=auth.uid()
   AND convay_private.studio_tenant_enabled(NEW.tenant_id)
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'agd_submit') THEN
   DELETE FROM convay_private.studio_temporary_write_intent z WHERE z.transaction_id=txid_current()
    AND z.backend_pid=pg_backend_pid() AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id
    AND z.entity_key=NEW.entity_key AND z.record_id=NEW.record_id AND z.action='INSERT'
    AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW;END IF;
  END IF;
  IF NEW.entity_key IN ('bms.govbodies','bms.governance_memberships')
   AND NEW.created_by=auth.uid()
   AND convay_private.studio_tenant_enabled(NEW.tenant_id)
   AND convay_private.studio_user_has_grant(NEW.tenant_id,auth.uid(),'gov_body_manage') THEN
   DELETE FROM convay_private.studio_governance_write_intent z
   WHERE z.transaction_id=txid_current() AND z.backend_pid=pg_backend_pid()
    AND z.actor_id=auth.uid() AND z.tenant_id=NEW.tenant_id AND z.entity_key=NEW.entity_key
    AND z.record_id=NEW.record_id AND z.payload_sha256=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex');
   IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Tenant ownership is not yet activated' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
  RAISE EXCEPTION 'Tenant ownership cannot be changed before activation' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
create function public.convay_apply_scoped_meeting_submission(p_request_id uuid,p_tenant_id uuid,p_ops jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_actor uuid:=auth.uid();
 v_hash text;
 v_first jsonb;
 v_record_id text;
 v_op jsonb;
 v_receipt convay_private.meeting_submission_receipts%rowtype;
 v_result jsonb;
 v_count integer;
begin
 if p_tenant_id is null or v_actor is null or not coalesce(convay_private.registry_authorized('bms.meetings','read'),false)
 or not coalesce(case when p_tenant_id is null then convay_private.legacy_unscoped_authorized()
 else convay_private.tenant_member_active(p_tenant_id) end,false) then
   raise exception 'Submission scope denied' using errcode='42501';
 end if;
 if p_request_id is null or pg_catalog.jsonb_typeof(p_ops) is distinct from 'array' then
   raise exception 'Invalid submission' using errcode='22023';
 end if;
 if pg_catalog.jsonb_array_length(p_ops) not between 1 and 500 then
   raise exception 'Invalid submission size' using errcode='22023';
 end if;
 v_first:=p_ops->0;
 v_record_id:=coalesce(v_first->>'record_id',v_first->>'id',v_first->'payload'->>'id');
 if v_first->>'entity_key' is distinct from 'bms.meetings'
 or coalesce(v_first->>'action','') not in ('create','update')
 or v_first->'payload'->>'request_id' is distinct from p_request_id::text
 or v_record_id is null then raise exception 'Invalid meeting operation' using errcode='22023'; end if;
 for v_op in select value from pg_catalog.jsonb_array_elements(p_ops) with ordinality a(value,n) where n>1 loop
   if coalesce(v_op->>'entity_key','') not in ('bms.meetingParticipantLinks','bms.participants','bms.rsvp','bms.meetingAgendaLinks','bms.meetingDocumentLinks')
   or coalesce(v_op->>'action','') not in ('create','update','delete') then
     raise exception 'Invalid meeting child operation' using errcode='22023';
   end if;
 end loop;
 v_hash:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_ops::text,'UTF8')),'hex');
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_actor::text||':'||p_request_id::text,0));
 select * into v_receipt from convay_private.meeting_submission_receipts
 where actor_id=v_actor and request_id=p_request_id;
 if found then
   if v_receipt.batch_hash is distinct from v_hash or v_receipt.tenant_id is distinct from p_tenant_id then
     raise exception 'Request already committed with different or legacy intent' using errcode='22023';
   end if;
   v_result:=public.convay_read_meeting_submission_batch(p_request_id);
   if v_result->>'state'<>'committed' then raise exception 'Committed submission no longer available' using errcode='55000'; end if;
   return v_result||'{"replayed":true}'::jsonb;
 end if;
 if nullif(pg_catalog.current_setting('convay.submission_context',true),'') is not null then
   raise exception 'Nested meeting submission is not permitted' using errcode='22023';
 end if;
 perform pg_catalog.set_config('convay.submission_context',pg_catalog.jsonb_build_object(
 'actor_id',v_actor,'request_id',p_request_id,'tenant_id',p_tenant_id,'record_id',v_record_id,
 'batch_hash',v_hash,'batch_size',pg_catalog.jsonb_array_length(p_ops),'ops',p_ops)::text,true);
 v_count:=convay_private.apply_scoped_meeting_batch(p_tenant_id,p_ops);
 perform pg_catalog.set_config('convay.submission_context','',true);
 v_result:=public.convay_read_meeting_submission_batch(p_request_id);
 if v_count<>pg_catalog.jsonb_array_length(p_ops) or v_result->>'state'<>'committed'
 or (v_result->>'batch_size')::integer is distinct from v_count then
   raise exception 'Incomplete submission readback' using errcode='55000';
 end if;
 return v_result||'{"replayed":false}'::jsonb;
end $$;
REVOKE ALL ON FUNCTION public.convay_apply_scoped_meeting_submission(uuid,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_apply_scoped_meeting_submission(uuid,uuid,jsonb) TO authenticated;

-- The existing approval RPC is privileged. Bind its target to the same active
-- company/legacy boundary used by meeting submissions before changing state.
CREATE OR REPLACE FUNCTION convay_private.approve_meeting_request(
 p_record_id text,p_approval_remark text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE m public.convay_entity_records%ROWTYPE; approved_payload jsonb;
 clean_remark text:=nullif(btrim(coalesce(p_approval_remark,'')),'');
BEGIN
 IF auth.uid() IS NULL OR convay_private.has_permission('mtg_approve') IS NOT TRUE THEN
  RAISE EXCEPTION 'Meeting approval permission required' USING errcode='42501'; END IF;
 IF nullif(btrim(coalesce(p_record_id,'')),'') IS NULL THEN
  RAISE EXCEPTION 'A meeting ID is required' USING errcode='22023'; END IF;
 SELECT * INTO m FROM public.convay_entity_records
 WHERE entity_key='bms.meetings' AND record_id=btrim(p_record_id) FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'Meeting unavailable' USING errcode='42501'; END IF;
 PERFORM convay_private.premeeting_actor(m.tenant_id,'mtg_approve');
 IF lower(btrim(coalesce(m.payload->>'approval_status',''))) <> 'pending approval' THEN
  RAISE EXCEPTION 'Meeting is no longer pending approval' USING errcode='40001'; END IF;
 approved_payload:=jsonb_set(m.payload,'{approval_status}',to_jsonb('Approved'::text),true);
 IF clean_remark IS NOT NULL THEN
  approved_payload:=jsonb_set(approved_payload,'{approval_remark}',to_jsonb(clean_remark),true); END IF;
 UPDATE public.convay_entity_records SET payload=approved_payload
 WHERE entity_key='bms.meetings' AND record_id=m.record_id AND tenant_id IS NOT DISTINCT FROM m.tenant_id;
 RETURN approved_payload;
END $$;

-- Several existing lifecycle RPCs run with definer rights. Enforce the active
-- company boundary at the row as well, including reject, revise and cancel.
CREATE FUNCTION convay_private.guard_scoped_meeting_actor()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF OLD.entity_key='bms.meetings' AND OLD.tenant_id IS NOT NULL
  AND auth.uid() IS NOT NULL AND convay_private.tenant_member_active(OLD.tenant_id) IS NOT TRUE THEN
  RAISE EXCEPTION 'Meeting company access denied' USING errcode='42501'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION convay_private.guard_scoped_meeting_actor() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_a0b_scoped_meeting_actor
 BEFORE UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW WHEN (OLD.entity_key='bms.meetings' AND OLD.tenant_id IS NOT NULL)
 EXECUTE FUNCTION convay_private.guard_scoped_meeting_actor();
