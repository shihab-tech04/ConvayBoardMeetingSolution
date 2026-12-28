-- Disposable PostgreSQL only. Stand-ins for the existing Supabase extensions.
create schema vault;
create table vault.decrypted_secrets(name text primary key, decrypted_secret text not null);
create function vault.create_secret(secret text, name text) returns uuid language plpgsql as $$
begin
  insert into vault.decrypted_secrets values (name, secret);
  return gen_random_uuid();
end $$;
create schema net;
create table net.requests(url text, body jsonb, headers jsonb, timeout_milliseconds integer);
create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds integer)
returns bigint language plpgsql as $$
begin
  insert into net.requests values (url, body, headers, timeout_milliseconds);
  return 1;
end $$;
create schema cron;
create table cron.jobs(name text primary key, schedule text, command text);
create function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$
begin
  insert into cron.jobs values (name, schedule, command);
  return 1;
end $$;
