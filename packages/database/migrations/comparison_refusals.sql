-- A comparison keeps why a supplier refused, and a failed results page or AI text can be repeated alone.
DO $$
DECLARE edit record; body text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  -- Only the operator of the account that was asked learns about its balance. Through Connect or in
  -- the cloud that account belongs to somebody else.
  ('jobs.comparison_receipt(data.content_comparison,jobs.content_comparison_part)',
    $a$RETURN jsonb_build_object('state',CASE WHEN pending THEN 'unknown' ELSE 'failed' END,'reason','supplier');$a$,
    $b$RETURN jsonb_build_object('state',CASE WHEN pending THEN 'unknown' ELSE 'failed' END,'reason',CASE
      WHEN pending THEN 'supplier'
      -- Google answered and showed nothing. That is a measurement, not a failure of the supplier.
      WHEN d.id IS NOT NULL AND EXISTS(SELECT FROM data.serp_lookup l WHERE l.workspace_id=r.workspace_id AND l.order_id=d.id
        AND l.kind='page' AND l.value IS NULL AND l.compacted_at IS NULL AND l.normalized=r.phrase_key) THEN 'no_results'
      WHEN item->>'refusal'='limit' THEN 'provider_busy'
      WHEN item->>'via'='connect' OR (item->>'maximumCents')::integer>0 THEN 'supplier'
      WHEN item->>'refusal' IN ('balance','access','provider_limit') THEN 'provider_'||replace(item->>'refusal','provider_','')
      WHEN d.plan->>'channel'='selfhost' AND d.progress->>'reason'='balance' THEN 'provider_balance'
      WHEN d.plan->>'channel'='selfhost' AND d.progress->>'reason'='refused' THEN 'provider_access'
      ELSE 'supplier' END);$b$),
  ('jobs.comparison_cleanup()', $a$reason=CASE WHEN receipt->>'state'<>'ready' THEN 'supplier' END$a$,
    $b$reason=CASE WHEN receipt->>'state'<>'ready' THEN coalesce(receipt->>'reason','supplier') END$b$),
  ('jobs.comparison_summary(jobs.comparison_purchase)', $a$'ended',a.ended,'count',count(*),$a$,
    $b$'ended',a.ended,'count',count(*),'reason',max(v->>'reason') FILTER(WHERE v->>'answer' IS NULL),$b$),
  -- The results page brings its overview along. A new text needs nothing else.
  ('jobs.comparison_admit(uuid,uuid,jsonb)', $a$IF a->>'action'='retry' AND NOT EXISTS(SELECT FROM jobs.content_comparison_part p WHERE p.workspace_id=w AND p.organization_id=team
   AND p.comparison_id=r.id AND p.current AND p.operation_id=(a->>'part')::uuid AND p.kind='answer' AND p.state='failed'
   AND EXISTS(SELECT FROM jsonb_array_elements(q->'parts') x WHERE x->>'kind'='answer' AND x->>'provider'=p.provider))
   THEN RAISE SQLSTATE 'CF410'; END IF;$a$,
    $b$IF a->>'action'='retry' THEN
   SELECT * INTO old FROM jobs.content_comparison_part p WHERE p.workspace_id=w AND p.organization_id=team
    AND p.comparison_id=r.id AND p.current AND p.operation_id=(a->>'part')::uuid AND p.state='failed'
    AND p.provider IS DISTINCT FROM 'google_ai_overview';
   IF NOT FOUND OR NOT EXISTS(SELECT FROM jsonb_array_elements(q->'parts') x WHERE x->>'kind'=old.kind
     AND x->>'provider' IS NOT DISTINCT FROM old.provider AND (old.kind<>'text' OR x->>'state'='waiting'))
    THEN RAISE SQLSTATE 'CF410'; END IF;
  END IF;$b$),
  ('jobs.comparison_admit(uuid,uuid,jsonb)', $a$(a->>'action'='own' OR x->>'kind'<>'answer' OR x->>'provider'='google_ai_overview')$a$,
    $b$(a->>'action'='own' OR old.kind='text'
      OR (x->>'kind'='serp' OR x->>'provider'='google_ai_overview')<>(old.kind='serp'))$b$)
 ) changes(routine,marker,replacement) LOOP
  body:=replace(pg_get_functiondef(edit.routine::regprocedure),chr(13),'');
  IF cardinality(string_to_array(body,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
  EXECUTE replace(body,edit.marker,edit.replacement);
 END LOOP;
END $$;
