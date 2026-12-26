
-- Proposed exact source compatibility for C10. Must be rehearsed against the
-- complete authoritative legacy catalog before release. Ordinary writes keep
-- their original checks and revision rule; only an unforgeable private intent
-- validated against the maker, terminal source and next-version row qualifies.
DO $$
DECLARE f text; s text; old text; replacement text; p regprocedure;
BEGIN
 FOREACH f IN ARRAY ARRAY['guard_agenda_role_and_parent_approval','guard_approved_agenda_content','enforce_entity_state_transition'] LOOP
  p:=to_regprocedure('convay_private.'||f||'()');
  IF p IS NULL THEN RAISE EXCEPTION 'Required legacy guard missing: %',f;END IF;
  s:=pg_get_functiondef(p);
  old:=CASE WHEN f='enforce_entity_state_transition' THEN E'begin\n  if tg_op = \'UPDATE\' then' WHEN f='guard_approved_agenda_content' THEN E'BEGIN\n  IF OLD.entity_key = \'bms.agenda\'' ELSE E'BEGIN\n IF OLD.entity_key <> \'bms.agenda\'' END;
  replacement:=left(old,strpos(old,E'\n'))||E' IF TG_OP=\'UPDATE\' THEN\n  IF OLD.entity_key=\'bms.agenda\' AND OLD.payload ? \'studio_root_id\' THEN\n   IF convay_private.studio_revision_intent_target(OLD,NEW) IS NOT NULL THEN RETURN NEW; END IF;\n  END IF;\n END IF;\n'||substring(old from strpos(old,E'\n')+1);
  IF strpos(s,old)=0 OR length(s)-length(replace(s,old,''))<>length(old) THEN RAISE EXCEPTION 'Legacy guard source mismatch: %',f;END IF;
  EXECUTE replace(s,old,replacement);
 END LOOP;
 p:=to_regprocedure('convay_private.track_entity_change()');IF p IS NULL THEN RAISE EXCEPTION 'Registry tracker missing';END IF;
 s:=pg_get_functiondef(p);old:='new.revision:=old.revision+1;';
 replacement:='new.revision:=COALESCE(convay_private.studio_revision_intent_target(OLD,NEW),old.revision+1);';
 IF strpos(s,old)=0 OR length(s)-length(replace(s,old,''))<>length(old) THEN RAISE EXCEPTION 'Registry tracker source mismatch';END IF;
 EXECUTE replace(s,old,replacement);
END $$;
