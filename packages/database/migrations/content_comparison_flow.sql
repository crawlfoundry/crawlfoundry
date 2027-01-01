-- Only the admitting transaction can read the website inventory. Keep its shortlist
-- private until the worker has compared it with the measured results.
DO $$
DECLARE edit record; body text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('jobs.comparison_admit(uuid,uuid,jsonb)', $a$data.data_fingerprint(q-'parts')$a$,
    $b$data.data_fingerprint(q-'parts'-'selection')$b$),
  ('jobs.comparison_admit(uuid,uuid,jsonb)', $a$PERFORM jobs.comparison_parts(r,q,digest);$a$,
    $b$PERFORM jobs.comparison_parts(r,q,digest);
    UPDATE data.content_comparison SET own=CASE WHEN q ? 'selection'
      THEN jsonb_build_object('pending',q->'selection') END
     WHERE workspace_id=w AND organization_id=team AND id=r.id AND generation=r.generation;$b$),
  ('data.comparison_read(uuid,uuid,text,jsonb)', $a$'own',r.own,$a$,
    $b$'own',CASE WHEN r.state='matching' AND (r.result->>'asOf')::bigint>=r.started_at
      THEN r.result->'own' WHEN NOT (r.own ? 'pending') THEN r.own END,$b$),
  ('jobs.comparison_inputs(data.content_comparison)', $a$'own',r.own,$a$,
    $b$'domain',(SELECT domain FROM app.workspace WHERE id=r.workspace_id AND organization_id=r.organization_id),
    'origin',(SELECT origin FROM app.workspace WHERE id=r.workspace_id AND organization_id=r.organization_id),
    'selection',r.own->'pending','own',CASE WHEN NOT (r.own ? 'pending') THEN r.own END,$b$),
  -- After finish the passages are gone. Read fresh pages on a new consent,
  -- keeping the prior reservations in the shared daily and host limits.
  ('jobs.comparison_admit(uuid,uuid,jsonb)', $a$IF a->>'action'='own' THEN
   DELETE FROM jobs.content_comparison_page WHERE comparison_id=r.id AND workspace_id=w AND organization_id=team AND role='own';
  END IF;$a$,
    $b$UPDATE jobs.content_comparison_page SET url_key='old:'||id::text,read_at=coalesce(read_at,r.started_at),
       facts=NULL,passages=NULL,whole=false,state='skipped',lease_until=NULL
      WHERE comparison_id=r.id AND workspace_id=w AND organization_id=team AND NOT starts_with(url_key,'old:');$b$),
  ('data.compared_pages(uuid,bigint)', $a$AND r.started_at>since$a$,
    $b$AND (CASE WHEN starts_with(p.url_key,'old:') THEN p.read_at ELSE r.started_at END)>since$b$),
  ('jobs.comparison_inputs(data.content_comparison)', $a$AND comparison_id=r.id),'[]'$a$,
    $b$AND comparison_id=r.id AND NOT starts_with(url_key,'old:')),'[]'$b$),
  ('data.comparison_read(uuid,uuid,text,jsonb)', $a$AND (ai OR role<>'cited')$a$,
    $b$AND NOT starts_with(url_key,'old:') AND (ai OR role<>'cited')$b$),
  ('data.comparison_pages(jsonb)', $a$SELECT x FROM jsonb_array_elements(v->'sources')$a$,
    $b$SELECT x||jsonb_build_object('provider',NULL) AS x FROM jsonb_array_elements(v->'sources')$b$),
  ('jobs.comparison_pages(data.content_comparison,text,jsonb)', $a$GROUP BY role HAVING$a$,
    $b$AND NOT starts_with(url_key,'old:') GROUP BY role HAVING$b$),
  ('jobs.comparison_maintenance()', $a$DELETE FROM app.trash_entry$a$,
    $b$DELETE FROM jobs.content_comparison_page WHERE starts_with(url_key,'old:') AND read_at<=t-86400000;
    DELETE FROM app.trash_entry$b$),
  ('jobs.comparison_clear()', $a$WHEN state='reading' THEN 'skipped'$a$,
    $b$WHEN state IN ('waiting','reading') THEN 'skipped'$b$),
  -- pg-boss retries before a minute has elapsed after a caught exception.
  ('jobs.comparison_work(jsonb,text,jsonb)', $a$IF op='claim' THEN$a$,
    $b$IF op='release' THEN
      UPDATE data.content_comparison SET lease_until=NULL
       WHERE workspace_id=w AND organization_id=r.organization_id AND id=r.id AND generation=r.generation;
      RETURN 'true';
    ELSIF op='claim' THEN$b$)
 ) changes(routine,marker,replacement) LOOP
  body:=replace(pg_get_functiondef(edit.routine::regprocedure),chr(13),'');
  IF cardinality(string_to_array(body,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
  EXECUTE replace(body,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- The first matching result is the verified word comparison. It survives a
-- stop or deadline while the model is working, even in maintenance.
CREATE FUNCTION jobs.comparison_checkpoint() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.finished_at IS NOT NULL AND OLD.finished_at IS NULL THEN
  IF NEW.own ? 'pending' THEN NEW.own:=NULL; END IF;
  IF OLD.state='matching' AND NEW.state IN ('failed','stopped')
     AND (OLD.result->>'asOf')::bigint>=OLD.started_at THEN
   NEW.own:=OLD.result->'own';
   NEW.method:='words';
   IF NEW.state='failed' AND NEW.reason='timeout' THEN NEW.state:='partial'; END IF;
  END IF;
 END IF;
 -- A new evaluation may reuse a question number for a different question.
 IF NEW.result IS DISTINCT FROM OLD.result AND OLD.entries<>'{}' THEN
  SELECT coalesce(jsonb_object_agg(e.key,e.value),'{}') INTO NEW.entries
   FROM jsonb_each(OLD.entries) e WHERE EXISTS(
    SELECT FROM jsonb_array_elements(OLD.result->'topics') a
     JOIN jsonb_array_elements(NEW.result->'topics') b ON b->>'id'=a->>'id' AND b->>'question'=a->>'question'
     JOIN jsonb_array_elements(OLD.result->'drafts') d ON d->>'topic'=a->>'id'
     JOIN jsonb_array_elements(NEW.result->'drafts') n ON n->>'topic'=b->>'id'
     CROSS JOIN LATERAL jsonb_array_elements(d->'parts') p
     WHERE p->>'gap'=e.key AND n->'parts' @> jsonb_build_array(p));
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jobs.comparison_checkpoint() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER comparison_checkpoint BEFORE UPDATE OF result,finished_at ON data.content_comparison
 FOR EACH ROW EXECUTE FUNCTION jobs.comparison_checkpoint();
