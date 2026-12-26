-- Whose words a task gives as an order (docs/adr/0020-agent-access.md). Other programs write goals and
-- instructions as well. For everybody else these are data until a person confirms or assigns the task.

-- The version of the brief a person stood behind last. What a program writes later waits again.
ALTER TABLE data.work_package ADD COLUMN confirmed_brief integer CONSTRAINT work_confirmed CHECK(confirmed_brief>0);
-- Until now only people assigned tasks.
UPDATE data.work_package p SET confirmed_brief=(SELECT max(b.version) FROM data.work_brief b
 WHERE b.workspace_id=p.workspace_id AND b.package_id=p.id) WHERE p.assignee IS NOT NULL;

CREATE FUNCTION data.order_words(body jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT '{"goal":null,"acceptance":[]}'::jsonb||coalesce((SELECT jsonb_object_agg(e.key,e.value) FROM jsonb_each(body) e
  WHERE e.key IN ('goal','acceptance') AND e.value<>'null'),'{}'::jsonb)
$$;
-- Agents of the team trust each other, but no connection. The reader "agent" stands for them.
CREATE FUNCTION data.other_program(writer text,reader text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT writer ~ '^(agent|proposer):' AND writer IS DISTINCT FROM reader AND NOT (reader IS NOT DISTINCT FROM 'agent' AND writer LIKE 'agent:%')
$$;
CREATE FUNCTION data.program_names(refs text[]) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_object_agg(x.ref,x.name),'{}'::jsonb) FROM (
  SELECT 'proposer:'||g.id AS ref,coalesce(g.label,g.client) AS name FROM app.access_grant g
   WHERE g.id IN (SELECT substr(r,10)::uuid FROM unnest(refs) r WHERE r LIKE 'proposer:%')
  UNION ALL SELECT 'agent:'||a.id,coalesce(a.name,a.type) FROM app.agent a
   WHERE a.id IN (SELECT substr(r,7)::uuid FROM unnest(refs) r WHERE r LIKE 'agent:%')) x
$$;
-- "body" is the brief without the words of other programs nobody confirmed. "proposed" holds these.
-- The app does not show constraints, so nobody can confirm them. Those of a program stay data for
-- other connections.
CREATE FUNCTION data.task_order(b data.work_brief,reader text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS (SELECT x.version,x.actor,x.body FROM data.work_brief x
   WHERE x.workspace_id=b.workspace_id AND x.package_id=b.package_id AND x.version<=b.version),
 seen AS (SELECT coalesce(max(p.confirmed_brief),0) AS version FROM data.work_package p WHERE p.workspace_id=b.workspace_id AND p.id=b.package_id),
 -- Whoever wrote the first version with these words.
 said AS (SELECT data.order_words(b.body) AS words,(SELECT jsonb_build_object('by',v.actor,'version',v.version) FROM v
    WHERE v.version>coalesce((SELECT max(o.version) FROM v o WHERE data.order_words(o.body)<>data.order_words(b.body)),0)
    ORDER BY v.version LIMIT 1) AS origin),
 goal AS (SELECT said.words,CASE WHEN said.words<>data.order_words(NULL) THEN said.origin->>'by' END AS writer,
    said.words<>data.order_words(NULL) AND data.other_program(said.origin->>'by',reader) AND (said.origin->>'version')::integer>seen.version AS waits
   FROM said,seen),
 rules AS (SELECT coalesce(nullif(b.body->'constraints','null'),'[]'::jsonb) AS words),
 bounds AS (SELECT rules.words,reader LIKE 'proposer:%' AND rules.words<>'[]' AND data.other_program((SELECT v.actor FROM v
    WHERE v.version>coalesce((SELECT max(o.version) FROM v o WHERE coalesce(nullif(o.body->'constraints','null'),'[]'::jsonb)<>rules.words),0)
    ORDER BY v.version LIMIT 1),reader) IS TRUE AS waits FROM rules),
 notes AS (SELECT e.value,e.n,data.other_program(e.value->>'by',reader) AND seen.version<(SELECT min(v.version) FROM v
     WHERE v.body->'userInstructions' @> jsonb_build_array(e.value)) AS waits
   FROM seen,jsonb_array_elements(coalesce(b.body->'userInstructions','[]'::jsonb)) WITH ORDINALITY e(value,n)),
 heard AS (SELECT coalesce(jsonb_agg(value ORDER BY n) FILTER (WHERE NOT waits),'[]'::jsonb) AS orders,
    coalesce(jsonb_agg(value ORDER BY n) FILTER (WHERE waits),'[]'::jsonb) AS others,array_agg(value->>'by') AS refs FROM notes)
 SELECT jsonb_build_object('writer',goal.writer,'names',data.program_names(heard.refs||goal.writer),
  'body',b.body||CASE WHEN goal.waits THEN data.order_words(NULL) ELSE '{}'::jsonb END
   ||jsonb_build_object('userInstructions',heard.orders,'constraints',CASE WHEN bounds.waits THEN '[]'::jsonb ELSE bounds.words END),
  'proposed',CASE WHEN goal.waits OR bounds.waits OR heard.others<>'[]' THEN CASE WHEN goal.waits THEN goal.words ELSE data.order_words(NULL) END
   ||jsonb_build_object('userInstructions',heard.others,'constraints',CASE WHEN bounds.waits THEN bounds.words ELSE '[]'::jsonb END) END)
 FROM goal,bounds,heard
$$;
-- Nothing starts by itself on words of a connection nobody confirmed.
CREATE FUNCTION data.awaits_person(w uuid,task uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT data.task_order(b,'agent')->'proposed'<>'null' FROM data.work_brief b
  WHERE b.workspace_id=w AND b.package_id=task ORDER BY b.version DESC LIMIT 1),false)
$$;

-- Only people confirm. A program that names somebody as responsible confirms nothing.
CREATE FUNCTION data.confirm_task(w uuid,task uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.work_package p SET confirmed_brief=(SELECT max(b.version) FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=task)
  WHERE p.workspace_id=w AND p.id=task AND EXISTS(SELECT FROM jobs.task_holder() h WHERE h.grant_id IS NULL)
$$;
CREATE FUNCTION data.work_assigned() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$ BEGIN PERFORM data.confirm_task(NEW.workspace_id,NEW.id); RETURN NULL; END $$;
CREATE TRIGGER work_assigned AFTER UPDATE OF assignee,approved_by ON data.work_package FOR EACH ROW
 WHEN (NEW.assignee IS NOT NULL AND (NEW.assignee IS DISTINCT FROM OLD.assignee OR (NEW.approved_by IS NOT NULL AND OLD.approved_by IS NULL)))
 EXECUTE FUNCTION data.work_assigned();

DO $$ DECLARE patch jsonb; part jsonb; source text; target regprocedure; BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  jsonb_build_array('data.brief_card(data.work_brief)',
   jsonb_build_array('ELSE jsonb_set(b.body,','ELSE jsonb_set(data.task_order(b,(SELECT h.ref FROM jobs.task_holder() h))->''body'',')),
  jsonb_build_array('data.task_record(uuid,uuid)',jsonb_build_array(E' ''steps'',coalesce(',
   E' ''order'',(SELECT data.task_order(b,(SELECT h.ref FROM jobs.task_holder() h))-''body'' FROM data.work_brief b\n     WHERE b.workspace_id=w AND b.package_id=task ORDER BY b.version DESC LIMIT 1),\n   ''steps'',coalesce(')),
  -- "confirm" names the version of the brief the person read.
  jsonb_build_array('data.task_change(uuid,uuid,jsonb)',jsonb_build_array('DECLARE p data.work_package; person uuid;',
   'DECLARE p data.work_package; person uuid; holder text;'),jsonb_build_array(E' PERFORM app.changed(w);\n',
   E' IF patch ? ''confirm'' THEN\n   SELECT h.ref INTO holder FROM jobs.task_holder() h WHERE h.grant_id IS NULL;\n'
   || E'   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;\n'
   || E'   IF (patch->>''confirm'')::integer IS DISTINCT FROM (SELECT max(b.version) FROM data.work_brief b WHERE b.workspace_id=w AND b.package_id=task)\n'
   || E'   THEN RETURN ''conflict''; END IF;\n   PERFORM data.confirm_task(w,task);\n'
   || E'   PERFORM data.write_step(w,task,holder,''decided'',''Task confirmed'',NULL,NULL,NULL,NULL,NULL,NULL,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);\n END IF;\n'
   || E' PERFORM app.changed(w);\n')),
  jsonb_build_array('data.task_start(uuid,uuid,integer,uuid)',
   jsonb_build_array(E' PERFORM data.ensure_brief(w,task,at_ms);\n',E' PERFORM data.ensure_brief(w,task,at_ms);\n PERFORM data.confirm_task(w,task);\n')),
  jsonb_build_array('data.external_assignment(uuid,uuid,integer,integer,integer,uuid,uuid,integer,text,uuid,text)',
   jsonb_build_array('IF next_version IS DISTINCT FROM brief+1 THEN RAISE serialization_failure; END IF;',
    E'IF next_version IS DISTINCT FROM brief+1 THEN RAISE serialization_failure; END IF;\n IF NOT withdrawing THEN PERFORM data.confirm_task(w,task); END IF;')),
  jsonb_build_array('data.proposer_agenda(uuid,integer)',
   jsonb_build_array('data.brief_summary(b.body)','data.brief_summary(data.task_order(b,''agent'')->''body'')')),
  jsonb_build_array('data.proposer_pull(uuid,text,text,uuid,text,uuid)',
   jsonb_build_array('WHERE p.workspace_id=w AND p.decision IS NULL AND','WHERE p.workspace_id=w AND p.decision IS NULL AND NOT data.awaits_person(w,p.id) AND')),
  jsonb_build_array('jobs.start_candidate(app.agent,uuid,bigint)',
   jsonb_build_array('AND data.task_target(w,p.id)=a.id','AND data.task_target(w,p.id)=a.id AND NOT data.awaits_person(w,p.id)')),
  jsonb_build_array('jobs.computer_admit(boolean,text,text,bigint)',
   jsonb_build_array('AND jobs.computer_takes(c,a,s.id,p.id,c.owner_id)','AND NOT data.awaits_person(s.id,p.id) AND jobs.computer_takes(c,a,s.id,p.id,c.owner_id)')),
  jsonb_build_array('jobs.agent_wake(uuid,integer,uuid,uuid,text,text,bigint)',
   jsonb_build_array('IF EXISTS(SELECT FROM data.task_progress(r.workspace_id,task) s WHERE s.waiting)',
    'IF data.awaits_person(r.workspace_id,task) OR EXISTS(SELECT FROM data.task_progress(r.workspace_id,task) s WHERE s.waiting)')))) LOOP
  target:=(patch->>0)::regprocedure; source:=pg_get_functiondef(target);
  FOR part IN SELECT value FROM jsonb_array_elements(patch-0) LOOP
   IF cardinality(string_to_array(source,part->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   source:=replace(source,part->>0,part->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION data.order_words(jsonb),data.other_program(text,text),data.program_names(text[]),data.task_order(data.work_brief,text),
 data.awaits_person(uuid,uuid),data.confirm_task(uuid,uuid),data.work_assigned() FROM PUBLIC;
