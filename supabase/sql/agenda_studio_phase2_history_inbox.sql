-- C11/C14: frozen history, comparison, timeline and private inbox delivery.
-- No public grants, scheduler, provider call or route activation.
CREATE FUNCTION convay_private.studio_list_frozen_versions(p_tenant uuid,p_root text,p_before int DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); rows jsonb; next_version int;
BEGIN
 IF a IS NULL OR NOT convay_private.studio_user_has_grant(p_tenant,a,'agd_view') THEN RAISE EXCEPTION 'Authorized history required' USING ERRCODE='42501'; END IF;
 -- A cursor must itself be visible to this actor, and must be an exact version of the lineage.
 IF p_before IS NOT NULL AND convay_private.studio_frozen_capacity(p_tenant,p_root,p_before,a) IS NULL THEN RAISE EXCEPTION 'History cursor unavailable' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.tenant_id=p_tenant AND s.root_id=p_root AND convay_private.studio_frozen_capacity(p_tenant,p_root,s.version_no,a) IS NOT NULL) THEN RAISE EXCEPTION 'History unavailable' USING ERRCODE='42501'; END IF;
 WITH allowed AS (
  SELECT v.version_no,v.base_version,v.state,v.archived_at,v.revision,s.frozen_at,s.content_sha256,s.artifact_sha256,s.template_key,s.template_revision
  FROM convay_private.studio_versions v JOIN convay_private.studio_snapshots s USING(tenant_id,root_id,version_no)
  WHERE v.tenant_id=p_tenant AND v.root_id=p_root AND (p_before IS NULL OR v.version_no<p_before)
  AND convay_private.studio_frozen_capacity(p_tenant,p_root,v.version_no,a) IS NOT NULL
  ORDER BY v.version_no DESC LIMIT 51
 ), page AS (SELECT * FROM allowed ORDER BY version_no DESC LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('version_no',version_no,'base_version_no',CASE WHEN base_version IS NOT NULL AND convay_private.studio_frozen_capacity(p_tenant,p_root,base_version,a) IS NOT NULL THEN base_version END,'status',state,'archived_at',archived_at,'revision',revision::text,'frozen_at',frozen_at,'content_sha256',content_sha256,'artifact_sha256',artifact_sha256,'template_key',template_key,'template_revision',template_revision) ORDER BY version_no DESC) FROM page),'[]'),
 CASE WHEN (SELECT count(*) FROM allowed)>50 THEN (SELECT min(version_no) FROM page) END INTO rows,next_version;
 RETURN jsonb_build_object('root_id',p_root,'versions',rows,'cursor',next_version);
END $$;

-- Use only exact authorized frozen projections. Diff stable item IDs rather than
-- titles/indices, and include both source projections for consumer rendering.
CREATE FUNCTION convay_private.studio_compare_frozen_versions(p_tenant uuid,p_root text,p_a int,p_b int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE x jsonb; y jsonb; changes jsonb;
BEGIN
 IF p_a IS NULL OR p_b IS NULL OR p_a=p_b THEN RAISE EXCEPTION 'Two distinct exact versions required' USING ERRCODE='22023'; END IF;
 x:=convay_private.studio_read_frozen_version(p_tenant,p_root,p_a);
 y:=convay_private.studio_read_frozen_version(p_tenant,p_root,p_b);
 WITH before_rows AS (SELECT e->>'id' id,convay_private.studio_hash_row(e) row FROM jsonb_array_elements(x->'content'->'items') e),
 after_rows AS (SELECT e->>'id' id,convay_private.studio_hash_row(e) row FROM jsonb_array_elements(y->'content'->'items') e),
 diff AS (SELECT COALESCE(b.id,a.id) id,CASE WHEN b.id IS NULL THEN 'added' WHEN a.id IS NULL THEN 'removed' ELSE 'changed' END kind,b.row old_row,a.row new_row
 FROM before_rows b FULL JOIN after_rows a USING(id) WHERE b.row IS DISTINCT FROM a.row)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('item_id',id,'kind',kind,'before',old_row,'after',new_row) ORDER BY id),'[]') INTO changes FROM diff;
 RETURN jsonb_build_object('version_a',p_a,'version_b',p_b,'before',x,'after',y,'item_changes',changes,
 'root_changed',convay_private.studio_hash_row(x->'content'->'root') IS DISTINCT FROM convay_private.studio_hash_row(y->'content'->'root'),
 'recipients_changed',x->'recipients' IS DISTINCT FROM y->'recipients','library_pins_changed',x->'content'->'links' IS DISTINCT FROM y->'content'->'links',
 'staged_pins_changed',x->'content'->'staged_attachments' IS DISTINCT FROM y->'content'->'staged_attachments',
 'template_changed',(x->'template_key',x->'template_revision') IS DISTINCT FROM (y->'template_key',y->'template_revision'),
 'cover_changed',(x->'content'->'root'->'agenda_studio'->'subject',x->'content'->'root'->'agenda_studio'->'message') IS DISTINCT FROM (y->'content'->'root'->'agenda_studio'->'subject',y->'content'->'root'->'agenda_studio'->'message'));
