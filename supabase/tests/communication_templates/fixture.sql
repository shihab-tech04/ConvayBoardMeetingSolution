-- Isolated test doubles for the existing Auth, inbox and delivery worker.
CREATE ROLE service_role NOLOGIN;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
ALTER TABLE public.user_profiles ADD CONSTRAINT fixture_auth_user FOREIGN KEY(user_id) REFERENCES auth.users(id);
CREATE TABLE public.convay_user_notifications(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),recipient_user_id uuid,type text,priority text,title text,
 message text,module text,destination jsonb
);
CREATE TABLE convay_private.meeting_invitation_outbox(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,message_kind text,user_id uuid,
 state text DEFAULT 'queued',revision integer DEFAULT 1,failure_code text,updated_at timestamptz DEFAULT now()
);
CREATE FUNCTION public.convay_premeeting_delivery_worker(p_action text,p_provider text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE o convay_private.meeting_invitation_outbox%ROWTYPE;
BEGIN
 IF p_action<>'claim' OR p_payload<>'{}'::jsonb THEN RAISE EXCEPTION 'Invalid fixture claim'; END IF;
 SELECT * INTO o FROM convay_private.meeting_invitation_outbox WHERE state='queued' ORDER BY id LIMIT 1;
 IF NOT FOUND THEN RETURN '{"state":"empty"}'::jsonb; END IF;
 UPDATE convay_private.meeting_invitation_outbox SET state='dispatching' WHERE id=o.id;
 RETURN jsonb_build_object('state','dispatching','id',o.id,'meeting_title','Board meeting',
   'meeting_date','2026-12-22','start_time','10:00','time_zone','Asia/Dhaka','meeting_id','M-1');
END $$;
INSERT INTO auth.users VALUES ('10000000-0000-0000-0000-000000000001'),('10000000-0000-0000-0000-000000000002'),
 ('10000000-0000-0000-0000-000000000003');
