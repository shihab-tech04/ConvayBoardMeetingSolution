-- Server-side fail-closed sanitizer for the existing TipTap StarterKit/Underline/Link markup.
-- No raw attributes, scripts, inline styles, SVG, embedded objects or event handlers pass.
-- Unknown markup is rejected rather than silently dropping user content.
CREATE OR REPLACE FUNCTION convay_private.studio_sanitize_rich_text(p_html text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 m text[]; token text; tag text; rest text; a text[]; key text; val text;
 attrs jsonb; stack text[]:=ARRAY[]::text[]; out_html text:=''; consumed int:=0;
 href text; target text; n int;
 allowed text[]:=ARRAY['p','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','strong','em','s','u','code','pre','a','b','i'];
BEGIN
 IF p_html IS NULL OR length(p_html)>100000 THEN RAISE EXCEPTION 'Invalid description size' USING ERRCODE='22023'; END IF;
 FOR m IN SELECT regexp_matches(p_html,'(<[^<>]*>|[^<]+|<)','g') LOOP
  token:=m[1]; consumed:=consumed+length(token);
  IF left(token,1)<>'<' THEN
    out_html:=out_html||token; CONTINUE;
  END IF;
  IF token IN ('<br>','<br/>','<br />','<hr>','<hr/>','<hr />') THEN
    out_html:=out_html||CASE WHEN left(token,3)='<br' THEN '<br>' ELSE '<hr>' END;
    CONTINUE;
  END IF;
  a:=regexp_match(token,'^</([a-z][a-z0-9]*)>$');
  IF a IS NOT NULL THEN
    n:=cardinality(stack);
    IF n=0 OR stack[n]<>a[1] THEN RAISE EXCEPTION 'Invalid rich text tag nesting' USING ERRCODE='22023'; END IF;
    stack:=COALESCE(stack[1:n-1],ARRAY[]::text[]);
    out_html:=out_html||token; CONTINUE;
  END IF;
  a:=regexp_match(token,'^<([a-z][a-z0-9]*)([^<>]*)>$');
  IF a IS NULL OR NOT a[1]=ANY(allowed) THEN
    RAISE EXCEPTION 'Unsupported or unsafe rich text tag' USING ERRCODE='22023';
  END IF;
  tag:=a[1];rest:=a[2];attrs:='{}'::jsonb;
  WHILE rest<>'' LOOP
    -- Only syntactically complete double-quoted attributes, one occurrence of each.
    a:=regexp_match(rest,'^[[:space:]]+([a-z][a-z0-9_-]*)="([^"<>]*)"');
    IF a IS NULL THEN RAISE EXCEPTION 'Invalid rich text attribute' USING ERRCODE='22023'; END IF;
    key:=a[1];val:=a[2];
    IF attrs ? key OR val ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid or duplicate rich text attribute' USING ERRCODE='22023'; END IF;
    attrs:=attrs||jsonb_build_object(key,val);
    -- Consume the exact matched prefix, not a reconstructed/decoded value.
    rest:=regexp_replace(rest,'^[[:space:]]+[a-z][a-z0-9_-]*="[^"<>]*"','');
  END LOOP;
  IF tag='a' THEN
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(attrs) k WHERE k NOT IN ('href','target','rel','class')) OR
       (attrs ? 'class' AND attrs->>'class'<>'') OR 'a'=ANY(stack) THEN
      RAISE EXCEPTION 'Unsupported link attributes' USING ERRCODE='22023';
    END IF;
    href:=attrs->>'href';target:=COALESCE(attrs->>'target','_blank');
    IF href IS NULL OR href !~* '^(https?://|mailto:|tel:)[^[:space:]<>"\\]+$' OR target NOT IN ('_blank','_self') THEN
      RAISE EXCEPTION 'Unsafe or unsupported link destination' USING ERRCODE='22023';
    END IF;
    out_html:=out_html||'<a href="'||href||'" target="'||target||'" rel="noopener noreferrer nofollow">';
  ELSIF tag='ol' THEN
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(attrs) k WHERE k<>'start') OR
       (attrs ? 'start' AND attrs->>'start' !~ '^[1-9][0-9]{0,8}$') THEN
      RAISE EXCEPTION 'Invalid ordered-list attributes' USING ERRCODE='22023';
    END IF;
    out_html:=out_html||CASE WHEN attrs ? 'start' THEN '<ol start="'||(attrs->>'start')||'">' ELSE '<ol>' END;
  ELSE
    IF attrs<>'{}'::jsonb THEN RAISE EXCEPTION 'Unexpected rich text attributes' USING ERRCODE='22023'; END IF;
    out_html:=out_html||'<'||tag||'>';
  END IF;
  stack:=array_append(stack,tag);
 END LOOP;
 IF consumed<>length(p_html) OR cardinality(stack)<>0 OR length(out_html)>100000 THEN
   RAISE EXCEPTION 'Incomplete or oversized rich text document' USING ERRCODE='22023';
 END IF;
 RETURN out_html;
END $$;
REVOKE ALL ON FUNCTION convay_private.studio_sanitize_rich_text(text) FROM PUBLIC,anon,authenticated;