END $$;

CREATE FUNCTION convay_private.studio_read_version_timeline(p_tenant uuid,p_root text,p_version int,p_after uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); at_time timestamptz; rows jsonb; next_id uuid;
BEGIN
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN RAISE EXCEPTION 'Exact authorized timeline required' USING ERRCODE='42501'; END IF;
 IF p_after IS NOT NULL THEN
  SELECT occurred_at INTO at_time FROM convay_private.studio_events WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version AND event_id=p_after;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid timeline cursor' USING ERRCODE='22023'; END IF;
 END IF;
 WITH ordered AS (SELECT e.* FROM convay_private.studio_events e WHERE e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version
 AND (p_after IS NULL OR (e.occurred_at,e.event_id)>(at_time,p_after)) ORDER BY e.occurred_at,e.event_id LIMIT 51),
 page AS (SELECT * FROM ordered ORDER BY occurred_at,event_id LIMIT 50)
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('event_id',event_id,'actor_id',actor_id,'action',action,'occurred_at',occurred_at,'data',data) ORDER BY occurred_at,event_id) FROM page),'[]'),
 CASE WHEN (SELECT count(*) FROM ordered)>50 THEN (SELECT event_id FROM page ORDER BY occurred_at DESC,event_id DESC LIMIT 1) END INTO rows,next_id;
 RETURN jsonb_build_object('version_no',p_version,'events',rows,'cursor',next_id);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_list_frozen_versions(uuid,text,int),convay_private.studio_compare_frozen_versions(uuid,text,int,int),convay_private.studio_read_version_timeline(uuid,text,int,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- C14 use existing inbox, deterministic identity and one transaction. Denied or
-- revoked recipients are terminally suppressed, never sent. Frontend exact
-- deep-link consumption is a release condition; this worker stays private.
ALTER TABLE convay_private.studio_notification_outbox ADD COLUMN suppressed_at timestamptz;
ALTER TABLE convay_private.studio_notification_outbox ADD CONSTRAINT studio_outbox_suppression CHECK(suppressed_at IS NULL OR (state='retry' AND inbox_id IS NULL));
CREATE FUNCTION convay_private.studio_deliver_round_notification(p_event uuid,p_recipient uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE q convay_private.studio_notification_outbox; e convay_private.studio_events; deterministic uuid; dest jsonb; event_title text; event_message text; anchor text;
BEGIN
 SELECT * INTO q FROM convay_private.studio_notification_outbox WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Notification queue entry unavailable' USING ERRCODE='22023'; END IF;
 IF q.state='sent' THEN RETURN jsonb_build_object('state','sent','inbox_id',q.inbox_id); END IF;
 IF q.suppressed_at IS NOT NULL THEN RETURN jsonb_build_object('state','suppressed','inbox_id',NULL); END IF;
 IF q.next_attempt_at>statement_timestamp() THEN RETURN jsonb_build_object('state','retry','inbox_id',NULL); END IF;
 SELECT * INTO STRICT e FROM convay_private.studio_events WHERE event_id=p_event;
 IF e.action NOT IN ('comment_post','send_submit','review_decision') OR (e.actor_id=p_recipient AND e.action<>'send_submit') THEN RAISE EXCEPTION 'Unsupported notification event' USING ERRCODE='23514'; END IF;
 -- Lock the membership that authorizes the recipient until this transaction
 -- commits. No client-provided recipient or destination is trusted.
 PERFORM 1 FROM convay_private.tenant_memberships m WHERE m.tenant_id=e.tenant_id AND m.user_id=p_recipient FOR SHARE;
 IF convay_private.studio_frozen_capacity(e.tenant_id,e.root_id,e.version_no,p_recipient) IS NULL THEN
  UPDATE convay_private.studio_notification_outbox SET state='retry',suppressed_at=statement_timestamp() WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app';
  RETURN jsonb_build_object('state','suppressed','inbox_id',NULL);
 END IF;
 IF e.action='comment_post' THEN
  IF NULLIF(e.data->>'item_id','') IS NULL OR NULLIF(e.data->>'comment_id','') IS NULL THEN RAISE EXCEPTION 'Event has no exact comment anchor' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM convay_private.studio_comments c WHERE c.tenant_id=e.tenant_id AND c.root_id=e.root_id AND c.version_no=e.version_no AND c.item_id=e.data->>'item_id' AND c.comment_id::text=e.data->>'comment_id' AND c.author_id=e.actor_id) THEN RAISE EXCEPTION 'Event anchor unavailable' USING ERRCODE='23514'; END IF;
  anchor:=e.data->>'item_id'; event_title:='Agenda comment'; event_message:='A new comment is available in your assigned agenda version.';
 ELSIF e.action='send_submit' THEN
  IF e.data->>'status_to' IS DISTINCT FROM 'Pending Approval' OR NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v JOIN convay_private.studio_snapshots sn USING(tenant_id,root_id,version_no) WHERE v.tenant_id=e.tenant_id AND v.root_id=e.root_id AND v.version_no=e.version_no AND v.created_by=e.actor_id AND sn.content_sha256=e.data->>'content_sha256')
   OR NOT EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=e.tenant_id AND r.root_id=e.root_id AND r.version_no=e.version_no AND r.user_id=p_recipient) THEN RAISE EXCEPTION 'Submission event anchor unavailable' USING ERRCODE='23514'; END IF;
  anchor:=e.root_id; event_title:='Agenda submitted'; event_message:='An agenda version has been submitted for your review or information.';
 ELSE
  IF COALESCE(e.data->>'status_to','') NOT IN ('Partially Approved','Approved','Rejected','Revision Requested') OR NOT EXISTS(SELECT 1 FROM convay_private.studio_decisions d WHERE d.tenant_id=e.tenant_id AND d.root_id=e.root_id AND d.version_no=e.version_no AND d.user_id=e.actor_id AND d.decision=e.data->>'decision') THEN RAISE EXCEPTION 'Decision event anchor unavailable' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM convay_private.studio_versions v WHERE v.tenant_id=e.tenant_id AND v.root_id=e.root_id AND v.version_no=e.version_no AND v.created_by=p_recipient)
   AND NOT (e.data->>'status_to' IN ('Approved','Rejected','Revision Requested') AND EXISTS(SELECT 1 FROM convay_private.studio_recipients r WHERE r.tenant_id=e.tenant_id AND r.root_id=e.root_id AND r.version_no=e.version_no AND r.user_id=p_recipient)) THEN RAISE EXCEPTION 'Decision recipient unavailable' USING ERRCODE='23514'; END IF;
  anchor:=e.root_id; event_title:='Agenda decision'; event_message:='A review decision is available in your assigned agenda version.';
 END IF;
 deterministic:=md5('convay-agenda-studio-in-app:'||p_event::text||':'||p_recipient::text)::uuid;
 dest:=jsonb_build_object('main','agenda-documents','sub','agenda-management','agenda_id',e.root_id,'version_no',e.version_no,'item_id',anchor);
 BEGIN
  INSERT INTO public.convay_user_notifications(id,recipient_user_id,type,priority,title,message,module,destination)
  VALUES(deterministic,p_recipient,'status','medium',event_title,event_message,'Board Meeting',dest)
  ON CONFLICT(id) DO NOTHING;
  IF NOT EXISTS(SELECT 1 FROM public.convay_user_notifications n WHERE n.id=deterministic AND n.recipient_user_id=p_recipient AND n.destination=dest) THEN RAISE EXCEPTION 'Inbox identity conflict' USING ERRCODE='23514'; END IF;
  UPDATE convay_private.studio_notification_outbox SET state='sent',inbox_id=deterministic,attempt=attempt+1 WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app';
  RETURN jsonb_build_object('state','sent','inbox_id',deterministic);
 EXCEPTION WHEN integrity_constraint_violation OR insufficient_privilege OR undefined_table THEN
  UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,next_attempt_at=statement_timestamp()+make_interval(secs=>least(3600,60*power(2,least(attempt,6))::int))
  WHERE event_id=p_event AND recipient_id=p_recipient AND channel='in_app';
  RETURN jsonb_build_object('state','retry','inbox_id',NULL);
 END;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_deliver_round_notification(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- Preserve the prior private entry point and its authorization behavior.
CREATE FUNCTION convay_private.studio_deliver_comment_notification(p_event uuid,p_recipient uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_events WHERE event_id=p_event AND action='comment_post') THEN RAISE EXCEPTION 'Unsupported notification event' USING ERRCODE='23514'; END IF;
 RETURN convay_private.studio_deliver_round_notification(p_event,p_recipient);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_deliver_comment_notification(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- C14 exact-version notification navigation. Private until the public
-- review boundary and current-session role checks are integrated.
-- A delivered notification is not authorization: recheck current scope
-- and frozen item identity on every navigation, including after revocation.
CREATE FUNCTION convay_private.studio_resolve_notification_target(
 p_tenant uuid,p_root text,p_version int,p_round int,p_item text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 anchor text:=COALESCE(p_item,p_root); historical boolean;
BEGIN
 IF a IS NULL OR p_tenant IS NULL OR p_root IS NULL OR p_version IS NULL OR p_version<1
 OR p_round IS DISTINCT FROM p_version
 OR convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN
  RAISE EXCEPTION 'Notification target unavailable' USING ERRCODE='42501';
 END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 IF anchor<>p_root AND NOT EXISTS(
  SELECT 1 FROM jsonb_array_elements(s.content->'items') i WHERE i->>'id'=anchor
 ) THEN RAISE EXCEPTION 'Notification target unavailable' USING ERRCODE='42501'; END IF;
 -- Only the recipient's actual delivered event may resolve. An omitted item
 -- means the root; it must never silently select an unrelated anchor.
 IF NOT EXISTS(
  SELECT 1 FROM convay_private.studio_notification_outbox q
  JOIN convay_private.studio_events e USING(event_id)
  JOIN public.convay_user_notifications n ON n.id=q.inbox_id AND n.recipient_user_id=q.recipient_id
  WHERE q.recipient_id=a AND q.channel='in_app' AND q.state='sent'
   AND e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version
   AND e.action IN ('comment_post','send_submit','review_decision')
   AND CASE WHEN e.action='comment_post' THEN e.data->>'item_id' ELSE e.root_id END=anchor
   AND n.destination->>'main'='agenda-documents' AND n.destination->>'sub'='agenda-management'
   AND n.destination->>'agenda_id'=p_root AND n.destination->>'version_no'=p_version::text
   AND n.destination->>'item_id'=anchor
 ) THEN RAISE EXCEPTION 'Notification target unavailable' USING ERRCODE='42501'; END IF;
 historical:=v.archived_at IS NOT NULL OR v.state NOT IN ('Pending Approval','Partially Approved')
 OR EXISTS(SELECT 1 FROM convay_private.studio_versions newer
 WHERE newer.tenant_id=p_tenant AND newer.root_id=p_root AND newer.version_no>p_version);
 RETURN jsonb_build_object('allowed',true,'root_id',p_root,'version_no',p_version,
 'round_no',p_round,'item_id',anchor,'stage','review','is_historical_only',historical);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_resolve_notification_target(uuid,text,int,int,text) FROM PUBLIC,anon,authenticated,service_role;

-- C11 consumer projection, matching the current typed version_read_exact
-- contract. Stored snapshots are immutable; approval status and the pending
-- matrix are derived solely from the frozen To set and recorded decisions.
-- Do not use mutable registry data, client hashes or synthetic historical rows.
CREATE FUNCTION convay_private.studio_project_frozen_snapshot(p_tenant uuid,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 meta jsonb; rt jsonb; cc jsonb; votes jsonb; root jsonb; items jsonb; pins jsonb;
 total int; approved int; pending int; rejected int; revised int; closed int;
BEGIN
 IF convay_private.studio_frozen_capacity(p_tenant,p_root,p_version,a) IS NULL THEN
  RAISE EXCEPTION 'Exact authorized frozen version required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots
 WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 meta:=s.content->'root'->'agenda_studio';
 IF jsonb_typeof(meta) IS DISTINCT FROM 'object'
 OR meta->>'business_version' IS DISTINCT FROM p_version::text
 OR meta->>'template_key' IS DISTINCT FROM s.template_key
 OR meta->>'template_revision' IS DISTINCT FROM s.template_revision::text
 OR s.presentation->>'content_sha256' IS DISTINCT FROM s.content_sha256
 OR s.presentation->>'artifact_sha256' IS DISTINCT FROM s.artifact_sha256
 OR s.content_sha256 IS DISTINCT FROM convay_private.studio_content_hash(
  s.content->'root',s.content->'items',meta,s.content->'links',s.content->'staged_attachments')
 THEN RAISE EXCEPTION 'Invalid frozen content identity' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(r.metadata||jsonb_build_object('user_id',r.user_id,'kind',r.kind)
 ORDER BY r.user_id) FILTER(WHERE r.kind='to'),'[]'),
 COALESCE(jsonb_agg(r.metadata||jsonb_build_object('user_id',r.user_id,'kind',r.kind)
 ORDER BY r.user_id) FILTER(WHERE r.kind='cc'),'[]') INTO rt,cc
 FROM convay_private.studio_recipients r
 WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version;
 IF (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(rt) x)
 IS DISTINCT FROM (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_to') x)
 OR (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(cc) x)
 IS DISTINCT FROM (SELECT jsonb_agg(x->>'user_id' ORDER BY x->>'user_id') FROM jsonb_array_elements(meta->'recipients_cc') x)
 THEN RAISE EXCEPTION 'Invalid frozen recipients' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('user_id',r.user_id,
  'name',r.metadata->>'name','role',r.metadata->>'role','round_version',p_version,
  'decision',COALESCE(d.decision,'pending'),'reason',d.reason,'note',d.note,
  'decided_at',CASE WHEN d.decision='closed_unvoted' THEN NULL ELSE d.decided_at END,
  'capacity',CASE d.capacity WHEN 'admin_maker' THEN 'admin_self_approval' WHEN 'checker' THEN 'approver' ELSE NULL END
 )) ORDER BY r.user_id),'[]'),count(*),count(*) FILTER(WHERE d.decision='approved'),
 count(*) FILTER(WHERE d.decision IS NULL),count(*) FILTER(WHERE d.decision='rejected'),
 count(*) FILTER(WHERE d.decision='revision_requested'),count(*) FILTER(WHERE d.decision='closed_unvoted')
 INTO votes,total,approved,pending,rejected,revised,closed
 FROM convay_private.studio_recipients r LEFT JOIN convay_private.studio_decisions d
 ON (d.tenant_id,d.root_id,d.version_no,d.user_id)=(r.tenant_id,r.root_id,r.version_no,r.user_id)
 WHERE r.tenant_id=p_tenant AND r.root_id=p_root AND r.version_no=p_version AND r.kind='to';
 IF total=0 OR NOT COALESCE(CASE v.state
  WHEN 'Pending Approval' THEN pending=total
  WHEN 'Partially Approved' THEN approved>0 AND pending>0 AND approved+pending=total
  WHEN 'Approved' THEN approved=total
  WHEN 'Rejected' THEN rejected=1 AND pending=0 AND revised=0 AND approved+rejected+closed=total
  WHEN 'Revision Requested' THEN revised=1 AND pending=0 AND rejected=0 AND approved+revised+closed=total
  ELSE false END,false) THEN RAISE EXCEPTION 'Invalid frozen decision matrix' USING ERRCODE='23514'; END IF;
 root:=s.content->'root'||jsonb_build_object('approval_status',v.state);
 SELECT COALESCE(jsonb_agg(x.value||jsonb_build_object('approval_status',v.state) ORDER BY x.ord),'[]') INTO items
 FROM jsonb_array_elements(s.content->'items') WITH ORDINALITY x(value,ord);
 pins:=(s.content->'links')||(s.content->'staged_attachments');
 RETURN jsonb_build_object('read_only',true,'snapshot',jsonb_build_object(
 'tenant_id',p_tenant,'version_number',p_version,'version_label','v'||p_version::text,
 'round_version',p_version,'template_key',s.template_key,'template_revision',s.template_revision,
 'frozen_at',s.frozen_at,'frozen_by',s.frozen_by,'approval_status',v.state,
 'subject',meta->>'subject','message',meta->>'message','recipients_to',rt,'recipients_cc',cc,
 'decisions',votes,'root',root,'items',items,'attachment_links',pins,
 'content_sha256',s.content_sha256,'artifact_sha256',s.artifact_sha256));
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_frozen_snapshot(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;

-- Current React readback calls draft_read even after a round is frozen.
-- Construct a read-only tree from the exact frozen projection, never the mutable
-- registry. Root revision is the current round revision; child revisions retain
-- their frozen source identities and are not write authorization.
CREATE FUNCTION convay_private.studio_project_frozen_tree(p_tenant uuid,p_root text,p_version int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); v convay_private.studio_versions; s convay_private.studio_snapshots;
 snap jsonb; root jsonb; meta jsonb; revs jsonb; comments jsonb; timeline jsonb; staged jsonb;
BEGIN
 snap:=convay_private.studio_project_frozen_snapshot(p_tenant,p_root,p_version)->'snapshot';
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 SELECT * INTO STRICT s FROM convay_private.studio_snapshots WHERE tenant_id=p_tenant AND root_id=p_root AND version_no=p_version;
 root:=snap->'root'; meta:=root->'agenda_studio'; revs:=s.content->'revisions'; staged:=s.content->'staged_attachments';
 IF jsonb_typeof(revs) IS DISTINCT FROM 'object' OR NOT (revs ? p_root)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(snap->'items') i WHERE NOT (revs ? (i->>'id')))
 OR EXISTS(SELECT 1 FROM jsonb_each_text(revs) r WHERE r.value IS NULL OR r.value !~ '^[0-9]+$')
 THEN RAISE EXCEPTION 'Invalid frozen tree revision identity' USING ERRCODE='23514'; END IF;
 revs:=revs||jsonb_build_object(p_root,v.revision::text);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.comment_id,'round_version',p_version,
 'version_label','v'||p_version::text,'item_id',NULLIF(c.item_id,p_root),
 'item_title',CASE WHEN c.item_id=p_root THEN NULL ELSE (SELECT i->>'agenda_title' FROM jsonb_array_elements(snap->'items') i WHERE i->>'id'=c.item_id) END,
 'author_id',c.author_id,'author_name',CASE WHEN c.author_id=v.created_by THEN root->>'submitted_by' ELSE r.metadata->>'name' END,
 'author_role',COALESCE(r.metadata->>'role',''),
 'author_capacity',CASE c.author_capacity WHEN 'to' THEN 'approver' ELSE c.author_capacity END,
 'body',c.body,'parent_comment_id',c.parent_comment_id,'created_at',c.created_at) ORDER BY c.created_at,c.comment_id),'[]') INTO comments
 FROM convay_private.studio_comments c LEFT JOIN convay_private.studio_recipients r
 ON (r.tenant_id,r.root_id,r.version_no,r.user_id)=(c.tenant_id,c.root_id,c.version_no,c.author_id)
 WHERE c.tenant_id=p_tenant AND c.root_id=p_root AND c.version_no=p_version;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.event_id,'version_number',p_version,
 'actor_id',e.actor_id,'actor_name',CASE WHEN e.actor_id=v.created_by THEN root->>'submitted_by' ELSE r.metadata->>'name' END,
 'actor_role',COALESCE(r.metadata->>'role',''),
 'actor_capacity',CASE WHEN e.actor_id=v.created_by AND e.action='review_decision' THEN 'admin_dual' WHEN e.actor_id=v.created_by THEN 'maker' WHEN r.kind='to' THEN 'approver' WHEN r.kind='cc' THEN 'cc' ELSE 'system' END,
 'action',e.action,'status_from',COALESCE(e.data->>'status_from',CASE WHEN e.action='send_submit' THEN 'Draft' ELSE '' END),
 'status_to',COALESCE(e.data->>'status_to',''),'reason',d.reason,'note',d.note,'server_time',e.occurred_at) ORDER BY e.occurred_at,e.event_id),'[]') INTO timeline
 FROM convay_private.studio_events e LEFT JOIN convay_private.studio_recipients r
 ON (r.tenant_id,r.root_id,r.version_no,r.user_id)=(e.tenant_id,e.root_id,e.version_no,e.actor_id)
 LEFT JOIN convay_private.studio_decisions d ON (d.tenant_id,d.root_id,d.version_no,d.user_id)=(e.tenant_id,e.root_id,e.version_no,e.actor_id) AND e.action='review_decision'
 WHERE e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version;
 meta:=meta||jsonb_build_object('business_version',p_version,'round_version',p_version,
 'approved_version',CASE WHEN v.state='Approved' THEN to_jsonb(p_version) ELSE meta->'approved_version' END,
 'recipients_to',snap->'recipients_to','recipients_cc',snap->'recipients_cc','round_decisions',snap->'decisions',
 'comments',comments,'timeline',timeline,'snapshots',jsonb_build_array(snap),'staged_attachments',staged);
 root:=root||jsonb_build_object('agenda_studio',meta,'archived_at',v.archived_at);
 RETURN jsonb_build_object('root',root,'items',snap->'items','revisions',revs,'links',s.content->'links',
 'staged_attachments',staged,'read_only',true,'tenant_id',p_tenant,'actor_id',a,'version_no',p_version);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_project_frozen_tree(uuid,text,int) FROM PUBLIC,anon,authenticated,service_role;

