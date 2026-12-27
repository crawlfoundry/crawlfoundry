-- Store the local comparisons with the send boundary, never the pages or the prompt.
CREATE FUNCTION jobs.dispatch_connect_knowledge(ref uuid,gen uuid,w uuid,team uuid,detail jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE
    THEN RAISE insufficient_privilege; END IF;
 IF NOT jobs.check_knowledge(ref,gen,w,team,true) THEN RETURN false; END IF;
 UPDATE billing.connect_order o SET text_intent=jsonb_set(o.text_intent,'{dispatch}',detail)
 FROM jobs.knowledge_analysis a
 WHERE o.id=ref AND o.organization_id=team AND o.source='text' AND o.state='open'
   AND a.id=ref AND a.workspace_id=w AND a.organization_id=team AND a.generation=gen AND a.sent
   AND a.epoch=app.config('epoch')::uuid AND o.grant_id=(a.plan#>>'{connect,grantId}')::uuid
   AND jsonb_typeof(detail->'fingerprints')='object' AND detail->'fingerprints'<>'{}'::jsonb
   AND NOT EXISTS(SELECT FROM jsonb_object_keys(detail->'fingerprints') p(path)
      WHERE NOT EXISTS(SELECT FROM jsonb_array_elements_text(a.plan->'paths') WITH ORDINALITY t(path,n)
       WHERE t.path=p.path AND t.n BETWEEN a.processed+1 AND a.processed+10));
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN true;
END $$;

CREATE FUNCTION jobs.collect_connect_knowledge(ref uuid,gen uuid,w uuid,team uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.knowledge_analysis a
   WHERE session_user='cf_app' AND app.config('credential') IS NULL
     AND a.id=ref AND a.generation=gen AND a.workspace_id=w AND a.organization_id=team
     AND a.sent AND a.plan ? 'connect' AND a.lease_until>billing.now_ms()
     AND jobs.knowledge_allowed(a))
$$;

-- The caller may close the sale only after the terminal result has committed.
CREATE FUNCTION jobs.finish_connect_knowledge(ref uuid,gen uuid,w uuid,team uuid,batch jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE
    THEN RAISE insufficient_privilege; END IF;
 PERFORM jobs.finish_knowledge(ref,gen,w,team,batch);
 RETURN EXISTS(SELECT FROM jobs.company_brief b JOIN jobs.knowledge_analysis a ON a.id=b.id
   WHERE b.id=ref AND b.organization_id=team AND b.workspace_id=w AND b.source='analysis'
     AND a.workspace_id=w AND a.organization_id=team AND a.epoch=app.config('epoch')::uuid
     AND a.plan ? 'connect' AND b.result IS NOT NULL AND b.settled_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION jobs.dispatch_connect_knowledge(uuid,uuid,uuid,uuid,jsonb),
 jobs.collect_connect_knowledge(uuid,uuid,uuid,uuid),
 jobs.finish_connect_knowledge(uuid,uuid,uuid,uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.dispatch_connect_knowledge(uuid,uuid,uuid,uuid,jsonb),
 jobs.collect_connect_knowledge(uuid,uuid,uuid,uuid),
 jobs.finish_connect_knowledge(uuid,uuid,uuid,uuid,jsonb) TO cf_app;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  -- The analysis preview itself binds the buyer, selection, model, link and ceiling.
  ('jobs.reserve_connect_text(uuid,uuid,text,integer,jsonb,bigint)',
   $a$origin IN ('stored','document','address','review')$a$,
   $b$origin IN ('stored','document','address','review','analysis')$b$),
  ('jobs.reserve_connect_text(uuid,uuid,text,integer,jsonb,bigint)',
   $a$AND (origin='review' OR (binding->>'language'$a$,
   $b$AND (origin<>'analysis' OR EXISTS(
     SELECT FROM jobs.knowledge_analysis a WHERE a.id=ref AND a.workspace_id=w AND a.organization_id=team
       AND a.state='preview' AND a.expires_at>billing.now_ms() AND a.epoch=app.config('epoch')::uuid
       AND a.buyer_hash=app.session_digest() AND a.stamp=app.config('stamp')
       AND a.plan->>'payer'='wallet' AND (a.plan->>'maximumCents')::integer=cents
       AND a.plan#>>'{price,route,storage}'='none' AND a.plan#>>'{price,model}'=binding->>'model'
       AND a.plan->>'binding'=binding->>'priceHash' AND a.plan#>'{connect,usd}'=binding->'usd'
       AND a.plan#>'{connect,grantId}'=terms->'grantId' AND a.plan#>'{connect,payer}'=terms->'payer'
       AND a.plan#>'{connect,priceVersion}'=terms->'priceVersion'
       AND a.plan#>'{connect,revision}'=terms->'revision' AND a.plan#>'{connect,rulesRevision}'=terms#>'{rules,revision}'))
    AND (origin IN ('review','analysis') OR (binding->>'language'$b$),
  -- The open order must be able to release its holds after erasure of the website.
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
   $a$answer:='balance';$a$,
   $b$IF origin='analysis' AND binding->>'channel'='connect' THEN
     UPDATE billing.connect_order SET text_intent=text_intent||jsonb_build_object('analysis',held)
       WHERE id=ref AND organization_id=team AND source='text' AND state='open';
     IF NOT FOUND THEN RAISE check_violation; END IF;
   END IF;
   answer:='balance';$b$),
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
   $a$IF origin<>'review' AND EXISTS(SELECT FROM jobs.company_brief x JOIN billing.connect_order$a$,
   $b$IF origin NOT IN ('review','analysis') AND EXISTS(SELECT FROM jobs.company_brief x JOIN billing.connect_order$b$),
  -- Only a new purchase needs an unexpired preview. A group still needs a live link and price.
  ('jobs.connect_text_current(uuid)',
   $a$WHERE session_user='cf_app' AND b.id=ref$a$,
   $b$WHERE (session_user='cf_app' OR (session_user='cf_worker' AND b.source='analysis')) AND b.id=ref$b$),
  ('jobs.connect_text_current(uuid)',
   $a$AND billing.now_ms()<(o.text_intent->>'expiresAt')::bigint$a$,
   $b$AND (b.source='analysis' OR billing.now_ms()<(o.text_intent->>'expiresAt')::bigint)$b$),
  ('jobs.knowledge_allowed(jobs.knowledge_analysis)',
   $a$AND app.agent_model_open(s.organization_id,a.plan#>>'{price,model}')
     AND jobs.company_brief_current(a.id)$a$,
   $b$AND CASE WHEN a.plan ? 'connect' THEN
       a.plan#>>'{price,route,storage}'='none' AND (a.sent OR jobs.connect_text_current(a.id))
     ELSE app.agent_model_open(s.organization_id,a.plan#>>'{price,model}') AND jobs.company_brief_current(a.id) END$b$),
  ('jobs.next_knowledge()',
   $a$AND t.n BETWEEN a.processed+1 AND a.processed+10),'[]'));$a$,
   $b$AND t.n BETWEEN a.processed+1 AND a.processed+10),'[]'))
   || CASE WHEN a.sent AND a.plan ? 'connect' AND a.epoch=app.config('epoch')::uuid
     THEN coalesce((SELECT jsonb_build_object('dispatch',o.text_intent->'dispatch')
       FROM billing.connect_order o WHERE o.id=a.id AND o.organization_id=a.organization_id
         AND o.grant_id=(a.plan#>>'{connect,grantId}')::uuid AND o.source='text' AND o.state='open'
         AND o.text_intent ? 'dispatch'),'{}'::jsonb) ELSE '{}'::jsonb END;$b$),
  -- A full group commits before another lease is available. The signed close supplies the cents.
  ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',
   $a$IF ending<>'queued' THEN PERFORM jobs.settle_knowledge(a,ending,NOT unknown); END IF;$a$,
   $b$IF a.plan ? 'connect' THEN
   UPDATE billing.connect_order SET text_intent=text_intent-'dispatch'
    WHERE id=ref AND organization_id=team AND source='text' AND state='open';
   IF ending<>'queued' THEN
     UPDATE jobs.company_brief SET result=CASE WHEN jsonb_array_length(a.receipts)>0 THEN 'ready'
       WHEN ending='failed' THEN 'failed' ELSE 'little' END
      WHERE id=ref AND workspace_id=w AND organization_id=team AND source='analysis' AND settled_at IS NULL;
   END IF;
 ELSIF ending<>'queued' THEN PERFORM jobs.settle_knowledge(a,ending,NOT unknown); END IF;$b$),
  ('billing.connect_orders_due()',
   $a$CASE WHEN o.source='text' THEN jsonb_build_object('text',(SELECT CASE$a$,
   $b$CASE WHEN o.source='text' AND o.text_intent ? 'analysis' THEN '{"text":"saved"}'::jsonb
    WHEN o.source='text' THEN jsonb_build_object('text',(SELECT CASE$b$),
  ('billing.connect_orders_due()',
   $a$WHEN 'text' THEN NOT EXISTS(SELECT FROM jobs.company_brief b WHERE b.id=o.id AND b.organization_id=o.organization_id
      AND b.source<>'analysis' AND (b.result IS NOT NULL OR o.accepted_at<=billing.now_ms()-600000))$a$,
   $b$WHEN 'text' THEN CASE WHEN o.text_intent ? 'analysis' THEN
     EXISTS(SELECT FROM jobs.company_brief b WHERE b.id=o.id AND b.organization_id=o.organization_id AND b.result IS NULL)
     ELSE NOT EXISTS(SELECT FROM jobs.company_brief b WHERE b.id=o.id AND b.organization_id=o.organization_id
      AND b.source<>'analysis' AND (b.result IS NOT NULL OR o.accepted_at<=billing.now_ms()-600000)) END$b$),
  ('jobs.settle_company_brief(uuid,text,integer,integer,numeric)',
   $a$SELECT * INTO b FROM jobs.company_brief x WHERE x.id=ref AND x.settled_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;$a$,
   $b$SELECT * INTO b FROM jobs.company_brief x WHERE x.id=ref AND x.settled_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN
   SELECT o.organization_id,o.maximum,o.text_intent->'analysis','failed'
    INTO b.organization_id,b.maximum_cents,b.holds,b.result
    FROM billing.connect_order o WHERE o.id=ref AND o.source='text' AND o.state<>'open'
      AND o.text_intent ? 'analysis' AND o.charged=cents
      AND NOT EXISTS(SELECT FROM jobs.company_brief x WHERE x.id=ref);
   IF NOT FOUND THEN RETURN; END IF;
 END IF;$b$),
  ('billing.connect_order_close(uuid,uuid,integer,text,bigint)',
   $a$PERFORM jobs.settle_company_brief(oid,'failed',cents,cents,NULL);$a$,
   $b$PERFORM jobs.settle_company_brief(oid,'failed',cents,cents,NULL);
   IF o.text_intent ? 'analysis' THEN
     UPDATE jobs.knowledge_analysis SET paid=jsonb_build_object('chargedCents',cents,'supplierCents',cents,'usd',NULL)
      WHERE id=oid AND organization_id=o.organization_id AND plan#>>'{connect,grantId}'=o.grant_id::text;
   END IF;$b$),
  ('jobs.close_company_briefs()',
   $a$UPDATE jobs.company_brief SET result=coalesce(result,'failed') WHERE id=ref AND settled_at IS NULL;$a$,
   $b$UPDATE jobs.knowledge_analysis SET state='failed',reason='interrupted',
       generation=NULL,lease_until=NULL,fetching=false,sent=false
       WHERE id=ref AND epoch<>app.config('epoch')::uuid AND state IN ('queued','running','cancelling');
     UPDATE jobs.company_brief SET result=coalesce(result,'failed') WHERE id=ref AND settled_at IS NULL;$b$),
  -- An installation cannot use a cheap first part to buy an unbounded series.
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
   $a$p_path='text/knowledge' AND NOT EXISTS$a$,
   $b$p_path='text/knowledge' AND part BETWEEN 1 AND 10 AND NOT EXISTS$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
