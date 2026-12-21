-- A zero workspace charge says nothing about an installation operator's invoice.
-- Re-open only verifiable legacy errors. Already settled workspace counters are
-- left intact: visibility_settle_budget only consumes unsettled holds.
UPDATE data.visibility_run r SET failure='unresolved',actual_usd=NULL,charged_cents=NULL
FROM app.provider_usage u
WHERE r.id=u.id AND r.sent_at IS NOT NULL AND r.maximum_cents=0 AND r.actual_usd='0'
 AND r.failure IN ('interrupted','unavailable','invalid','revoked')
 AND r.provider<>'local' AND u.cost_cents IS NULL
 AND u.kind=CASE WHEN billing.visibility_market(r.provider) THEN 'dataforseo' ELSE r.provider END;

CREATE INDEX visibility_run_admission ON data.visibility_run(workspace_id,prompt,provider)
 WHERE finished_at IS NULL OR failure='unresolved';
CREATE INDEX visibility_exploration_admission ON data.visibility_exploration(workspace_id)
 WHERE finished_at IS NULL OR state='unresolved';

CREATE FUNCTION data.visibility_pending(w uuid,p uuid,source text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.visibility_run r
   WHERE r.workspace_id=w AND r.prompt=p AND r.provider=source
     AND (r.finished_at IS NULL OR r.failure='unresolved'))
$$;

-- lock_visibility already holds the workspace row until commit. Compare
-- overlapping provider sets before any budget or schedule mutation.
-- The brand labels the analysis. It does not change the supplier's query.
CREATE FUNCTION data.exploration_pending(w uuid,question text,mkt text,lang text,selection_json jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
   SELECT FROM data.visibility_exploration e
   WHERE e.workspace_id=w AND (e.finished_at IS NULL OR e.state='unresolved')
    AND lower(btrim(regexp_replace(e.prompt_text,'[[:space:]]+',' ','g')))=
        lower(btrim(regexp_replace(question,'[[:space:]]+',' ','g')))
    AND e.market=mkt AND e.language=lang
    AND EXISTS(SELECT FROM jsonb_array_elements(e.providers) old
        JOIN jsonb_array_elements(selection_json) proposed ON old->>'provider'=proposed->>'provider')
 )
$$;

