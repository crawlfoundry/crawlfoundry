-- Questions, answers, competitors, local measurements and stored grids can be deleted and taken back
-- for 30 days. Many readers, counters and queues depend on their rows, so a deleted one leaves its
-- table and waits here until the trash is emptied.
CREATE TABLE data.parked_row(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 id uuid NOT NULL,
 -- What was deleted. A question takes its answers along, a grid its single measurements.
 item uuid NOT NULL,
 body jsonb NOT NULL,
 topic text,
 PRIMARY KEY(workspace_id,id)
);
CREATE INDEX parked_row_item ON data.parked_row(workspace_id,item);
ALTER TABLE data.parked_row ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.parked_row FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.parked_row TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON data.parked_row FROM PUBLIC;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.parked_row','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM app.erasure_rule;

-- In PL/pgSQL, because a planner may cast the text of a simple SQL function before the check.
CREATE FUNCTION data.trash_id(item text) RETURNS uuid
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RETURN CASE WHEN pg_input_is_valid(item,'uuid') THEN item::uuid END;
END $$;

-- Documents. Whoever may manage the website may delete them, as in data.erase_document.
CREATE FUNCTION data.trash_find_measured(w uuid,item text,labels text[]) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE x.kind WHEN 'prompt' THEN x.body->>'text'
   WHEN 'answer' THEN concat_ws(': ',x.title,(SELECT q.body->>'text' FROM data.document q
     WHERE q.workspace_id=w AND q.id=(x.body->>'prompt')::uuid)) ELSE x.title END
 FROM (SELECT d.kind,d.title,d.body FROM data.document d WHERE d.workspace_id=w AND d.id=data.trash_id($2)
   UNION ALL SELECT p.body->>'kind',p.body->>'title',p.body->'body' FROM data.parked_row p
   WHERE p.workspace_id=w AND p.id=data.trash_id($2) AND p.item=p.id) x
 WHERE x.kind=ANY(labels) AND app.preferences(w)->>'canManage'='true' LIMIT 1
