"""Read-only default-state assertions for the production voting migration."""
import subprocess

DB = "supabase_db_convay-voting-auth"
SQL = r"""
DO $test$
DECLARE enabled_value boolean;
BEGIN
  IF to_regclass('convay_private.vote_motions') IS NULL
    OR to_regclass('convay_private.vote_rounds') IS NULL
    OR to_regclass('convay_private.vote_recusal_scope') IS NULL
    OR to_regclass('convay_private.vote_named_ballots') IS NULL
    OR to_regprocedure('public.convay_vote_command_scoped(uuid,uuid,uuid,text,text,jsonb)') IS NULL
  THEN RAISE EXCEPTION 'Production voting objects are incomplete'; END IF;
  IF to_regclass('convay_private.vote_policy_versions') IS NOT NULL
    OR NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid='convay_private.vote_rounds'::regclass
        AND confrelid='convay_private.approved_vote_policy_versions'::regclass
        AND contype='f'
    )
  THEN RAISE EXCEPTION 'Vote rounds are not bound to approved policy versions'; END IF;
  SELECT enabled INTO enabled_value
  FROM convay_private.transactional_voting_gate WHERE singleton=true;
  IF enabled_value IS DISTINCT FROM false THEN RAISE EXCEPTION 'Voting gate is not safely default-off'; END IF;
  IF EXISTS (SELECT 1 FROM convay_private.approved_vote_policy_versions)
  THEN RAISE EXCEPTION 'Production migration seeded an approved governance policy'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='convay_private.vote_rounds'::regclass)
    OR has_table_privilege('authenticated','convay_private.vote_rounds','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('anon','convay_private.vote_rounds','SELECT,INSERT,UPDATE,DELETE')
  THEN RAISE EXCEPTION 'Private vote storage access boundary is incorrect'; END IF;
  IF has_function_privilege('anon','public.convay_vote_command_scoped(uuid,uuid,uuid,text,text,jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','public.convay_vote_command_scoped(uuid,uuid,uuid,text,text,jsonb)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.convay_vote_command_scoped(uuid,uuid,uuid,text,text,jsonb)','EXECUTE')
  THEN RAISE EXCEPTION 'Voting gateway grant boundary is incorrect'; END IF;
  RAISE NOTICE 'PRODUCTION_VOTING_SCHEMA_DEFAULT_OFF_PASS';
END $test$;
"""
p = subprocess.run(
    ["docker", "exec", "-i", DB, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"],
    input=SQL, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
)
if p.returncode:
    raise RuntimeError("Production voting schema assertion failed: " + p.stderr[-2000:])
print("PRODUCTION_VOTING_SCHEMA_DEFAULT_OFF_PASS", flush=True)
