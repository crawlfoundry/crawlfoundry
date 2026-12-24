-- The keyword window of the domain overview lists rows of saved documents. Its
-- export names exactly those documents. Every fetch behind them has to be
-- readable on this website and released for a download, not the newest one only.
DO $change$
DECLARE r record; definition text;
BEGIN
 definition:=pg_get_functiondef('data.market_export(uuid,jsonb)'::regprocedure);
 FOR r IN SELECT * FROM (VALUES
   ($old$WHEN 'area' THEN 'keywords'$old$,
    $new$WHEN 'area' THEN 'keywords' WHEN 'domainKeywords' THEN 'keywords'$new$),
   ($old$ ELSIF label='area' THEN$old$,
    $new$ ELSIF label='domainKeywords' THEN
   ids:=ARRAY(SELECT DISTINCT value::uuid FROM jsonb_array_elements_text(q->'documents'));
   IF cardinality(ids) NOT BETWEEN 1 AND 400 THEN RETURN false; END IF;
   RETURN (SELECT count(DISTINCT o.document_id)=cardinality(ids) AND bool_and(selfhost_session OR o.source='library'
       OR billing.market_permitted(o.workspace_id,o.document_id,'export',recipient) IS TRUE)
     FROM data.domain_profile p JOIN data.domain_observation o ON o.profile_id=p.id AND o.document_id=ANY(ids)
     JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=p.organization_id AND s.customer_id=p.customer_id
     WHERE p.organization_id=app.config('org')::uuid AND p.customer_id=recipient
       AND o.module IN ('ranked','paid','gap') AND o.erased_at IS NULL AND o.compacted_at IS NULL
       AND data.market_source(w,o)) IS TRUE;
 ELSIF label='area' THEN$new$)
 ) changes(prior,replacement) LOOP
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected market export marker';
   END IF;
   definition:=replace(definition,r.prior,r.replacement);
 END LOOP;
 EXECUTE definition;
END $change$;
