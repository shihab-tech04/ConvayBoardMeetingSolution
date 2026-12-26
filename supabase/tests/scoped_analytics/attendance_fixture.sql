-- Synthetic dependency for the existing standalone analytics fixture only.
-- The production table is created by the authoritative live-attendance migration.
CREATE ROLE service_role NOLOGIN;
CREATE TABLE convay_private.live_attendance_commands (
  request_id text PRIMARY KEY,
  actor_id uuid NOT NULL,
  meeting_id text NOT NULL,
  participant_id text NOT NULL,
  next_status text NOT NULL,
  expected_revision bigint NOT NULL,
  receipt jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