$$;
CREATE FUNCTION data.trash_find_question(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT data.trash_find_measured(w,item,'{prompt}') $$;
CREATE FUNCTION data.trash_find_answer(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT data.trash_find_measured(w,item,'{answer}') $$;
CREATE FUNCTION data.trash_find_competitor(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT data.trash_find_measured(w,item,'{competitor}') $$;
CREATE FUNCTION data.trash_find_measurement(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.trash_find_measured(w,item,'{areaMeasurement,mapsMeasurement}')
$$;
CREATE FUNCTION data.trash_park_measured(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE doc uuid:=item::uuid;
BEGIN
 -- An assistant is still answering the question. Its answer is paid for and would arrive without it.
 IF EXISTS(SELECT FROM data.visibility_run r WHERE r.workspace_id=w AND r.prompt=doc AND r.finished_at IS NULL)
 THEN RETURN 'conflict'; END IF;
 WITH gone AS (DELETE FROM data.document d WHERE d.workspace_id=w
   AND (d.id=doc OR (d.kind='answer' AND d.body->>'prompt'=doc::text)) RETURNING d.*)
 INSERT INTO data.parked_row(workspace_id,id,item,body,topic) SELECT w,g.id,doc,to_jsonb(g),
   (SELECT t.topic FROM data.visibility_topic t WHERE t.workspace_id=w AND t.prompt=g.id) FROM gone g;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_restore_measured(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE doc uuid:=item::uuid; kept jsonb;
BEGIN
 SELECT p.body INTO kept FROM data.parked_row p WHERE p.workspace_id=w AND p.id=doc;
 -- The question of the answer is deleted as well and has to come back first.
 IF kept->>'kind'='answer' AND NOT EXISTS(SELECT FROM data.document q WHERE q.workspace_id=w AND q.kind='prompt'
   AND q.id=(kept#>>'{body,prompt}')::uuid) THEN RETURN 'conflict'; END IF;
 -- Saved or imported again meanwhile.
 IF EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.kind=kept->>'kind' AND CASE d.kind
   WHEN 'prompt' THEN d.body-'tracked'=(kept->'body')-'tracked'
   WHEN 'answer' THEN d.body->>'prompt'=kept#>>'{body,prompt}' AND d.body->'observedAt'=kept#>'{body,observedAt}'
     AND lower(d.body->>'model')=lower(kept#>>'{body,model}')
   WHEN 'competitor' THEN d.body->>'domain'=kept#>>'{body,domain}'
   WHEN 'areaMeasurement' THEN d.body->'observedAt'=kept#>'{body,observedAt}' AND data.area_scope(d.body)=data.area_scope(kept->'body')
   ELSE d.body->'observedAt'=kept#>'{body,observedAt}' AND data.maps_scope(d.body)=data.maps_scope(kept->'body') END)
 THEN RETURN 'duplicate'; END IF;
 INSERT INTO data.document SELECT x.* FROM data.parked_row p
  CROSS JOIN LATERAL jsonb_populate_record(NULL::data.document,p.body) x
  WHERE p.workspace_id=w AND p.item=doc ORDER BY p.id<>doc;
 INSERT INTO data.visibility_topic(workspace_id,prompt,topic) SELECT w,p.id,p.topic FROM data.parked_row p
  WHERE p.workspace_id=w AND p.item=doc AND p.topic IS NOT NULL;
 DELETE FROM data.parked_row p WHERE p.workspace_id=w AND p.item=doc;
 RETURN NULL;
EXCEPTION
 WHEN unique_violation THEN RETURN 'duplicate';
 -- 200 questions are watched already.
 WHEN SQLSTATE 'CF409' THEN RETURN 'limit_reached';
 -- The website has another domain now.
 WHEN insufficient_privilege THEN RETURN 'conflict';
END $$;
-- As data.erase_document: the ID can never be saved again.
CREATE FUNCTION data.trash_erase_measured(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH gone AS (DELETE FROM data.parked_row p WHERE p.workspace_id=w AND p.item=data.trash_id($2) RETURNING p.id)
 INSERT INTO app.erasure(digest,erased_at)
 SELECT encode(sha256(convert_to('document:'||w::text||':'||id::text,'UTF8')),'hex'),floor(extract(epoch FROM clock_timestamp())*1000)
 FROM gone ON CONFLICT DO NOTHING
$$;
-- Only the worker stores a Maps measurement, and the trash gives back exactly what it took.
CREATE OR REPLACE FUNCTION data.maps_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP<>'INSERT' OR (session_user<>'cf_worker' AND NOT EXISTS(SELECT FROM data.parked_row p
   WHERE p.workspace_id=NEW.workspace_id AND p.id=NEW.id AND p.body->'body'=NEW.body)) THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;

-- A stored grid. Its measurements stay, its receipts too.
CREATE FUNCTION jobs.trash_find_grid(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT concat_ws(', ',c.config#>>'{keywords,0}',c.config->>'location')
 FROM (SELECT x.* FROM jobs.area_schedule x WHERE x.workspace_id=w AND x.id=data.trash_id($2)
   UNION ALL SELECT x.* FROM data.parked_row p CROSS JOIN LATERAL jsonb_populate_record(NULL::jobs.area_schedule,p.body) x
   WHERE p.workspace_id=w AND p.id=data.trash_id($2) AND p.item=p.id) c
 JOIN app.workspace a ON a.id=w AND a.organization_id=c.organization_id AND a.customer_id=c.customer_id
 WHERE c.config->>'grid'<>'point' AND c.source IS NULL AND c.epoch=app.config('epoch')::uuid
  AND app.preferences(w)->>'canManage'='true' LIMIT 1
$$;
CREATE FUNCTION jobs.trash_park_grid(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE grid uuid:=item::uuid;
BEGIN
 PERFORM FROM jobs.area_schedule c WHERE grid IN (c.id,c.source) ORDER BY c.id FOR UPDATE;
 -- One with an open consent is paused or ended first, and a running measurement needs its row.
 IF EXISTS(SELECT FROM jobs.area_schedule c WHERE grid IN (c.id,c.source) AND (c.state='active'
     OR (c.id=grid AND c.state IN ('paused','blocked') AND c.admitted>0)
     OR EXISTS(SELECT FROM jobs.area_run r WHERE r.schedule_id=c.id AND r.state='running'))) THEN RETURN 'conflict'; END IF;
 WITH gone AS (DELETE FROM jobs.area_schedule c WHERE grid IN (c.id,c.source) RETURNING c.*)
 INSERT INTO data.parked_row(workspace_id,id,item,body) SELECT w,g.id,grid,to_jsonb(g) FROM gone g;
 RETURN NULL;
END $$;
CREATE FUNCTION jobs.trash_restore_grid(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (SELECT count(*) FROM jobs.area_schedule c WHERE c.workspace_id=w AND c.epoch=app.config('epoch')::uuid
   AND c.state<>'ended' AND c.config->>'grid'<>'point' AND c.source IS NULL)>=100 THEN RETURN 'limit_reached'; END IF;
 INSERT INTO jobs.area_schedule SELECT x.* FROM data.parked_row p
  CROSS JOIN LATERAL jsonb_populate_record(NULL::jobs.area_schedule,p.body) x
  WHERE p.workspace_id=w AND p.item=trash_restore_grid.item::uuid ORDER BY x.source IS NOT NULL;
 DELETE FROM data.parked_row p WHERE p.workspace_id=w AND p.item=trash_restore_grid.item::uuid;
 RETURN NULL;
END $$;
CREATE FUNCTION jobs.trash_erase_grid(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.parked_row p WHERE p.workspace_id=w AND p.item=data.trash_id($2)
$$;

-- A followed place was hidden when it was removed, and saving it again shows it again.
CREATE FUNCTION data.trash_find_business(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT b.name FROM data.local_business b WHERE b.workspace_id=w AND b.id=data.trash_id($2)
  AND (b.removed_at IS NULL OR app.in_trash(w,'local.business',$2))
$$;
CREATE FUNCTION data.trash_park_business(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 UPDATE data.local_business b SET removed_at=at_ms,updated_at=at_ms,version=b.version+1
 WHERE b.workspace_id=w AND b.id=item::uuid AND b.removed_at IS NULL AND NOT data.business_tracked(b);
 RETURN CASE WHEN NOT FOUND THEN 'conflict' END;
END $$;
CREATE FUNCTION data.trash_restore_business(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (SELECT count(*) FROM data.local_business b WHERE b.workspace_id=w AND b.removed_at IS NULL)>=100 THEN RETURN 'limit_reached'; END IF;
 UPDATE data.local_business b SET removed_at=NULL,version=b.version+1 WHERE b.workspace_id=w AND b.id=item::uuid;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_erase_business(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.local_business b WHERE b.workspace_id=w AND b.id=data.trash_id($2) AND b.removed_at IS NOT NULL
$$;
CREATE FUNCTION data.business_returned() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM app.trash_entry t WHERE t.owner=NEW.workspace_id AND t.kind='local.business' AND t.item=NEW.id::text;
 RETURN NULL;
END $$;
CREATE TRIGGER business_returned AFTER UPDATE OF removed_at ON data.local_business FOR EACH ROW
 WHEN (OLD.removed_at IS NOT NULL AND NEW.removed_at IS NULL) EXECUTE FUNCTION data.business_returned();

INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore) VALUES
 ('ai_visibility.question','site','visibility','data.trash_find_question','data.trash_erase_measured','data.trash_park_measured','data.trash_restore_measured'),
 ('ai_visibility.answer','site','visibility','data.trash_find_answer','data.trash_erase_measured','data.trash_park_measured','data.trash_restore_measured'),
 ('ai_visibility.competitor','site','competition','data.trash_find_competitor','data.trash_erase_measured','data.trash_park_measured','data.trash_restore_measured'),
 ('local.measurement','site','keywords','data.trash_find_measurement','data.trash_erase_measured','data.trash_park_measured','data.trash_restore_measured'),
 ('local.grid','site','keywords','jobs.trash_find_grid','jobs.trash_erase_grid','jobs.trash_park_grid','jobs.trash_restore_grid'),
 ('local.business','site','keywords','data.trash_find_business','data.trash_erase_business','data.trash_park_business','data.trash_restore_business');

-- The deletions of the pages so far, with their version checks, now use the trash.
DO $change$
DECLARE target text; prior text; replacement text; source text;
BEGIN
 FOR target,prior,replacement IN SELECT * FROM (VALUES
  ('data.erase_document(uuid,uuid,text,integer)',$old$DECLARE feature text$old$,$new$DECLARE bin text; feature text$new$),
  ('data.erase_document(uuid,uuid,text,integer)',$old$ IF label='prompt' AND EXISTS(SELECT FROM data.document WHERE workspace_id=w AND kind='answer' AND body->>'prompt'=doc::text)
 THEN RETURN 'conflict'; END IF;
$old$,$new$$new$),
  ('data.erase_document(uuid,uuid,text,integer)',$old$ IF NOT EXISTS(SELECT FROM data.document WHERE workspace_id=w AND id=doc AND kind=label) THEN RETURN 'not_found'; END IF;$old$,
   $new$ bin:=CASE label WHEN 'prompt' THEN 'ai_visibility.question' WHEN 'answer' THEN 'ai_visibility.answer'
   WHEN 'competitor' THEN 'ai_visibility.competitor' WHEN 'areaMeasurement' THEN 'local.measurement' WHEN 'mapsMeasurement' THEN 'local.measurement' END;
 IF app.in_trash(w,bin,doc::text) THEN RETURN receipt; END IF;
 IF NOT EXISTS(SELECT FROM data.document WHERE workspace_id=w AND id=doc AND kind=label) THEN RETURN 'not_found'; END IF;
 IF bin IS NOT NULL THEN
   IF NOT EXISTS(SELECT FROM data.document WHERE workspace_id=w AND id=doc AND version=expected) THEN RETURN 'conflict'; END IF;
   RETURN coalesce(app.trash_put(w,NULL,bin,doc::text)->>'error',receipt);
 END IF;$new$),
  -- A waiting ID is taken as well, so a late copy of the page cannot store it a second time.
  ('data.save_document(uuid,uuid,text,text,jsonb,integer,text)',$old$ SELECT kind,fingerprint,body,title,version INTO old FROM$old$,
   $new$ IF EXISTS(SELECT FROM data.parked_row p WHERE p.workspace_id=w AND p.id=doc) THEN RETURN 'conflict'; END IF;
 SELECT kind,fingerprint,body,title,version INTO old FROM$new$),
  ('data.change_local_business(uuid,jsonb)',$old$   IF b.version<>(cmd->>'version')::int OR data.business_tracked(b) THEN RETURN 'conflict'; END IF;
   UPDATE data.local_business SET removed_at=at_ms,updated_at=at_ms,version=version+1 WHERE id=b.id;
   PERFORM app.changed(w);
   RETURN NULL;$old$,$new$   IF b.version<>(cmd->>'version')::int THEN RETURN 'conflict'; END IF;
   RETURN app.trash_put(w,NULL,'local.business',b.id::text)->>'error';$new$),
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)',$old$   DELETE FROM jobs.area_schedule WHERE id=c.id;
   PERFORM app.changed(w);
$old$,$new$   IF c.config->>'grid'='point' OR c.source IS NOT NULL THEN
     DELETE FROM jobs.area_schedule WHERE id=c.id;
     PERFORM app.changed(w);
   ELSIF app.trash_put(w,NULL,'local.grid',c.id::text) ? 'error' THEN RETURN '"conflict"'::jsonb; END IF;
$new$)
 ) steps(target,prior,replacement) LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   prior:=replace(prior,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,prior; END IF;
   EXECUTE replace(source,prior,replace(replacement,E'\r\n',E'\n'));
 END LOOP;
END $change$;

REVOKE ALL ON FUNCTION data.trash_id(text),data.trash_find_measured(uuid,text,text[]),data.trash_find_question(uuid,text),
 data.trash_find_answer(uuid,text),data.trash_find_competitor(uuid,text),data.trash_find_measurement(uuid,text),
 data.trash_park_measured(uuid,text),data.trash_restore_measured(uuid,text),data.trash_erase_measured(uuid,text),
 jobs.trash_find_grid(uuid,text),jobs.trash_park_grid(uuid,text),jobs.trash_restore_grid(uuid,text),jobs.trash_erase_grid(uuid,text),
 data.trash_find_business(uuid,text),data.trash_park_business(uuid,text),data.trash_restore_business(uuid,text),
 data.trash_erase_business(uuid,text),data.business_returned() FROM PUBLIC;
