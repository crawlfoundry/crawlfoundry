-- Clear states for the domain overview (19 Dec 2026, docs/domain-profile.md).
-- 1. The account check names why it refused a purchase instead of 'unfunded'.
-- 2. A refresh on the same day returns that day's copy whatever its rows, so a
--    partial list bought in the morning is never bought again in the afternoon.
-- 3. The newest order per module of a domain for the module states.
-- 4. One sorted and filtered page of a merged list.

ALTER TABLE jobs.market_order DROP CONSTRAINT market_failure;
ALTER TABLE jobs.market_order ADD CONSTRAINT market_failure CHECK (failure IS NULL OR (state='failed' AND failure IN
  ('unfunded','rejected','unreadable','oversized','late','tariff','balance','rates','account','busy')));

CREATE OR REPLACE FUNCTION jobs.reusable_market(w uuid,terms jsonb) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH q AS (
   SELECT terms->'report' AS report,(terms->>'rows')::integer AS wanted,lower(terms#>>'{selection,domain}') AS target,
     CASE WHEN terms ? 'report' THEN terms#>>'{report,type}'
       WHEN terms#>>'{selection,kind}'='marketLinks' THEN 'links' ELSE 'ranked' END AS module,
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
 WHERE o.erased_at IS NULL AND o.compacted_at IS NULL
   AND CASE WHEN k.module='links' THEN (k.direct AND o.market_key='global') OR (NOT k.direct AND o.market_key IN (k.market,'global'))
     WHEN data.domain_feature(k.module)='backlinks' THEN o.market_key='global'
     ELSE o.market_key=k.market END
   AND o.rival IS NOT DISTINCT FROM k.report->>'rival'
   AND o.domains IS NOT DISTINCT FROM k.domains
   AND o.observed_day<=k.today
   AND CASE WHEN k.same_day THEN o.observed_day=k.today ELSE data.domain_fresh(o.module,k.own,o.observed_day,k.today) END
   -- Enough rows: delivered, complete, or bought with at least the wanted quantity.
   -- A copy of the same day always counts, whatever its rows or partial flag.
   AND (k.same_day OR o.rows>=k.wanted OR (NOT o.partial AND coalesce(o.total,o.rows)<=o.rows)
     OR (o.row_limit>=k.wanted AND (k.report IS NULL OR NOT o.partial))
     OR (k.report IS NULL AND o.source='library'))
   AND CASE WHEN k.report IS NOT NULL OR (k.module='links' AND k.direct) THEN o.source='purchase' AND EXISTS(
       SELECT FROM jobs.market_order j WHERE j.workspace_id=o.workspace_id AND j.document_id=o.document_id
         AND j.organization_id=k.organization_id AND j.customer_id=k.customer_id
         AND (j.plan ? 'pricing')=k.direct
         AND (k.report IS NULL OR (j.plan->'report' IS NOT DISTINCT FROM k.report AND j.plan->'simulated'=terms->'simulated')))
     ELSE true END
 ORDER BY o.observed_day DESC,(o.workspace_id=w) DESC,o.fetched_at DESC,o.document_id LIMIT 1
$$;


-- The newest accepted order per module, market and rival of a domain from every
-- website of the customer in the last 30 days. Pool filters are separate modules
-- and stay out. Only for websites that may read the module.
CREATE FUNCTION data.domain_orders(w uuid,target text)
RETURNS TABLE(module text,market_key text,rival text,state text,failure text,created_at bigint,accepted_at bigint,
 expires_at bigint,sent_at bigint,settled_at bigint,own boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)),
 x AS (
   SELECT coalesce(o.plan#>>'{report,type}',CASE o.kind WHEN 'marketLinks' THEN 'links' ELSE 'ranked' END) AS module,
     CASE WHEN o.kind='marketLinks' THEN 'global'
       ELSE data.domain_market('domainSnapshot',jsonb_build_object('market',o.plan#>'{selection,market}')) END AS market_key,
     o.plan#>>'{report,rival}' AS rival,o.plan#>'{report,domains}' AS pool,o.state,o.failure,o.created_at,
     o.accepted_at,o.expires_at,o.sent_at,o.settled_at,o.workspace_id
   FROM v JOIN jobs.market_order o ON o.organization_id=v.organization_id AND o.customer_id=v.customer_id
   JOIN app.workspace s ON s.id=o.workspace_id AND s.organization_id=v.organization_id AND s.customer_id=v.customer_id
   WHERE o.accepted_at IS NOT NULL AND lower(o.plan#>>'{selection,domain}')=lower(target)
     AND o.created_at>extract(epoch FROM statement_timestamp())*1000-30::bigint*86400000
 )
 SELECT DISTINCT ON (x.module,x.market_key,x.rival) x.module,x.market_key,x.rival,x.state,x.failure,x.created_at,
   x.accepted_at,x.expires_at,x.sent_at,x.settled_at,x.workspace_id=w
 FROM x CROSS JOIN v
 WHERE x.pool IS NULL AND CASE WHEN data.domain_feature(x.module)='backlinks' THEN v.links ELSE v.words END
 ORDER BY x.module,x.market_key,x.rival,x.created_at DESC
$$;

-- One page of a merged list, sorted by a number in the stored row (path) or by
-- the key or a sighting day (field), filtered by state and a search in the key.
CREATE FUNCTION data.domain_entity_page(w uuid,target text,entity text,market text,scoped text,search text,
 wanted text,field text,path text[],descending boolean,size integer,skip integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH v AS MATERIALIZED (SELECT * FROM data.domain_visible(w)),
 p AS MATERIALIZED (SELECT p.id FROM v JOIN data.domain_profile p ON p.organization_id=v.organization_id
   AND p.customer_id=v.customer_id AND p.domain=lower(target)
   WHERE CASE WHEN entity IN ('anchor','referrer','linkPage','linkGap','link') THEN v.links ELSE v.words END),
 e AS MATERIALIZED (
   SELECT e.market_key,e.scope,e.key,e.first_seen,e.last_seen,e.seen_count,e.state,e.lost_day,e.value,
     CASE WHEN path IS NOT NULL AND jsonb_typeof(e.value#>path)='number' THEN (e.value#>>path)::numeric END AS n,
     CASE field WHEN 'key' THEN e.key WHEN 'first' THEN e.first_seen WHEN 'last' THEN e.last_seen END AS t
   FROM p JOIN data.domain_entity e ON e.profile_id=p.id AND e.kind=entity
   WHERE (market IS NULL OR e.market_key=market) AND (scoped IS NULL OR e.scope=scoped)
     AND (wanted IS NULL OR e.state=wanted)
     AND (search IS NULL OR strpos(lower(e.key),lower(search))>0)
     AND size BETWEEN 1 AND 500 AND skip BETWEEN 0 AND 100000 AND coalesce(cardinality(path),0)<=4
     AND (field IS NULL OR field IN ('key','first','last'))),
 page AS (
   SELECT e.*,row_number() OVER (ORDER BY
     CASE WHEN descending THEN e.n END DESC NULLS LAST,CASE WHEN NOT descending THEN e.n END ASC NULLS LAST,
     CASE WHEN descending THEN e.t END DESC NULLS LAST,CASE WHEN NOT descending THEN e.t END ASC NULLS LAST,
     (e.state='current') DESC,e.last_seen DESC,e.key) AS r
   FROM e)
 SELECT jsonb_build_object('total',(SELECT count(*) FROM e),'rows',coalesce((
   SELECT jsonb_agg(jsonb_build_object('market_key',x.market_key,'scope',x.scope,'key',x.key,
     'first_seen',x.first_seen,'last_seen',x.last_seen,'seen_count',x.seen_count,'state',x.state,
     'lost_day',x.lost_day,'value',x.value) ORDER BY x.r)
   FROM page x WHERE x.r>skip AND x.r<=skip+size),'[]'::jsonb))
$$;

REVOKE ALL ON FUNCTION data.domain_orders(uuid,text),
 data.domain_entity_page(uuid,text,text,text,text,text,text,text,text[],boolean,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.domain_orders(uuid,text),
 data.domain_entity_page(uuid,text,text,text,text,text,text,text,text[],boolean,integer,integer) TO cf_app;

-- 5. Surfaces that fetched a domain on purpose. A surface shows its full view only
--    after its own fetch. Parts other surfaces brought into the profile stay hints.
CREATE TABLE data.domain_surface (
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 domain text NOT NULL,
 surface text NOT NULL,
 first_at bigint NOT NULL,
 last_at bigint NOT NULL,
 CONSTRAINT domain_surface_pk PRIMARY KEY (organization_id,customer_id,domain,surface),
 CONSTRAINT domain_surface_customer FOREIGN KEY (organization_id,customer_id)
   REFERENCES app.customer(organization_id,id) ON DELETE CASCADE,
 CONSTRAINT domain_surface_bound CHECK (
   surface IN ('domainOverview','backlinks','competitors','keywordResearch')
   AND length(domain) BETWEEN 3 AND 253 AND domain=lower(domain) AND last_at>=first_at)
);
ALTER TABLE data.domain_surface ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.domain_surface FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.domain_surface TO cf_migrate USING (true) WITH CHECK (true);

-- Records that a surface of a website started a fetch of the domain. Search
-- surfaces need keyword research, backlinks the link module on the website.
CREATE FUNCTION data.domain_open(w uuid,target text,place text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v record; allowed boolean; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO v FROM data.domain_visible(w);
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 allowed:=CASE WHEN place='backlinks' THEN v.links ELSE v.words END;
 IF place NOT IN ('domainOverview','backlinks','competitors','keywordResearch') OR NOT allowed
   OR length(target) NOT BETWEEN 3 AND 253 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO data.domain_surface(organization_id,customer_id,domain,surface,first_at,last_at)
 VALUES(v.organization_id,v.customer_id,lower(target),place,at_ms,at_ms)
 ON CONFLICT ON CONSTRAINT domain_surface_pk DO UPDATE SET last_at=greatest(data.domain_surface.last_at,EXCLUDED.last_at);
 RETURN true;
END $$;

-- First and last own fetch of each surface for the domain, from every website of the customer.
CREATE FUNCTION data.domain_opened(w uuid,target text)
RETURNS TABLE(surface text,first_at bigint,last_at bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.surface,d.first_at,d.last_at FROM data.domain_visible(w) v
 JOIN data.domain_surface d ON d.organization_id=v.organization_id AND d.customer_id=v.customer_id
   AND d.domain=lower(target)
 WHERE CASE WHEN d.surface='backlinks' THEN v.links ELSE v.words END
$$;

-- Profiles fetched before this change: the overview counts as opened where its
-- core modules were bought, backlinks where the link overview and referring
-- domains were bought. Idempotent.
INSERT INTO data.domain_surface(organization_id,customer_id,domain,surface,first_at,last_at)
SELECT p.organization_id,p.customer_id,p.domain,x.surface,min(o.fetched_at),max(o.fetched_at)
FROM data.domain_profile p
JOIN data.domain_observation o ON o.profile_id=p.id AND o.source='purchase'
CROSS JOIN (VALUES ('domainOverview',ARRAY['ranked','totals','history']),
  ('backlinks',ARRAY['linkTotals','referrers'])) AS x(surface,modules)
WHERE o.module=ANY(x.modules)
GROUP BY p.organization_id,p.customer_id,p.domain,x.surface,x.modules
HAVING count(DISTINCT o.module)=cardinality(x.modules)
ON CONFLICT ON CONSTRAINT domain_surface_pk DO NOTHING;

REVOKE ALL ON FUNCTION data.domain_open(uuid,text,text),data.domain_opened(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.domain_open(uuid,text,text),data.domain_opened(uuid,text) TO cf_app;
