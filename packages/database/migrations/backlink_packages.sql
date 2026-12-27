-- Four lists of single links: the live links of a domain, the lost ones, the strongest link of each
-- referring domain and all links of one referring domain. Each is a module of its own, so none
-- stands in for another when it is read, bought again or compared.
ALTER TABLE data.domain_observation DROP CONSTRAINT domain_observation_bound;
ALTER TABLE data.domain_observation ADD CONSTRAINT domain_observation_bound CHECK (
   kind IN ('domainSnapshot','domainReport','linkReport','marketLinks','targetReport','targetLinkReport')
   AND module IN ('ranked','paid','totals','history','pages','rivals','gap','linkTotals','anchors','referrers',
     'linkPages','linkHistory','linkDays','linkChanges','linkGap','links','lostLinks','bestLinks','sourceLinks',
     'targetKeywords','targetPages','targetReferrers','targetLinks')
   AND length(market_key) BETWEEN 1 AND 120 AND observed_day ~ '^\d{4}-\d{2}-\d{2}$'
   AND source IN ('purchase','library') AND length(label)<=64 AND rows>=0 AND (total IS NULL OR total>=0)
   AND (row_limit IS NULL OR row_limit>=0) AND orders>=0 AND charged_cents>=0
   AND (domains IS NULL OR cardinality(domains) BETWEEN 1 AND 10));

