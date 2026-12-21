-- Minimal invitation journal shape used by the existing pre-meeting workflow.
CREATE TABLE convay_private.meeting_invitation_outbox(
 id uuid PRIMARY KEY,tenant_id uuid,user_id uuid NOT NULL,message_kind text NOT NULL,attempt integer NOT NULL
);
CREATE TABLE convay_private.meeting_invitation_events(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,outbox_id uuid NOT NULL
 REFERENCES convay_private.meeting_invitation_outbox(id),state text NOT NULL,occurred_at timestamptz NOT NULL
);
INSERT INTO convay_private.meeting_invitation_outbox VALUES
 ('00000000-0000-0000-0000-000000000401','00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000002','invitation',2),
 ('00000000-0000-0000-0000-000000000402','00000000-0000-0000-0000-000000000102','00000000-0000-0000-0000-000000000004','reminder',1);
INSERT INTO convay_private.meeting_invitation_events(outbox_id,state,occurred_at) VALUES
 ('00000000-0000-0000-0000-000000000401','failed','2026-12-20T10:00:00Z'),
 ('00000000-0000-0000-0000-000000000401','delivered','2026-12-20T11:00:00Z'),
 ('00000000-0000-0000-0000-000000000402','sent','2026-12-20T12:00:00Z');