-- C11/C14 typed browser wire adapter. Tenant is resolved by the trusted
-- gateway, never by the request hint. No public route or grant is enabled.
CREATE FUNCTION convay_private.studio_dispatch_frozen_read(p_tenant uuid,p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); req uuid; r text; ver int; args jsonb; d jsonb; v convay_private.studio_versions; cur uuid; before_no int; other_no int;
BEGIN
 IF a IS NULL OR p_tenant IS NULL THEN RAISE EXCEPTION 'Authorized frozen read required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('version_read_exact','notifications_resolve','draft_read','comments_read','version_list','version_compare')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_request) k WHERE k NOT IN ('request_id','root_id','version_no','expected_revision','tenant_id','args'))
 OR jsonb_typeof(p_request->'request_id') IS DISTINCT FROM 'string'
 OR p_request->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string'
 OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR (NOT (p_operation IN ('draft_read','version_list') AND p_request->>'version_no' IS NULL) AND
 (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 OR p_request->>'expected_revision' IS NOT NULL
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'Invalid frozen read envelope' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL AND
  (jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' IS DISTINCT FROM p_tenant::text)
 THEN RAISE EXCEPTION 'Authorized frozen read required' USING ERRCODE='42501'; END IF;
 req:=(p_request->>'request_id')::uuid; r:=p_request->>'root_id'; ver:=(p_request->>'version_no')::int; args:=p_request->'args';
 -- Null version means the current lineage only, never an older authorized fallback.
 IF p_operation='draft_read' AND ver IS NULL THEN
  SELECT max(version_no) INTO ver FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r;
 END IF;
 IF p_operation='version_list' AND ver IS NULL THEN
  -- List only authorized frozen versions; never infer a current draft or
  -- expose the existence of other versions through the envelope.
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>'cursor')
   OR (args->>'cursor' IS NOT NULL AND (jsonb_typeof(args->'cursor') IS DISTINCT FROM 'number' OR args->>'cursor' !~ '^[1-9][0-9]{0,8}$'))
  THEN RAISE EXCEPTION 'Invalid version-list cursor' USING ERRCODE='22023'; END IF;
  before_no:=(args->>'cursor')::int;
  d:=convay_private.studio_list_frozen_versions(p_tenant,r,before_no);
  RETURN jsonb_build_object('ok',true,'request_id',req,'operation',p_operation,'tenant_id',p_tenant,
   'actor_id',a,'root_id',r,'version_no',NULL,'revision',NULL,'status',NULL,'server_time',statement_timestamp(),'data',d);
 END IF;
 IF convay_private.studio_frozen_capacity(p_tenant,r,ver,a) IS NULL THEN RAISE EXCEPTION 'Authorized frozen read required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT v FROM convay_private.studio_versions WHERE tenant_id=p_tenant AND root_id=r AND version_no=ver;
 IF p_operation='version_list' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>'cursor')
   OR (args->>'cursor' IS NOT NULL AND (jsonb_typeof(args->'cursor') IS DISTINCT FROM 'number' OR args->>'cursor' !~ '^[1-9][0-9]{0,8}$'))
  THEN RAISE EXCEPTION 'Invalid version-list cursor' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_list_frozen_versions(p_tenant,r,(args->>'cursor')::int);
 ELSIF p_operation='version_compare' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('version_a','version_b'))
   OR args->'version_a' IS DISTINCT FROM to_jsonb(ver)
   OR jsonb_typeof(args->'version_b') IS DISTINCT FROM 'number' OR args->>'version_b' !~ '^[1-9][0-9]{0,8}$'
  THEN RAISE EXCEPTION 'Exact comparison versions required' USING ERRCODE='22023'; END IF;
  other_no:=(args->>'version_b')::int;
  -- The comparison exposes both snapshots. Apply the exact-open integrity
  -- gate to each side before returning either source or the computed diff.
  PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
  PERFORM convay_private.studio_project_frozen_snapshot(p_tenant,r,other_no);
  d:=convay_private.studio_compare_frozen_versions(p_tenant,r,ver,other_no);
 ELSIF p_operation='comments_read' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('item_id','cursor'))
   OR NOT (args ? 'item_id')
   OR (args->>'item_id' IS NOT NULL AND (jsonb_typeof(args->'item_id') IS DISTINCT FROM 'string' OR length(args->>'item_id') NOT BETWEEN 1 AND 180 OR args->>'item_id'<>btrim(args->>'item_id')))
   OR (args->>'cursor' IS NOT NULL AND (jsonb_typeof(args->'cursor') IS DISTINCT FROM 'string' OR args->>'cursor' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
  THEN RAISE EXCEPTION 'Exact thread scope required' USING ERRCODE='22023'; END IF;
  cur:=(args->>'cursor')::uuid;
  d:=convay_private.studio_read_comment_thread(p_tenant,r,ver,COALESCE(args->>'item_id',r),cur);
 ELSIF p_operation='draft_read' THEN
  IF args IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Invalid tree read arguments' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_project_frozen_tree(p_tenant,r,ver);
 ELSIF p_operation='version_read_exact' THEN
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>'version_no')
   OR args->'version_no' IS DISTINCT FROM to_jsonb(ver)
  THEN RAISE EXCEPTION 'Exact version argument required' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_project_frozen_snapshot(p_tenant,r,ver);
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k NOT IN ('root_id','version_no','round_no','item_id'))
   OR args->>'root_id' IS DISTINCT FROM r OR jsonb_typeof(args->'root_id') IS DISTINCT FROM 'string'
   OR args->'version_no' IS DISTINCT FROM to_jsonb(ver)
   OR args->'round_no' IS DISTINCT FROM to_jsonb(ver)
   OR (args->>'item_id' IS NOT NULL AND (jsonb_typeof(args->'item_id') IS DISTINCT FROM 'string' OR length(args->>'item_id') NOT BETWEEN 1 AND 180 OR args->>'item_id'<>btrim(args->>'item_id')))
  THEN RAISE EXCEPTION 'Exact notification root, version, round and anchor required' USING ERRCODE='22023'; END IF;
  d:=convay_private.studio_resolve_notification_target(p_tenant,r,ver,ver,args->>'item_id');
 END IF;
 RETURN jsonb_build_object('ok',true,'request_id',req,'operation',p_operation,
  'tenant_id',p_tenant,'actor_id',a,'root_id',r,'version_no',ver,'revision',v.revision::text,
  'status',v.state,'server_time',statement_timestamp(),'data',d);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_dispatch_frozen_read(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Derive scope from the authenticated frozen participant, never a caller's
-- tenant hint. This private entry does not advertise or activate workflow.
CREATE FUNCTION convay_private.studio_review_entry(p_operation text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a uuid:=auth.uid(); hint uuid; r text; ver int; candidates uuid[]; resolved uuid; original_op text;
BEGIN
 IF a IS NULL THEN RAISE EXCEPTION 'Authorized review required' USING ERRCODE='42501'; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('draft_read','version_read_exact','version_list','version_compare','comments_read','notifications_resolve','review_decision','comment_post','comment_reply','result')
 OR jsonb_typeof(p_request) IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_request->'root_id') IS DISTINCT FROM 'string' OR length(p_request->>'root_id') NOT BETWEEN 1 AND 180
 OR p_request->>'root_id'<>btrim(p_request->>'root_id')
 OR jsonb_typeof(p_request->'args') IS DISTINCT FROM 'object'
 OR (p_request->>'version_no' IS NULL AND p_operation NOT IN ('draft_read','version_list'))
 OR (p_request->>'version_no' IS NOT NULL AND (jsonb_typeof(p_request->'version_no') IS DISTINCT FROM 'number' OR p_request->>'version_no' !~ '^[1-9][0-9]{0,8}$'))
 THEN RAISE EXCEPTION 'Exact review scope required' USING ERRCODE='22023'; END IF;
 IF p_request->>'tenant_id' IS NOT NULL THEN
  IF jsonb_typeof(p_request->'tenant_id') IS DISTINCT FROM 'string' OR p_request->>'tenant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'Invalid tenant context' USING ERRCODE='22023'; END IF;
  hint:=(p_request->>'tenant_id')::uuid;
 END IF;
 r:=p_request->>'root_id';ver:=(p_request->>'version_no')::int;
 IF p_operation='result' THEN
  original_op:=p_request->'args'->>'expected_operation';
  IF original_op IS NULL OR original_op NOT IN ('send_submit','review_decision','comment_post','comment_reply')
  THEN RAISE EXCEPTION 'Review receipt operation required' USING ERRCODE='22023'; END IF;
 END IF;
 SELECT array_agg(DISTINCT v.tenant_id) INTO candidates FROM convay_private.studio_versions v
 WHERE v.root_id=r AND (hint IS NULL OR v.tenant_id=hint)
 AND (v.version_no=ver OR (ver IS NULL AND (p_operation='version_list'
 OR (p_operation='draft_read' AND v.version_no=(SELECT max(n.version_no) FROM convay_private.studio_versions n WHERE n.tenant_id=v.tenant_id AND n.root_id=r)))))
 AND convay_private.studio_frozen_capacity(v.tenant_id,r,v.version_no,a) IS NOT NULL;
 IF COALESCE(cardinality(candidates),0)<>1 THEN RAISE EXCEPTION 'Exact authorized review required' USING ERRCODE='42501'; END IF;
 resolved:=candidates[1];
 IF p_operation IN ('review_decision','comment_post','comment_reply','result') THEN
  RETURN convay_private.studio_dispatch_review_mutation(resolved,p_operation,p_request);
 END IF;
 RETURN convay_private.studio_dispatch_frozen_read(resolved,p_operation,p_request);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_review_entry(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- C14 bounded recovery worker for the existing in-app notification outbox.
-- Select only due rows from one exact frozen scope; concurrent workers cannot
-- claim the same row. Recipient authorization is rechecked by the delivery
-- transaction, not inferred from an event or the worker's authority.
CREATE FUNCTION convay_private.studio_drain_round_notifications(p_tenant uuid,p_root text,p_version int,p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE q record; out jsonb; sent_count int:=0; retry_count int:=0; suppressed_count int:=0; attempted int:=0;
BEGIN
 IF p_tenant IS NULL OR p_root IS NULL OR p_version IS NULL OR p_version<1 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
 THEN RAISE EXCEPTION 'Exact notification drain scope required' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM convay_private.studio_snapshots s WHERE s.tenant_id=p_tenant AND s.root_id=p_root AND s.version_no=p_version)
 THEN RAISE EXCEPTION 'Notification round unavailable' USING ERRCODE='42501'; END IF;
 FOR q IN SELECT n.event_id,n.recipient_id FROM convay_private.studio_notification_outbox n
 JOIN convay_private.studio_events e USING(event_id)
 WHERE e.tenant_id=p_tenant AND e.root_id=p_root AND e.version_no=p_version
 AND n.channel='in_app' AND n.state IN ('queued','retry') AND n.suppressed_at IS NULL AND n.next_attempt_at<=statement_timestamp()
 ORDER BY n.next_attempt_at,n.event_id,n.recipient_id LIMIT p_limit FOR UPDATE OF n SKIP LOCKED
 LOOP
  attempted:=attempted+1;
  BEGIN
   out:=convay_private.studio_deliver_round_notification(q.event_id,q.recipient_id);
   CASE out->>'state' WHEN 'sent' THEN sent_count:=sent_count+1; WHEN 'suppressed' THEN suppressed_count:=suppressed_count+1;
    WHEN 'retry' THEN retry_count:=retry_count+1; ELSE RAISE EXCEPTION 'Invalid notification result' USING ERRCODE='23514'; END CASE;
  EXCEPTION WHEN OTHERS THEN
   -- The subtransaction rolls back incomplete inbox writes. Retain the
   -- durable job and back off, without exposing internal details or content.
   UPDATE convay_private.studio_notification_outbox SET state='retry',attempt=attempt+1,
    next_attempt_at=statement_timestamp()+make_interval(secs=>least(3600,60*power(2,least(attempt,6))::int))
   WHERE event_id=q.event_id AND recipient_id=q.recipient_id AND channel='in_app' AND state<>'sent' AND suppressed_at IS NULL;
   retry_count:=retry_count+1;
  END;
 END LOOP;
 RETURN jsonb_build_object('attempted',attempted,'sent',sent_count,'retry',retry_count,'suppressed',suppressed_count);
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_drain_round_notifications(uuid,text,int,int) FROM PUBLIC,anon,authenticated,service_role;