CREATE FUNCTION data.continue_exploration(w uuid,eid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.ready() AND w=app.module_site('visibility',true)
  AND app.preferences(w)->>'canManage'='true' AND EXISTS(
    SELECT FROM data.visibility_exploration e JOIN app.workspace s ON s.id=e.workspace_id
    WHERE e.workspace_id=w AND e.id=eid AND e.actor=app.config('actor')
      AND e.organization_id=s.organization_id AND e.customer_id=s.customer_id
      AND e.created_at>extract(epoch FROM statement_timestamp())*1000-120000
      AND e.state='running' AND e.sent_at IS NOT NULL AND e.finished_at IS NULL)
$$;
REVOKE ALL ON FUNCTION data.continue_exploration(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.continue_exploration(uuid,uuid) TO cf_app;

-- Keep the existing admission, wallet and role checks in one place. Each
-- replacement must match the installed definition once, including upgrades
-- from the compact schema. Replace both the offer and the returned ticket.
DO $$
DECLARE change record; definition text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
   ('data.take_visibility'::regproc,
    $old$AND v.authority=data.visibility_authority$old$,
    $new$AND (v.provider='local' OR NOT data.visibility_pending(v.workspace_id,v.prompt,v.provider))
     AND v.authority=data.visibility_authority$new$),
   ('data.take_visibility'::regproc,
    $old$IF EXISTS(SELECT FROM data.visibility_run WHERE workspace_id=w AND prompt=p AND provider=provider_name
     AND started_at>at_ms-120000 AND finished_at IS NULL)$old$,
    $new$IF data.visibility_pending(w,p,provider_name)$new$),
   ('data.take_visibility'::regproc,
    $old$IF (prior.prompt,prior.actor,$old$,
    $new$IF (prior.eur_per_usd,prior.external_usd) IS DISTINCT FROM (eur_usd,ext_usd)
       OR (prior.price_version IS NOT NULL AND prior.price_version IS DISTINCT FROM ver)
       OR (prior.prompt,prior.actor,$new$),
   ('data.take_visibility'::regproc,
    $old$max_cents,CASE WHEN max_cents>0 THEN ver END,eur_usd,ext_usd$old$,
    $new$max_cents,ver,eur_usd,ext_usd$new$),
   ('data.take_visibility'::regproc,
    $old$'priceVersion',CASE WHEN max_cents>0 THEN ver END$old$,
    $new$'priceVersion',ver$new$),
   ('data.start_exploration'::regproc,
    $old$IF (prior.prompt_text,prior.brand,$old$,
    $new$IF (prior.actor,prior.organization_id,prior.customer_id,prior.eur_per_usd)
       IS DISTINCT FROM (subject,team,customer,eur_usd)
     OR (prior.price_version IS NOT NULL AND prior.price_version IS DISTINCT FROM ver)
     OR (prior.prompt_text,prior.brand,$new$),
   ('data.start_exploration'::regproc,
    $old$IF max_cents>0 THEN$old$,
    $new$IF jsonb_array_length(selection_json)<>(SELECT count(DISTINCT item->>'provider') FROM jsonb_array_elements(selection_json) item)
   OR data.exploration_pending(w,prompt_text,mkt,lang,selection_json)
   THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF max_cents>0 THEN$new$),
   ('data.start_exploration'::regproc,
    $old$selection_json,max_cents,CASE WHEN max_cents>0 THEN ver END,eur_usd$old$,
    $new$selection_json,max_cents,ver,eur_usd$new$),
   ('data.finish_active_visibility'::regproc,
    $old$IF r.maximum_cents=0 OR r.sent_at IS NULL OR confirmed_unbilled THEN$old$,
    $new$IF r.provider='local' OR r.sent_at IS NULL OR confirmed_unbilled THEN$new$)
 ) edits(target,needle,replacement)
 LOOP
   definition:=pg_get_functiondef(change.target);
   IF array_length(string_to_array(definition,change.needle),1) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'unexpected definition of %',change.target;
   END IF;
   EXECUTE replace(definition,change.needle,change.replacement);
 END LOOP;
END $$;

-- An Explorer holds the whole wallet reservation while individual provider
-- receipts arrive. Only advance unresolved lines, preserving prior evidence.
CREATE OR REPLACE FUNCTION data.reconcile_exploration(
  w uuid,eid uuid,final_state text,results_json jsonb,charged integer,act_usd text,receipt_json jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e data.visibility_exploration; at_ms bigint; capture_cents integer;
BEGIN
 PERFORM data.lock_visibility(w,app.config('actor'),false);
 IF final_state NOT IN ('completed','partial','failed','unresolved') THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO e FROM data.visibility_exploration WHERE id=eid AND workspace_id=w AND state='unresolved' FOR UPDATE;
 IF NOT FOUND OR e.sent_at IS NULL THEN RETURN false; END IF;
 IF jsonb_array_length(results_json) IS DISTINCT FROM jsonb_array_length(e.results)
  OR (final_state='unresolved') IS DISTINCT FROM (results_json @> '[{"state":"unresolved"}]'::jsonb)
  OR (final_state='unresolved' AND (charged IS NOT NULL OR act_usd IS NOT NULL OR results_json=e.results))
  OR EXISTS(
   SELECT FROM jsonb_array_elements(e.results) WITH ORDINALITY AS prev(line,pos)
   JOIN jsonb_array_elements(results_json) WITH ORDINALITY AS next(line,pos) USING(pos)
   WHERE prev.line->>'provider' IS DISTINCT FROM next.line->>'provider'
    OR prev.line->'maximumCents' IS DISTINCT FROM next.line->'maximumCents'
    OR (prev.line->>'state'<>'unresolved' AND (
      prev.line<>next.line OR EXISTS(
       SELECT FROM jsonb_array_elements(e.receipt->'items') proof
       WHERE proof->>'provider'=prev.line->>'provider'
        AND NOT EXISTS(SELECT FROM jsonb_array_elements(receipt_json->'items') replacement WHERE replacement=proof)
      )))
  ) THEN RETURN false; END IF;
 IF final_state<>'unresolved' THEN
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   capture_cents:=CASE WHEN e.maximum_cents=0 THEN 0 ELSE least(e.maximum_cents,greatest(0,coalesce(charged,e.maximum_cents))) END;
   PERFORM billing.visibility_settle_budget(e.id,true,e.organization_id,e.maximum_cents,capture_cents,true,at_ms);
 END IF;
 UPDATE data.visibility_exploration SET state=final_state,results=results_json,charged_cents=capture_cents,
   actual_usd=act_usd,receipt=receipt_json WHERE id=e.id;
 PERFORM app.changed(w);
 RETURN true;
END $$;

-- Match deterministicUuid([explorationId, provider]) in the sender. The
-- caller's receipt must never select the operator reservation being settled.
CREATE FUNCTION data.exploration_reference(eid uuid,provider text) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(substring(set_byte(set_byte(bytes,6,(get_byte(bytes,6)&15)|64),
   8,(get_byte(bytes,8)&63)|128) FROM 1 FOR 16),'hex')::uuid
 FROM (SELECT sha256(convert_to('['||to_json(eid)::text||','||to_json(provider)::text||']','UTF8')) bytes) hash
$$;

CREATE FUNCTION data.settle_visibility_operator(ref uuid,source text,proof jsonb,billable boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE cost integer; supplier text:=CASE WHEN billing.visibility_market(source) THEN 'dataforseo' ELSE source END;
BEGIN
 IF proof->'settlesWithResult' IS DISTINCT FROM 'true'::jsonb THEN
   IF EXISTS(SELECT FROM app.provider_usage WHERE id=ref AND cost_cents IS NULL)
     THEN RAISE check_violation; END IF;
   RETURN;
 END IF;
 IF proof->>'payer' IS DISTINCT FROM 'operator' OR proof->>'provider' IS DISTINCT FROM source
   OR proof->>'requestId' IS DISTINCT FROM ref::text OR jsonb_typeof(proof->'costCents') IS DISTINCT FROM 'number'
   THEN RAISE check_violation; END IF;
 cost:=(proof->>'costCents')::integer;
 IF cost<0 OR (cost>0 AND NOT billable) THEN RAISE check_violation; END IF;
 PERFORM FROM app.provider_usage WHERE id=ref AND kind=supplier AND maximum_cents>=cost FOR UPDATE;
 IF NOT FOUND THEN RAISE check_violation; END IF;
 IF NOT app.settle_provider_usage(ref,cost)
    AND NOT EXISTS(SELECT FROM app.provider_usage WHERE id=ref AND cost_cents=cost)
   THEN RAISE check_violation; END IF;
END $$;

-- These run in the same transaction as the answer, wallet and receipt,
-- including the late-result and recovery paths. No new settlement RPC.
CREATE FUNCTION data.close_visibility_usage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE line jsonb; proof jsonb; ref uuid;
BEGIN
 IF TG_TABLE_NAME='visibility_run' THEN
   IF NEW.provider<>'local' AND NEW.failure IS DISTINCT FROM 'unresolved' THEN
     PERFORM data.settle_visibility_operator(NEW.id,NEW.provider,NEW.receipt,
       NEW.failure IS NULL OR NEW.failure='revoked');
   END IF;
 ELSE
   -- Check the first callback as well as late or recovered receipts. A
   -- missing result must not close the selection while its hold stays open.
   IF jsonb_array_length(NEW.results) IS DISTINCT FROM jsonb_array_length(NEW.providers)
     OR (NEW.state='unresolved') IS DISTINCT FROM (NEW.results @> '[{"state":"unresolved"}]'::jsonb)
     OR EXISTS(
       SELECT FROM jsonb_array_elements(NEW.providers) WITH ORDINALITY AS picked(item,pos)
       JOIN jsonb_array_elements(NEW.results) WITH ORDINALITY AS actual(item,pos) USING(pos)
       WHERE picked.item->>'provider' IS DISTINCT FROM actual.item->>'provider'
         OR picked.item->'maximumCents' IS DISTINCT FROM actual.item->'maximumCents'
         OR coalesce(actual.item->>'state','') NOT IN ('completed','unavailable','invalid','failed','unresolved')
     ) THEN RAISE check_violation; END IF;
   FOR line IN SELECT * FROM jsonb_array_elements(NEW.results) LOOP
     IF line->>'state'='unresolved' OR line->>'provider'='local' THEN CONTINUE; END IF;
     ref:=data.exploration_reference(NEW.id,line->>'provider');
     proof:=(SELECT item FROM jsonb_array_elements(NEW.receipt->'items') item
       WHERE item->>'provider'=line->>'provider');
     IF proof->'settlesWithResult'='true'::jsonb AND proof->>'subRequestId' IS DISTINCT FROM ref::text
       THEN RAISE check_violation; END IF;
     PERFORM data.settle_visibility_operator(ref,line->>'provider',proof,line->>'state'='completed');
   END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER settle_visibility_run AFTER UPDATE OF finished_at,receipt ON data.visibility_run
 FOR EACH ROW WHEN (NEW.sent_at IS NOT NULL AND NEW.finished_at IS NOT NULL)
 EXECUTE FUNCTION data.close_visibility_usage();
CREATE TRIGGER settle_visibility_exploration AFTER UPDATE OF finished_at,receipt ON data.visibility_exploration
 FOR EACH ROW WHEN (NEW.sent_at IS NOT NULL AND NEW.finished_at IS NOT NULL)
 EXECUTE FUNCTION data.close_visibility_usage();

REVOKE ALL ON FUNCTION data.visibility_pending(uuid,uuid,text),
 data.exploration_pending(uuid,text,text,text,jsonb),data.exploration_reference(uuid,text),
 data.settle_visibility_operator(uuid,text,jsonb,boolean),data.close_visibility_usage()
 FROM PUBLIC,cf_app,cf_worker;