-- The scope is 'one_per_domain' or the referring domain. That domain is the rival of the observation.
CREATE FUNCTION data.link_module(lost jsonb,scope text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN lost='true'::jsonb THEN 'lostLinks' WHEN scope='one_per_domain' THEN 'bestLinks'
   WHEN scope IS NOT NULL THEN 'sourceLinks' ELSE 'links' END
$$;
REVOKE ALL ON FUNCTION data.link_module(jsonb,text) FROM PUBLIC,cf_app,cf_worker;

-- An imported list that names nothing but lost links is no inventory of live ones.
CREATE OR REPLACE FUNCTION data.domain_module(label text,body jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE label
   WHEN 'domainReport' THEN body#>>'{report,type}'
   WHEN 'targetReport' THEN body#>>'{report,type}'
   WHEN 'targetLinkReport' THEN body#>>'{report,type}'
   WHEN 'linkReport' THEN body#>>'{report,type}'
   WHEN 'marketLinks' THEN CASE
     WHEN body ? 'lostOnly' OR body ? 'linkScope' THEN data.link_module(body->'lostOnly',body->>'linkScope')
     WHEN body->>'delivery' IS DISTINCT FROM 'purchase' AND jsonb_array_length(data.domain_items(label,body))>0
       AND NOT EXISTS(SELECT FROM jsonb_array_elements(data.domain_items(label,body)) l
         WHERE jsonb_typeof(l->'lost') IS DISTINCT FROM 'string') THEN 'lostLinks'
     ELSE 'links' END
   WHEN 'domainSnapshot' THEN CASE WHEN body->>'delivery'='purchase' AND body->>'source'='Paid keywords'
     THEN 'paid' ELSE 'ranked' END END
$$;

CREATE OR REPLACE FUNCTION data.domain_feature(module text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN module IN ('linkTotals','anchors','referrers','linkPages','linkHistory','linkDays','linkChanges',
   'linkGap','links','lostLinks','bestLinks','sourceLinks','targetReferrers','targetLinks') THEN 'backlinks' ELSE 'keywords' END
$$;

CREATE OR REPLACE FUNCTION data.domain_orders(w uuid,target text)
RETURNS TABLE(module text,market_key text,rival text,state text,failure text,created_at bigint,accepted_at bigint,
 expires_at bigint,sent_at bigint,settled_at bigint,own boolean,id uuid,charged integer,price integer,cancellable boolean,target_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)),
 x AS (
   SELECT coalesce(o.plan#>>'{report,type}',CASE o.kind WHEN 'marketLinks'
     THEN data.link_module(o.plan->'lost',o.plan->>'linkScope') ELSE 'ranked' END) AS module,
     CASE WHEN o.kind='marketLinks' THEN 'global'
       ELSE data.domain_market('domainSnapshot',jsonb_build_object('market',o.plan#>'{selection,market}')) END AS market_key,
     coalesce(o.plan#>>'{report,rival}',nullif(o.plan->>'linkScope','one_per_domain')) AS rival,o.plan#>'{report,domains}' AS pool,data.target_key(o.plan->'report') AS part,o.state,o.failure,o.created_at,
     o.accepted_at,o.expires_at,o.sent_at,o.settled_at,o.workspace_id,o.id,o.charged,o.price,
     jobs.purchase_cancellable(o.organization_id,o.actor,o.accepted_at,o.sent_at,o.settled_at) AS cancellable
   FROM v JOIN jobs.market_order o ON o.organization_id=v.organization_id AND o.customer_id=v.customer_id
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=v.organization_id AND s.customer_id=v.customer_id
   WHERE o.accepted_at IS NOT NULL AND (o.workspace_id=w
       OR billing.market_permitted(o.workspace_id,o.document_id,'reuse',w)) AND lower(o.plan#>>'{selection,domain}')=lower(target)
     AND o.created_at>extract(epoch FROM statement_timestamp())*1000-30::bigint*86400000
 )
 SELECT DISTINCT ON (x.module,x.market_key,x.rival,x.part) x.module,x.market_key,x.rival,x.state,x.failure,x.created_at,
   x.accepted_at,x.expires_at,x.sent_at,x.settled_at,x.workspace_id=w,
   CASE WHEN x.workspace_id=w THEN x.id END,CASE WHEN x.workspace_id=w THEN x.charged END,
   CASE WHEN x.workspace_id=w THEN x.price END,
   x.workspace_id=w AND x.cancellable,x.part
 FROM x CROSS JOIN v
 WHERE x.pool IS NULL AND CASE WHEN data.domain_feature(x.module)='backlinks' THEN v.links ELSE v.words END
 ORDER BY x.module,x.market_key,x.rival,x.part,x.created_at DESC
$$;

CREATE OR REPLACE FUNCTION jobs.reusable_market(w uuid,terms jsonb) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH q AS (
   SELECT terms->'report' AS report,(terms->>'rows')::integer AS wanted,lower(terms#>>'{selection,domain}') AS target,
     CASE WHEN terms ? 'report' THEN terms#>>'{report,type}'
       WHEN terms#>>'{selection,kind}'='marketLinks' THEN data.link_module(terms->'lost',terms->>'linkScope')
       ELSE 'ranked' END AS module,
     coalesce(terms#>>'{report,rival}',nullif(terms->>'linkScope','one_per_domain')) AS rival,
     data.domain_market('domainSnapshot',jsonb_build_object('market',terms#>'{selection,market}')) AS market,
     CASE WHEN jsonb_typeof(terms#>'{report,domains}')='array'
       THEN ARRAY(SELECT jsonb_array_elements_text(terms#>'{report,domains}')) END AS domains,
     coalesce(terms->'sameDay'='true'::jsonb,false) AS same_day,terms ? 'pricing' AS direct,
     -- The reference day is today, or the end of an earlier requested period.
     least(to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD'),
       coalesce(terms#>>'{selection,to}','9999-12-31')) AS today
 ), k AS (
   SELECT q.*,a.organization_id,a.customer_id,
     data.rank_is_own(data.rank_host('https://'||q.target),data.rank_host('https://'||a.domain))
       OR data.rank_is_own(data.rank_host('https://'||a.domain),data.rank_host('https://'||q.target)) AS own
   FROM q JOIN app.workspace a ON a.id=w
 )
 SELECT o.document_id FROM k
 JOIN data.domain_profile p ON p.organization_id=k.organization_id AND p.customer_id=k.customer_id AND p.domain=k.target
 JOIN data.domain_observation o ON o.profile_id=p.id AND o.module=k.module
 JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=k.organization_id AND s.customer_id=k.customer_id
 JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
 CROSS JOIN LATERAL (
   SELECT CASE WHEN o.delivery IS NULL THEN o.rows ELSE (SELECT sum(x.rows) FROM data.domain_observation x
     WHERE x.workspace_id=o.workspace_id AND x.delivery=o.delivery AND x.module=o.module
       AND x.erased_at IS NULL AND x.compacted_at IS NULL) END AS rows) held
 WHERE o.erased_at IS NULL AND ((o.workspace_id=w AND session_user IN ('cf_worker','cf_migrate')) OR data.market_source(w,o))
   AND o.compacted_at IS NULL AND coalesce(o.page,1)=1
   AND CASE WHEN k.module IN ('links','lostLinks','bestLinks','sourceLinks') THEN (k.direct AND o.market_key='global') OR (NOT k.direct AND o.market_key IN (k.market,'global'))
     WHEN data.domain_feature(k.module)='backlinks' THEN o.market_key='global'
     ELSE o.market_key=k.market END
   AND o.rival IS NOT DISTINCT FROM k.rival
   AND o.domains IS NOT DISTINCT FROM k.domains
   AND o.observed_day<=k.today
   AND CASE WHEN k.same_day THEN o.observed_day=k.today ELSE data.domain_fresh(o.module,k.own,o.observed_day,k.today) END
   -- Enough rows: delivered, complete, or bought with at least the wanted quantity.
   -- A copy of the same day always counts, whatever its rows or partial flag.
   AND (k.same_day OR held.rows>=k.wanted OR (NOT o.partial AND coalesce(o.total,o.rows)<=o.rows)
     OR (o.delivery IS NOT NULL AND held.rows>=o.total)
     OR (k.module IN ('bestLinks','sourceLinks') AND held.rows>=o.total)
     OR (o.row_limit>=k.wanted AND (k.report IS NULL OR NOT o.partial))
     OR (o.target_key IS NOT NULL AND o.row_limit>=k.wanted)
     OR (k.report IS NULL AND o.source='library'))
   AND CASE WHEN k.report IS NOT NULL OR (k.module IN ('links','lostLinks','bestLinks','sourceLinks') AND k.direct) THEN o.source='purchase' AND CASE
       -- A played list never stands in for a bought one, nor the other way round.
       WHEN o.delivery IS NOT NULL THEN o.simulated IS NOT DISTINCT FROM (NOT k.direct)
         AND coalesce(terms->'simulated'='true'::jsonb,false)=(NOT k.direct) AND coalesce(k.report-'type','{}')='{}'
       ELSE EXISTS(SELECT FROM jobs.market_order j WHERE j.workspace_id=o.workspace_id AND j.document_id=o.document_id
         AND j.organization_id=k.organization_id AND j.customer_id=k.customer_id
         AND (j.plan ? 'pricing')=k.direct
         AND (k.report IS NULL OR (j.plan->'report' IS NOT DISTINCT FROM k.report AND j.plan->'simulated'=terms->'simulated'))) END
     ELSE true END
 ORDER BY o.observed_day DESC,(o.workspace_id=w) DESC,o.fetched_at DESC,o.document_id LIMIT 1
$$;

-- What an offer for each of these plans would find saved, so the price of a package agrees with it.
CREATE FUNCTION jobs.reusable_lists(w uuid,plans jsonb) RETURNS TABLE(place integer,document_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.place::integer,jobs.reusable_market(w,x.terms)
 FROM data.domain_visible(w) v CROSS JOIN LATERAL jsonb_array_elements(plans) WITH ORDINALITY AS x(terms,place)
 WHERE v.links AND jsonb_array_length(plans)<=100 AND x.terms#>>'{selection,kind}'='marketLinks'
$$;
REVOKE ALL ON FUNCTION jobs.reusable_lists(uuid,jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.reusable_lists(uuid,jsonb) TO cf_app;

CREATE OR REPLACE FUNCTION jobs.market_link_failures(w uuid,target text) RETURNS TABLE(module text,failure text,at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.module,x.failure,x.created_at FROM (
   SELECT DISTINCT ON (m.module) m.module,o.state,o.failure,o.created_at
   FROM jobs.market_order o CROSS JOIN LATERAL (
     SELECT coalesce(o.plan#>>'{report,type}',data.link_module(o.plan->'lost',o.plan->>'linkScope')) AS module) m
   WHERE o.workspace_id=w AND o.organization_id=app.config('org')::uuid AND o.kind='marketLinks' AND data.target_key(o.plan->'report') IS NULL
     AND o.accepted_at IS NOT NULL AND o.plan#>>'{selection,domain}'=target
     AND o.created_at>extract(epoch FROM statement_timestamp())*1000-30::bigint*86400000
   ORDER BY m.module,o.created_at DESC) x
 WHERE x.state='failed'
$$;

-- Saved lists of nothing but lost links counted as the live inventory until now.
WITH moved AS (
  UPDATE data.domain_observation o SET module='lostLinks'
  FROM data.document d
  WHERE o.kind='marketLinks' AND o.module='links' AND o.source='library' AND o.rows>0
    AND d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
    AND data.domain_module(d.kind,d.body)='lostLinks'
  RETURNING o.profile_id
)
UPDATE data.domain_profile SET stale=true WHERE id IN (SELECT profile_id FROM moved);
