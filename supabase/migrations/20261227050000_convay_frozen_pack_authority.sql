-- DC-23–25: enforce explicit download permission and preserve frozen history.
-- Check the exact installed routines before replacing any existing function.
DO $preflight$ BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('convay_private.manage_meeting_pack(text,uuid,text,uuid,jsonb)'))
      IS DISTINCT FROM '9ef2dd62e646aebb7806d2129663e6e7'
 OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('convay_private.guard_scoped_frozen_pack()'))
      IS DISTINCT FROM '448c617cbac159cac1932c45bc5eaca8'
 OR to_regprocedure('convay_private.guard_frozen_pack_history()') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.convay_entity_records'::regclass AND tgname='convay_a0c_frozen_pack_history')
 THEN RAISE EXCEPTION 'Board pack lifecycle dependencies changed'; END IF;
END $preflight$;

CREATE OR REPLACE FUNCTION convay_private.manage_meeting_pack(
 p_action text,p_tenant_id uuid,p_pack_id text,p_request_id uuid,p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $pack$
DECLARE p public.convay_entity_records%ROWTYPE; m public.convay_entity_records%ROWTYPE;
 f convay_private.meeting_pack_freezes%ROWTYPE; g convay_private.meeting_pack_grants%ROWTYPE;
 r convay_private.meeting_pack_receipts%ROWTYPE; a convay_private.meeting_pack_acknowledgements%ROWTYPE;
 actor uuid:=auth.uid(); mid text; files jsonb; pins jsonb; v_roster jsonb; deadline date; grant_id uuid; zone text;
BEGIN
 IF p_tenant_id IS NULL OR p_action NOT IN ('freeze','manifest','receipt','ack','read_ack') OR
   p_pack_id IS NULL OR length(p_pack_id) NOT BETWEEN 1 AND 180 OR p_payload IS NULL
   OR pg_catalog.jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>8192
 THEN RAISE EXCEPTION 'Invalid tenant pack operation' USING ERRCODE='22023'; END IF;
 PERFORM convay_private.premeeting_actor(p_tenant_id,'pack_view');
 -- Viewing a pack never grants access to its export. The existing document
 -- download permission is also required when issuing or redeeming a grant.
 IF p_action IN ('manifest','receipt','ack') THEN
   PERFORM convay_private.premeeting_actor(p_tenant_id,'doc_download');
 END IF;
 IF p_action='freeze' THEN PERFORM convay_private.premeeting_actor(p_tenant_id,'pack_publish'); END IF;
 SELECT * INTO p FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks'
  AND x.record_id=p_pack_id AND x.tenant_id=p_tenant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pack unavailable' USING ERRCODE='42501'; END IF;
 mid:=p.payload->>'meeting_id';
 IF mid IS NULL OR (p.payload ? 'related_meeting' AND p.payload->>'related_meeting' IS DISTINCT FROM mid)
 THEN RAISE EXCEPTION 'Canonical pack meeting identity required' USING ERRCODE='23514'; END IF;
 SELECT * INTO m FROM public.convay_entity_records x WHERE x.entity_key='bms.meetings' AND x.tenant_id=p_tenant_id
  AND x.payload->>'meeting_id'=mid FOR UPDATE NOWAIT;
 IF NOT FOUND OR m.payload->>'approval_status' NOT IN ('Scheduled','Published') THEN
  RAISE EXCEPTION 'Scheduled meeting required' USING ERRCODE='23514'; END IF;
 SELECT * INTO p FROM public.convay_entity_records x WHERE x.entity_key='bms.boardpacks' AND x.record_id=p_pack_id
  AND x.tenant_id=p_tenant_id AND x.payload->>'meeting_id'=mid FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pack changed concurrently' USING ERRCODE='40001'; END IF;
 v_roster:=convay_private.premeeting_roster(m);
 IF (convay_private.active_roster_finalization(m)).action IS DISTINCT FROM 'finalize'
   OR NOT EXISTS(SELECT 1 FROM convay_private.meeting_roster_confirmations c
     WHERE c.id=(convay_private.active_roster_finalization(m)).confirmation_id
      AND c.tenant_id=p_tenant_id AND c.meeting_record_id=m.record_id AND c.meeting_revision=m.revision
      AND c.roster_hash=encode(sha256(convert_to(v_roster::text,'UTF8')),'hex')
      AND c.policy_hash=encode(sha256(convert_to(convay_private.premeeting_quorum_forecast(m,v_roster)::text,'UTF8')),'hex'))
 THEN RAISE EXCEPTION 'Current finalized participant confirmation required' USING ERRCODE='23514'; END IF;
 IF p_action='freeze' THEN
   PERFORM convay_private.premeeting_manager(m);
 ELSE
   IF NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(v_roster) x WHERE x.value->>'user_id'=actor::text AND x.value->>'response'='Accepted') THEN
    RAISE EXCEPTION 'Only current assigned participants may access pack' USING ERRCODE='42501'; END IF;
 END IF;
 pins:=convay_private.pack_pins(p);
 IF p_action='freeze' THEN
  IF p_request_id IS NULL OR coalesce(p_payload->>'expected_revision','') !~ '^[1-9][0-9]{0,17}$' THEN
    RAISE EXCEPTION 'Pack request and revision required' USING ERRCODE='22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':pack:'||p_request_id::text,0));
  SELECT * INTO f FROM convay_private.meeting_pack_freezes WHERE frozen_by=actor AND request_id=p_request_id;
  IF FOUND THEN
   IF f.pack_record_id<>p.record_id OR f.pack_revision<>(p_payload->>'expected_revision')::bigint+1
    OR f.pack_revision<>p.revision OR f.meeting_revision<>m.revision OR f.pins IS DISTINCT FROM pins
    OR p.payload->>'approval_status'<>'Published' THEN RAISE EXCEPTION 'Frozen pack intent changed' USING ERRCODE='40001'; END IF;
  ELSE
   IF p.payload->>'approval_status' IS DISTINCT FROM 'Approved' OR p.revision<>(p_payload->>'expected_revision')::bigint
    OR pg_catalog.jsonb_typeof(p.payload->'ack_required') IS DISTINCT FROM 'boolean' THEN
     RAISE EXCEPTION 'Approved pack with exact revision required' USING ERRCODE='23514'; END IF;
   IF p.payload->'ack_required'='true'::jsonb THEN
    IF coalesce(p.payload->>'review_deadline','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
     RAISE EXCEPTION 'Acknowledgement deadline required' USING ERRCODE='23514'; END IF;
    deadline:=(p.payload->>'review_deadline')::date;
    IF deadline<current_date OR deadline>(m.payload->>'meeting_date')::date THEN
     RAISE EXCEPTION 'Invalid acknowledgement deadline' USING ERRCODE='23514'; END IF;
   END IF;
   INSERT INTO convay_private.meeting_pack_freezes(tenant_id,pack_record_id,pack_revision,meeting_record_id,meeting_revision,pins,
    ack_required,review_deadline,frozen_by,request_id) VALUES(p_tenant_id,p.record_id,p.revision+1,m.record_id,m.revision,pins,
    (p.payload->>'ack_required')::boolean,deadline,actor,p_request_id) RETURNING * INTO f;
   UPDATE public.convay_entity_records SET payload=payload||pg_catalog.jsonb_build_object('approval_status','Published',
      'published_at',clock_timestamp(),'frozen_revision',f.pack_revision,'frozen_pack_id',f.id)
     WHERE entity_key='bms.boardpacks' AND record_id=p.record_id AND tenant_id=p_tenant_id AND revision=p.revision
     RETURNING * INTO p;
   IF NOT FOUND OR p.revision<>f.pack_revision THEN RAISE EXCEPTION 'Pack publication revision mismatch' USING ERRCODE='40001'; END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'freezeId',f.id,'frozenRevision',f.pack_revision,'approvalStatus','Published');
 END IF;
 IF p.payload->>'approval_status' IS DISTINCT FROM 'Published' THEN RAISE EXCEPTION 'Published pack required' USING ERRCODE='23514'; END IF;
 SELECT * INTO f FROM convay_private.meeting_pack_freezes x WHERE x.pack_record_id=p.record_id AND x.tenant_id=p_tenant_id
   AND x.pack_revision=p.revision AND x.meeting_record_id=m.record_id AND x.meeting_revision=m.revision;
 IF NOT FOUND OR f.pins IS DISTINCT FROM pins THEN RAISE EXCEPTION 'Frozen material versions changed or unavailable' USING ERRCODE='40001'; END IF;
 IF p_action='read_ack' THEN
  SELECT * INTO a FROM convay_private.meeting_pack_acknowledgements x WHERE x.freeze_id=f.id AND x.actor_id=actor;
  RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'frozenRevision',f.pack_revision,'ackRequired',f.ack_required,
    'acknowledged',a.id IS NOT NULL,'acknowledgementId',a.id,'acknowledgedAt',a.acknowledged_at);
 END IF;
 IF p_action='manifest' THEN
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'Manifest request required' USING ERRCODE='22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':manifest:'||p_request_id::text,0));
  SELECT * INTO g FROM convay_private.meeting_pack_grants WHERE actor_id=actor AND request_id=p_request_id;
  IF FOUND THEN
   IF g.freeze_id<>f.id OR g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Manifest request expired or changed' USING ERRCODE='40001'; END IF;
  ELSE
   INSERT INTO convay_private.meeting_pack_grants(freeze_id,actor_id,request_id,expires_at)
    VALUES(f.id,actor,p_request_id,clock_timestamp()+interval '10 minutes') RETURNING * INTO g;
  END IF;
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('documentId',v->>'document_id','versionId',v->>'version_id',
   'fileName',v->>'fileName','sizeBytes',v->'sizeBytes') ORDER BY n) INTO files
   FROM pg_catalog.jsonb_array_elements(f.pins) WITH ORDINALITY x(v,n);
  RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'manifestId',g.id,'approvalStatus','Published',
    'frozenRevision',f.pack_revision,'expiresAt',g.expires_at,'files',files);
 END IF;
 IF coalesce(p_payload->>'manifest_id','') !~ '^[0-9a-f-]{36}$' THEN RAISE EXCEPTION 'Manifest identity required' USING ERRCODE='22023'; END IF;
 grant_id:=(p_payload->>'manifest_id')::uuid;
 SELECT * INTO g FROM convay_private.meeting_pack_grants x WHERE x.id=grant_id AND x.freeze_id=f.id AND x.actor_id=actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Manifest unavailable' USING ERRCODE='42501'; END IF;
 IF g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Manifest expired' USING ERRCODE='23514'; END IF;
 IF p_action='receipt' THEN
  INSERT INTO convay_private.meeting_pack_receipts(grant_id,actor_id) VALUES(g.id,actor) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT r FROM convay_private.meeting_pack_receipts x WHERE x.grant_id=g.id AND x.actor_id=actor;
  RETURN pg_catalog.jsonb_build_object('receiptId',r.id,'packId',p.record_id,'manifestId',g.id,'authorizationOnly',true);
 END IF;
 IF NOT f.ack_required OR f.review_deadline IS NULL THEN RAISE EXCEPTION 'Acknowledgement not applicable' USING ERRCODE='23514'; END IF;
 SELECT * INTO a FROM convay_private.meeting_pack_acknowledgements x WHERE x.freeze_id=f.id AND x.actor_id=actor;
 IF NOT FOUND THEN
  zone:=split_part(coalesce(m.payload->>'time_zone',''),' (',1);
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN RAISE EXCEPTION 'Invalid meeting timezone' USING ERRCODE='23514'; END IF;
  IF (clock_timestamp() AT TIME ZONE zone)::date>f.review_deadline OR
   NOT EXISTS(SELECT 1 FROM convay_private.meeting_pack_receipts x WHERE x.grant_id=g.id AND x.actor_id=actor)
  THEN RAISE EXCEPTION 'Acknowledgement requires current material authorization before deadline' USING ERRCODE='23514'; END IF;
  INSERT INTO convay_private.meeting_pack_acknowledgements(freeze_id,actor_id,grant_id) VALUES(f.id,actor,g.id) RETURNING * INTO a;
 END IF;
 RETURN pg_catalog.jsonb_build_object('packId',p.record_id,'frozenRevision',f.pack_revision,'acknowledged',true,
   'acknowledgementId',a.id,'acknowledgedAt',a.acknowledged_at);
