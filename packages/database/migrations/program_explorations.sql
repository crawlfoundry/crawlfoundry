-- One projection for the list and the detail. Old supplier answers have no account proof.
CREATE FUNCTION data.shared_exploration(e data.visibility_exploration) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.explorer_row(e) || CASE WHEN app.channel()='app' THEN '{}'::jsonb
   ELSE hidden || jsonb_build_object('results',(SELECT coalesce(jsonb_agg(CASE
     WHEN billing.visibility_supplied(r->>'provider') THEN r||'{"response":null,"citations":[],"sources":[],"followUps":[],"brands":[],"mentioned":false,"cited":false}'::jsonb
     ELSE r END || hidden ORDER BY i),'[]') FROM jsonb_array_elements(e.results) WITH ORDINALITY x(r,i)))
     || CASE WHEN hidden='{}'::jsonb THEN '{}' ELSE '{"eurPerUsd":null,"priceVersion":null}' END::jsonb END
 FROM (SELECT CASE WHEN app.grant_allows(e.workspace_id,'ai_visibility','buy') THEN '{}'::jsonb
   ELSE '{"maximumCents":null,"chargedCents":null,"actualUsd":null}'::jsonb END AS hidden) costs
$$;
REVOKE ALL ON FUNCTION data.shared_exploration(data.visibility_exploration) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION data.explorations(w uuid,term text,size integer,skip integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH matching AS NOT MATERIALIZED (SELECT e FROM data.visibility_exploration e
   JOIN app.workspace s ON s.id=e.workspace_id AND s.organization_id=e.organization_id AND s.customer_id=e.customer_id
   WHERE e.workspace_id=w AND s.organization_id=app.config('org')::uuid
   AND (term='' OR strpos(lower((e.prompt_text) COLLATE pg_catalog.pg_unicode_fast),lower((term) COLLATE pg_catalog.pg_unicode_fast))>0 OR strpos(lower((e.brand) COLLATE pg_catalog.pg_unicode_fast),lower((term) COLLATE pg_catalog.pg_unicode_fast))>0))
 SELECT jsonb_build_object('total',(SELECT count(*) FROM matching),'items',coalesce((
   SELECT jsonb_agg(data.shared_exploration(e) ORDER BY (e).created_at DESC,(e).id DESC)
   FROM (SELECT e FROM matching ORDER BY (e).created_at DESC,(e).id DESC LIMIT least(size,20) OFFSET greatest(skip,0)) page),'[]'::jsonb))
 WHERE session_user='cf_app' AND app.ready() AND w=app.module_site('visibility',false)
   AND (app.channel()='app' OR app.grant_allows(w,'ai_visibility','read'))
$$;

CREATE OR REPLACE FUNCTION data.explorer_item(w uuid,eid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.shared_exploration(e)
 FROM data.visibility_exploration e
 JOIN app.workspace s ON s.id=e.workspace_id AND s.organization_id=e.organization_id
   AND s.customer_id=e.customer_id
 WHERE e.workspace_id=w AND e.id=eid AND session_user='cf_app' AND app.ready()
   AND (app.channel()='app' OR (app.channel() IN ('api','mcp') AND app.grant_allows(w,'ai_visibility','read')))
   AND w=app.module_site('visibility',false) AND s.organization_id=app.config('org')::uuid
$$;

-- A buyer can check the receipt without receiving the answer.
CREATE FUNCTION data.exploration_state(w uuid,eid uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT e.state FROM data.visibility_exploration e
 JOIN app.workspace s ON s.id=e.workspace_id AND s.organization_id=e.organization_id AND s.customer_id=e.customer_id
 WHERE e.workspace_id=w AND e.id=eid AND session_user='cf_app' AND app.ready()
   AND s.organization_id=app.config('org')::uuid AND w=app.module_site('visibility',false)
   AND app.preferences(w)->>'canBuy'='true' AND app.grant_allows(w,'ai_visibility','buy')
$$;
REVOKE ALL ON FUNCTION data.exploration_state(uuid,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.exploration_state(uuid,uuid) TO cf_app;

DO $changes$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
   ('jobs.agent_approvals(uuid,integer)',$a$x.kind<>'local.schedule'$a$,
    $c$x.kind NOT IN ('local.schedule','ai_visibility.exploration')$c$),
   -- The accepted preview binds this question, selection and both kinds of reservation.
   ('jobs.note_agent_order()',$a$IF origin='check' THEN$a$,
    $c$IF TG_TABLE_NAME='visibility_exploration' THEN
   IF o.kind<>'ai_visibility.exploration' OR NEW.organization_id IS DISTINCT FROM o.organization_id
      OR NEW.customer_id IS DISTINCT FROM o.customer_id
      OR NEW.request IS DISTINCT FROM (o.terms#>>'{order,approval,request}')::uuid
      OR (o.terms#>>'{order,approval,expiresAt}')::bigint<=floor(extract(epoch FROM clock_timestamp())*1000)
      OR (NEW.prompt_text,NEW.brand,NEW.market,NEW.language,NEW.maximum_cents)
         IS DISTINCT FROM (o.input->>'text',o.input->>'brand',o.input->>'market',o.input->>'language',(o.terms#>>'{order,maximumCents}')::integer)
      OR NEW.maximum_cents+(o.terms#>>'{order,approval,externalMaximumCents}')::bigint IS DISTINCT FROM o.maximum_cents
      OR (SELECT jsonb_agg(p->>'provider' ORDER BY i)=o.input->'providers'
        AND jsonb_agg(p->>'profile' ORDER BY i)=o.terms#>'{order,profiles}'
        AND bool_and(NOT billing.visibility_supplied(p->>'provider'))
        AND NEW.maximum_cents+coalesce(sum((p->>'externalMaximumCents')::bigint),0)=o.maximum_cents
        FROM jsonb_array_elements(NEW.providers) WITH ORDINALITY x(p,i)) IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 END IF;
 IF origin='check' THEN$c$),
   -- Every model rechecks the grant and the same mandate, also after the sent marker.
   ('jobs.agent_order_stop(text,uuid)',$a$IF m.id IS NULL OR m.ended_at$a$,
    $c$IF o.kind='ai_visibility.exploration' AND m.id IS DISTINCT FROM o.mandate_id THEN RETURN 'budget'; END IF;
   IF m.id IS NULL OR m.ended_at$c$),
   ('data.continue_exploration(uuid,uuid)',$a$AND e.state='running'$a$,
    $c$AND jobs.agent_order_stop('visibility',e.id) IS NULL AND e.state='running'$c$),
   ('data.exploration_receipt(uuid,uuid)',$a$AND e.state='unresolved'$a$,
    $c$AND s.organization_id=app.config('org')::uuid
    AND (app.channel()='app' OR app.grant_allows(w,'ai_visibility','buy')) AND e.state='unresolved'$c$)
 ) AS v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(change.routine::regprocedure);
   IF cardinality(string_to_array(source,change.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',change.routine; END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $changes$;
