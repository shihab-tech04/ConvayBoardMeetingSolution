-- A04/C03: validate an already authorized, normalized proposed full draft tree.
-- Never pass raw unscoped registry rows. No production DDL; isolated candidate.
BEGIN;
CREATE FUNCTION pg_temp.studio_tree_valid(p_root text,p_nodes jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 WITH RECURSIVE nodes AS (
   SELECT e->>'id' id, e->>'parent' parent, e->'order' ord,
     CASE WHEN jsonb_typeof(e->'order')='number' AND e->>'order' ~ '^[0-9]{1,9}$'
          THEN (e->>'order')::int END AS pos,
     jsonb_typeof(e)='object' AND jsonb_typeof(e->'id')='string' AND length(e->>'id') BETWEEN 1 AND 180
       AND (e ? 'parent') AND jsonb_typeof(e->'parent') IN ('string','null') AS shape
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_nodes)='array' THEN p_nodes ELSE '[]'::jsonb END) e
 ), walk AS (
   SELECT id,1 depth,ARRAY[id] path FROM nodes WHERE id=p_root AND parent IS NULL
   UNION ALL
   SELECT n.id,w.depth+1,w.path||n.id FROM walk w JOIN nodes n ON n.parent=w.id
     WHERE w.depth<3 AND NOT n.id=ANY(w.path)
 ), siblings AS (
   SELECT parent,count(*) n,count(DISTINCT pos) distinct_n,min(pos) lo,max(pos) hi
   FROM nodes WHERE parent IS NOT NULL GROUP BY parent
 )
 SELECT COALESCE(jsonb_typeof(p_nodes)='array' AND length(p_root) BETWEEN 1 AND 180
 AND (SELECT count(*) FROM nodes)>0
 AND (SELECT count(*) FROM nodes WHERE id=p_root AND parent IS NULL)=1
 AND NOT EXISTS(SELECT 1 FROM nodes WHERE shape IS NOT TRUE OR (id<>p_root AND (parent IS NULL OR pos IS NULL)))
 AND (SELECT count(*) FROM nodes)=(SELECT count(DISTINCT id) FROM nodes)
 AND (SELECT count(*) FROM nodes)=(SELECT count(DISTINCT id) FROM walk)
 AND NOT EXISTS(SELECT 1 FROM siblings WHERE distinct_n<>n OR lo<>1 OR hi<>n),false)
$$;
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT * FROM (VALUES
  ('root only','[{"id":"r","parent":null}]'::jsonb,true),
  ('valid three levels','[{"id":"r","parent":null},{"id":"a","parent":"r","order":1},{"id":"b","parent":"r","order":2},{"id":"c","parent":"a","order":1}]',true),
  ('duplicate','[{"id":"r","parent":null},{"id":"a","parent":"r","order":1},{"id":"a","parent":"r","order":2}]',false),
  ('orphan','[{"id":"r","parent":null},{"id":"a","parent":"missing","order":1}]',false),
  ('cycle','[{"id":"r","parent":null},{"id":"a","parent":"b","order":1},{"id":"b","parent":"a","order":1}]',false),
  ('four levels','[{"id":"r","parent":null},{"id":"a","parent":"r","order":1},{"id":"b","parent":"a","order":1},{"id":"c","parent":"b","order":1}]',false),
  ('extra root','[{"id":"r","parent":null},{"id":"a","parent":null}]',false),
  ('gap','[{"id":"r","parent":null},{"id":"a","parent":"r","order":2}]',false),
  ('duplicate order','[{"id":"r","parent":null},{"id":"a","parent":"r","order":1},{"id":"b","parent":"r","order":1}]',false),
  ('fractional order','[{"id":"r","parent":null},{"id":"a","parent":"r","order":0.5}]',false),
  ('bad root','[{"id":"x","parent":null}]',false),
  ('object','{}',false),
  ('missing parent','[{"id":"r"}]',false),
  ('string order','[{"id":"r","parent":null},{"id":"a","parent":"r","order":"0"}]',false)
 ) t(label,nodes,expected)
 LOOP
  IF pg_temp.studio_tree_valid('r',c.nodes) IS DISTINCT FROM c.expected THEN RAISE EXCEPTION 'Tree case failed: %',c.label; END IF;
 END LOOP;
END $$;
ROLLBACK;
-- Sibling positions are one-based, matching the hosted registry display_order evidence.
-- Normalization is an internal adapter, not a new wire format.
-- Must run only after root authorization, exact row-revision checks and locking.
-- Validate the complete proposed tree before mutation and again before authoritative readback.
-- Does not yet validate attachment pins, active/archived state, or caller scope.
