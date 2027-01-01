-- Preserve grants, locks and the visibility checks of both run readers.
DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.connection_rename_customer(uuid,text)',
    'c.id=client AND c.name IS NOT NULL FOR UPDATE','c.id=client AND c.organization_id=g.organization_id FOR UPDATE'),
   ('app.connection_rename_customer(uuid,text)','IF before<>label THEN',$b$IF before IS NULL AND (SELECT count(*) FROM app.customer WHERE organization_id=g.organization_id AND name IS NOT NULL)>=500
 THEN RAISE SQLSTATE 'CF409'; END IF;
 IF before IS DISTINCT FROM label THEN$b$),
   ('app.connection_rename_customer(uuid,text)','SET name=label WHERE id=client',
    'SET name=label WHERE id=client AND organization_id=g.organization_id'),
   ('app.connection_add_site(text)',
    $a$app.closure_state(site.id) IS NOT NULL THEN RETURN jsonb_build_object('error','conflict')$a$,
    $b$app.closure_state(site.id) IS NOT NULL THEN RETURN jsonb_build_object('error','conflict','reason','domain_unavailable')$b$),
   ('app.connection_add_site(text)',
    $a$IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict')$a$,
    $b$IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict','reason','site_price')$b$),
   ('jobs.check_entries(uuid,uuid)',
    $a$CASE WHEN o.payer='wallet' THEN o.charged_cents END$a$,
    $b$CASE WHEN o.state='settled' AND jobs.check_granted(c,home,'buy') THEN billing.check_cost(o) END$b$),
   ('jobs.check_entries(uuid,uuid,uuid[],text[],bigint,bigint,boolean,boolean)',
    $a$CASE WHEN o.payer='wallet' THEN o.charged_cents END$a$,
    $b$CASE WHEN o.state='settled' AND jobs.check_granted(c,home,'buy') THEN billing.check_cost(o) END$b$),
   -- A simulated balance has no capture. Keep real supplier invoices in USD and use the
   -- existing row, never another booking. A pending Connect receipt stays unknown.
   ('billing.spending_between(uuid,text,bigint,date)',
    $a$ELSE q.connect END,d.held$a$,
    $b$WHEN NOT d.wallet AND d.ended IS NOT NULL AND d.tool='marketLinks' AND NOT d.direct
       THEN (SELECT billing.check_cost(o) FROM jobs.check_order o
         WHERE o.id=d.id AND o.organization_id=team AND o.kind='links' AND o.payer='operator'
           AND o.simulated AND o.settled_at<=as_of)
     ELSE q.connect END,d.held$b$),
   ('data.save_document(uuid,uuid,text,text,jsonb,integer,text)',
    $a$AND body->>'prompt'=doc::text)
   THEN RETURN 'conflict';$a$,
    $b$AND body->>'prompt'=doc::text)
   THEN RETURN 'prompt_answered';$b$),
   ('data.answer_lab_read(uuid,uuid,jsonb,text)',
    $a$IF mine IS NULL THEN RAISE SQLSTATE 'CF410'$a$,
    $b$IF mine IS NULL AND op='draft' THEN RETURN '"lab_text_missing"'::jsonb; END IF;
   IF mine IS NULL THEN RAISE SQLSTATE 'CF410'$b$),
   ('data.answer_lab_change(uuid,uuid,text,jsonb)',
    $a$IF r.revision IS DISTINCT FROM (v->>'revision')::int OR r.result IS NULL OR NOT jobs.answer_lab_fresh(r)
     OR EXISTS(SELECT FROM jobs.answer_lab WHERE run_id=r.id AND state IN ('queued','running','waiting','unknown')) THEN RAISE SQLSTATE 'CF410'; END IF;$a$,
    $b$IF r.revision IS DISTINCT FROM (v->>'revision')::int THEN RAISE SQLSTATE 'CF410'; END IF;
   IF r.result IS NULL OR NOT jobs.answer_lab_fresh(r)
     OR EXISTS(SELECT FROM jobs.answer_lab WHERE run_id=r.id AND state IN ('queued','running','waiting','unknown'))
   THEN RETURN '"lab_not_ready"'::jsonb; END IF;$b$),
   ('data.task_note(uuid,uuid,text,text,jsonb,integer,uuid)',
    $a$IF r.id IS NULL OR data.open_task(w,r.package_id) IS NOT TRUE THEN RETURN jsonb_build_object('status','conflict')$a$,
    $b$IF r.id IS NULL OR data.open_task(w,r.package_id) IS NOT TRUE THEN RETURN jsonb_build_object('status','claim_required')$b$),
   ('data.task_note(uuid,uuid,text,text,jsonb,integer,uuid)',
    $a$IF step_kind='asked' AND EXISTS(SELECT FROM data.task_progress(w,r.package_id) s WHERE s.waiting)
   THEN RETURN jsonb_build_object('status','conflict')$a$,
    $b$IF step_kind='asked' AND EXISTS(SELECT FROM data.task_progress(w,r.package_id) s WHERE s.waiting)
   THEN RETURN jsonb_build_object('status','question_pending')$b$)
 ) changes(name,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.name::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.name;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

-- A topic belongs to the prompt revision. Creation and combined edits already wrote
-- the document in this transaction. Its time stays: answers use it to prove their wording.
CREATE FUNCTION data.revise_prompt_topic() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=coalesce(NEW.workspace_id,OLD.workspace_id);
BEGIN
 IF TG_OP='UPDATE' AND NEW.topic=OLD.topic THEN RETURN NULL; END IF;
 UPDATE data.document d SET version=d.version+1
 WHERE d.workspace_id=w AND d.id=coalesce(NEW.prompt,OLD.prompt) AND d.kind='prompt'
   AND d.xmin<>pg_current_xact_id()::xid;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION data.revise_prompt_topic() FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER revise_prompt_topic AFTER INSERT OR UPDATE OR DELETE ON data.visibility_topic
 FOR EACH ROW EXECUTE FUNCTION data.revise_prompt_topic();
