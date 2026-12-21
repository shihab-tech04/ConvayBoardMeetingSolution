-- Agenda Studio Phase 1, A09: lossless physical revision boundary.
-- Candidate-only SQL: run on an isolated restored database using psql -v ON_ERROR_STOP=1.
-- No persistent migration, RPC, capability, table, tenant grant, or production write.
-- Keep the legacy numeric revision RPC unchanged.
BEGIN;
CREATE FUNCTION pg_temp.agenda_studio_parse_revision(p_value jsonb)
RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT (CASE WHEN jsonb_typeof(p_value)='string'
    AND (p_value#>>'{}') ~ '^[1-9][0-9]{0,18}$'
    THEN (p_value#>>'{}')::numeric <= 9223372036854775807::numeric
    ELSE false END) THEN
    RAISE EXCEPTION 'Invalid physical revision' USING ERRCODE='22023';
  END IF;
  RETURN (p_value#>>'{}')::bigint;
END;
$$;
DO $$
DECLARE c record; actual bigint; denied boolean; n integer := 0;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('one','"1"'::jsonb,1::bigint),
    ('above_js_safe','"9007199254740993"'::jsonb,9007199254740993::bigint),
    ('bigint_max','"9223372036854775807"'::jsonb,9223372036854775807::bigint),
    ('overflow','"9223372036854775808"'::jsonb,NULL::bigint),
    ('numeric_json','9007199254740993'::jsonb,NULL),
    ('zero','"0"'::jsonb,NULL),
    ('negative','"-1"'::jsonb,NULL),
    ('leading_zero','"01"'::jsonb,NULL),
    ('whitespace','" 1 "'::jsonb,NULL),
    ('fraction','"1.0"'::jsonb,NULL),
    ('exponent','"1e3"'::jsonb,NULL),
    ('empty','""'::jsonb,NULL),
    ('null','null'::jsonb,NULL),
    ('missing',NULL::jsonb,NULL),
    ('object','{}'::jsonb,NULL),
    ('huge','"9999999999999999999999999999999999"'::jsonb,NULL)
  ) AS t(label,value,expected)
  LOOP
    denied := false; actual := NULL;
    BEGIN
      actual := pg_temp.agenda_studio_parse_revision(c.value);
    EXCEPTION WHEN SQLSTATE '22023' THEN denied := true;
    END;
    IF (c.expected IS NULL AND NOT denied) OR
       (c.expected IS NOT NULL AND (denied OR actual IS DISTINCT FROM c.expected
          OR to_jsonb(actual::text) IS DISTINCT FROM c.value)) THEN
      RAISE EXCEPTION 'Revision test failed: %', c.label;
    END IF;
    n := n+1;
  END LOOP;
  RAISE NOTICE '%/16 revision cases passed', n;
END;
$$;
ROLLBACK;
-- Integration rule: authorize actor/tenant/root/version before processing any scoped mutation;
-- lock root then rows, check revisions, persist outcome atomically, serialize revisions as text.
-- This helper is not evidence for any of those other gates, and must not advertise C01-C06.
