-- Agent lookups by domain still return order IDs. Full subjects open a visible check.
CREATE OR REPLACE FUNCTION data.running_checks(team uuid,input jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(CASE
   WHEN NOT (input ? 'kind') THEN to_jsonb(c.purchase_id)
   WHEN NOT covered THEN jsonb_build_object('state','conflict','reason','already_running')
   ELSE jsonb_build_object('state','current','running',c.state='running','number',c.number,
     'day',to_char(to_timestamp(c.created_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'))
   END ORDER BY covered DESC,c.number DESC),'[]'::jsonb)
 FROM data.domain_check c
 CROSS JOIN LATERAL (
   SELECT NOT EXISTS (
     SELECT FROM jsonb_array_elements(input#>'{scope,modules}') wanted
     WHERE NOT EXISTS (
       SELECT FROM jsonb_array_elements(c.scope->'modules') held
       WHERE held->>'module'=wanted->>'module'
         AND coalesce((held->>'rows')::integer,1)>=coalesce((wanted->>'rows')::integer,1)
     )
   ) AS covered
 ) parts
 WHERE c.organization_id=team AND c.kind=coalesce(input->>'kind','links')
   AND c.domain IS NOT DISTINCT FROM input->>'domain'
   AND c.purchase_id IS NOT NULL AND data.check_visible(c)
   AND (c.state='running' OR (c.state='complete' AND covered AND input ? 'kind'
     AND input->>'extends' IS NULL AND NOT coalesce((input->>'fresh')::boolean,false)
     AND c.created_at>=(input->>'since')::bigint))
   AND CASE
     WHEN input->>'extends' IS NOT NULL THEN c.kind='links' AND c.number=(input->>'extends')::integer
     WHEN c.kind='prompt' AND input->>'site' IS NOT NULL THEN c.workspace_id=(input->>'site')::uuid
       -- After a website changed its customer, the new one never opens what the former one paid for.
       AND EXISTS (SELECT FROM jobs.check_order paid JOIN app.workspace w ON w.id=c.workspace_id
         WHERE paid.id=c.purchase_id AND paid.customer_id IS NOT DISTINCT FROM w.customer_id)
     ELSE c.workspace_id IS NULL AND c.customer_id IS NOT DISTINCT FROM data.check_client(team,input)
       AND (coalesce(input->>'customer',input->>'site') IS NULL OR c.customer_id IS NOT NULL)
   END
   AND (NOT (input ? 'kind') OR (c.market_key=input->>'market'
     AND c.simulated=(input->>'simulated')::boolean AND c.scope-'modules'=(input->'scope')-'modules'))
$$;

DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   -- The first page fixes the order for every continuation, including later purchases.
   ('jobs.read_check_order(uuid)', $a$'cursor',p.cursor$a$,
    $b$'cursor',p.cursor,'strength',coalesce(p.figures->>'order'='strength',false)$b$),
   -- An extension uses the age of the check even across the end of a month.
   ('data.extend_check(uuid,integer,jsonb,uuid)', $a$data.check_fresh(c.kind,p.module,p.observed_day)$a$,
    $b$data.check_fresh(c.kind,'links',p.observed_day)$b$),
   -- The wallet and offer are locked and the confirmed terms have been checked.
   ('jobs.accept_check(uuid,uuid,integer,integer,text)',
    $a$blocked:=billing.purchase_lock(o.channel,'dataforseo',billing.check_product(o.kind),o.scope_key);$a$,
    $b$IF o.input->>'opened' IS NOT NULL THEN
   SELECT c.number INTO n FROM data.domain_check c WHERE c.organization_id=team
     AND c.id=(o.input->>'opened')::uuid AND data.check_visible(c);
   RETURN jsonb_build_object('state','ok','number',n);
 END IF;
 IF o.extends IS NOT NULL OR NOT coalesce((o.input->>'fresh')::boolean,false) THEN
   made:=data.running_checks(team,o.input||jsonb_build_object('extends',o.extends,'since',o.created_at))->0;
   IF made->>'state'='conflict' THEN RETURN made; END IF;
   n:=(made->>'number')::integer;
   IF n IS NOT NULL THEN
     -- A program needs a new order to complete its purchase.
     IF (jobs.agent_purchase()).id IS NOT NULL THEN
       RETURN jsonb_build_object('state','conflict','reason','already_bought');
     END IF;
     SELECT c.id INTO cid FROM data.domain_check c WHERE c.organization_id=team AND c.number=n AND data.check_visible(c);
     IF cid IS NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
     -- A replay must never buy after the first check finishes or disappears.
     UPDATE jobs.check_order SET input=input||jsonb_build_object('opened',cid)
       WHERE id=o.id AND organization_id=team AND actor=who AND state='quoted';
     RETURN jsonb_build_object('state','ok','number',n);
   END IF;
 END IF;
 blocked:=billing.purchase_lock(o.channel,'dataforseo',billing.check_product(o.kind),o.scope_key);$b$)
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected marker in %',r.signature;
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;
