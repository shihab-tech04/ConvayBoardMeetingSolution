-- Exact existing communication template rendering functions.
CREATE FUNCTION convay_private.validate_communication_text(p_text text,p_max integer) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE token text; remainder text;
BEGIN
 IF p_text IS NULL OR length(btrim(p_text)) NOT BETWEEN 1 AND p_max THEN
  RAISE EXCEPTION 'Template text is required and must fit the field limit' USING errcode='22023'; END IF;
 FOR token IN SELECT (regexp_matches(p_text,'\{\{([a-z_]+)\}\}','g'))[1] LOOP
  IF token NOT IN ('meeting_title','meeting_date','start_time','time_zone','meeting_id','recipient_name') THEN
   RAISE EXCEPTION 'Unsupported template variable: %',token USING errcode='22023'; END IF;
 END LOOP;
 remainder:=regexp_replace(p_text,'\{\{[a-z_]+\}\}','','g');
 IF remainder ~ '[{}]' THEN RAISE EXCEPTION 'Invalid template variable syntax' USING errcode='22023'; END IF;
END $$;
CREATE FUNCTION convay_private.render_communication_text(p_text text,p_values jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE token text; val jsonb; result text:=p_text;
BEGIN
 PERFORM convay_private.validate_communication_text(p_text,4000);
 IF p_values IS NULL OR jsonb_typeof(p_values)<>'object' THEN
  RAISE EXCEPTION 'Template variables must be an object' USING errcode='22023'; END IF;
 FOR token,val IN SELECT key,value FROM jsonb_each(p_values) LOOP
  IF token NOT IN ('meeting_title','meeting_date','start_time','time_zone','meeting_id','recipient_name')
    OR jsonb_typeof(val)<>'string' OR length(val#>>'{}')>512 OR (val#>>'{}') ~ '[{}[:cntrl:]]' THEN
   RAISE EXCEPTION 'Unsupported template variable value' USING errcode='22023'; END IF;
 END LOOP;
 FOR token IN SELECT (regexp_matches(p_text,'\{\{([a-z_]+)\}\}','g'))[1] LOOP
  IF nullif(btrim(p_values->>token),'') IS NULL THEN
   RAISE EXCEPTION 'Missing template variable: %',token USING errcode='22023'; END IF;
  result:=replace(result,'{{'||token||'}}',p_values->>token);
 END LOOP;
 IF length(result)>4000 THEN RAISE EXCEPTION 'Rendered template is too long' USING errcode='22023'; END IF;
 RETURN result;
END $$;