END $pack$;


-- A frozen pack and its pinned links remain immutable even if a caller tries
-- to change the status first. Future archive/version actions require a
-- controlled transition that retains the original freeze.
CREATE FUNCTION convay_private.guard_frozen_pack_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $history$
BEGIN
 IF OLD.tenant_id IS NOT NULL AND OLD.entity_key='bms.boardpacks' AND
  EXISTS(SELECT 1 FROM convay_private.meeting_pack_freezes f
   WHERE f.tenant_id=OLD.tenant_id AND f.pack_record_id=OLD.record_id) THEN
   -- The existing publisher inserts the freeze immediately before updating
   -- the approved pack. Permit exactly that transition and no other edits.
   IF TG_OP='UPDATE' AND OLD.payload->>'approval_status'='Approved'
    AND NEW.entity_key=OLD.entity_key AND NEW.record_id=OLD.record_id AND NEW.tenant_id=OLD.tenant_id
    AND NEW.payload->>'approval_status'='Published'
    AND (NEW.payload-ARRAY['approval_status','published_at','frozen_revision','frozen_pack_id'])
        = (OLD.payload-ARRAY['approval_status','published_at','frozen_revision','frozen_pack_id'])
    AND EXISTS(SELECT 1 FROM convay_private.meeting_pack_freezes f
     WHERE f.tenant_id=OLD.tenant_id AND f.pack_record_id=OLD.record_id
      AND f.pack_revision=OLD.revision+1 AND f.frozen_by=auth.uid()
      AND f.id::text=NEW.payload->>'frozen_pack_id'
      AND f.pack_revision::text=NEW.payload->>'frozen_revision')
   THEN RETURN NEW; END IF;
   RAISE EXCEPTION 'Frozen board pack history cannot be changed or deleted' USING errcode='23514';
 ELSIF OLD.tenant_id IS NOT NULL AND OLD.entity_key='bms.doc.pack_links' AND
  EXISTS(SELECT 1 FROM public.convay_entity_records p
   JOIN convay_private.meeting_pack_freezes f ON f.tenant_id=p.tenant_id AND f.pack_record_id=p.record_id
   WHERE p.entity_key='bms.boardpacks' AND p.tenant_id=OLD.tenant_id
    AND OLD.payload->>'board_pack_id' IN (p.record_id,p.payload->>'pack_id')) THEN
   RAISE EXCEPTION 'Frozen board pack links cannot be changed or deleted' USING errcode='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $history$;
REVOKE ALL ON FUNCTION convay_private.guard_frozen_pack_history() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER convay_a0c_frozen_pack_history BEFORE UPDATE OR DELETE ON public.convay_entity_records
 FOR EACH ROW WHEN (OLD.entity_key IN ('bms.boardpacks','bms.doc.pack_links') AND OLD.tenant_id IS NOT NULL)
 EXECUTE FUNCTION convay_private.guard_frozen_pack_history();
