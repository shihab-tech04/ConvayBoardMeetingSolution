CREATE OR REPLACE FUNCTION convay_private.studio_tree_valid(p_root text,p_nodes jsonb)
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
REVOKE ALL ON FUNCTION convay_private.studio_tree_valid(text,jsonb) FROM PUBLIC,anon,authenticated;
