-- Disposable Supabase database only.
CREATE SCHEMA IF NOT EXISTS convay_private;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS supabase_vault WITH SCHEMA vault;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE TABLE convay_private.studio_runtime_contract (
 singleton boolean PRIMARY KEY, phase2_workflow_enabled boolean NOT NULL,
 phase2_publication_enabled boolean NOT NULL, phase2_notification_delivery_enabled boolean NOT NULL,
 private_transfer_origin text
);
INSERT INTO convay_private.studio_runtime_contract VALUES
 (true,false,false,false,'https://abcdefghijklmnopqrst.supabase.co');
CREATE TABLE convay_private.studio_publications(tenant_id uuid,state text,next_attempt_at timestamptz);
CREATE TABLE convay_private.studio_publication_policy(tenant_id uuid,enabled boolean);
CREATE TABLE convay_private.studio_events(event_id uuid,tenant_id uuid);
CREATE TABLE convay_private.studio_notification_outbox(event_id uuid,channel text,state text,suppressed_at timestamptz,next_attempt_at timestamptz);
CREATE FUNCTION convay_private.studio_tenant_enabled(uuid) RETURNS boolean
 LANGUAGE sql STABLE AS 'SELECT true';
