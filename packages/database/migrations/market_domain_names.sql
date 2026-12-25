-- Market data is bought and saved without "www." (packages/contracts/src/market-domain.ts).
-- Scheduled backlink checks, agents and the action center compared with the full name of the
-- website and found nothing for a website registered as www. They now ask for both names.
-- The action center reads each merged list from one name, and a list saved under the www name
-- recognizes the results of its own website.

-- Both names of one target, the current one first, exactly like marketNames. data.rank_host
-- always cuts "www." and would turn www.de, www.co.uk and www.github.io into names of others.
-- The lists equal secondLevel and sharedSuffixes (tests/db/market-domain-names.test.ts).
CREATE FUNCTION data.market_names(host text) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 WITH own AS (
   SELECT host AS name,ARRAY[
     'co.uk','org.uk','ac.uk','gov.uk','me.uk','ltd.uk','plc.uk','co.at','or.at','ac.at','gv.at','com.au','net.au',
     'org.au','co.nz','co.jp','ne.jp','or.jp','com.br','com.mx','com.tr','co.za','co.in','com.cn','com.tw','com.hk',
     'com.sg','co.kr','com.ar','com.es','com.pl','co.il','com.ua',
     'appspot.com','azurewebsites.net','blogspot.com','cloudfront.net','firebaseapp.com','fly.dev','github.io',
     'gitlab.io','herokuapp.com','myshopify.com','netlify.app','onrender.com','pages.dev','squarespace.com',
     'vercel.app','web.app','webflow.io','wixsite.com','wordpress.com','workers.dev'] AS shared
 ), target AS (
   SELECT CASE WHEN name LIKE 'www.%' AND strpos(substr(name,5),'.')>0 AND substr(name,5)<>ALL(shared)
     THEN substr(name,5) ELSE name END AS name,shared FROM own
 )
 SELECT CASE WHEN strpos(name,'.')>0 AND name<>ALL(shared)
   THEN ARRAY[name,'www.'||name] ELSE ARRAY[name] END FROM target
$$;
REVOKE ALL ON FUNCTION data.market_names(text) FROM PUBLIC;

-- Agents get one profile of the website. Figures are the newest of both names. Entities of one
-- kind come from one name, the current one first, so no row counts twice.
CREATE OR REPLACE FUNCTION data.evidence_domain(w uuid,n integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.workspace; ids uuid[]; d record;
BEGIN
 SELECT * INTO STRICT s FROM app.workspace WHERE id=w;
 SELECT array_agg(x.id ORDER BY t.place) AS ids,(array_agg(x.domain ORDER BY t.place))[1] AS domain,
   max(x.updated_at) AS updated_at,bool_or(x.stale) AS stale INTO d
 FROM unnest(data.market_names(s.domain)) WITH ORDINALITY t(name,place)
 JOIN data.domain_profile x ON x.organization_id=s.organization_id AND x.customer_id=s.customer_id AND x.domain=t.name
 WHERE NOT EXISTS(SELECT FROM data.domain_observation o
      WHERE o.profile_id=x.id AND o.source='purchase'
        AND billing.market_permitted(o.workspace_id,o.document_id,'export',NULL) IS NOT TRUE);
 ids:=d.ids;
 IF ids IS NULL THEN RETURN jsonb_build_object('kind','domain_profile','profile',NULL); END IF;
 RETURN jsonb_build_object('kind','domain_profile','profile',jsonb_build_object('domain',d.domain,'updatedAt',d.updated_at,'stale',d.stale,
   'metrics',coalesce((SELECT jsonb_agg(jsonb_build_object('metric',m.metric,'market',m.market_key,'day',m.day,'value',m.value)
       ORDER BY m.metric,m.market_key)
     FROM (SELECT DISTINCT ON (x.metric,x.market_key) x.metric,x.market_key,x.day,x.value FROM data.domain_metric x
       WHERE x.profile_id=ANY(ids)
       ORDER BY x.metric,x.market_key,x.day DESC,array_position(ids,x.profile_id) LIMIT n) m),'[]'::jsonb),
   'entities',coalesce((SELECT jsonb_object_agg(e.kind,e.total) FROM (
     SELECT DISTINCT ON (x.kind) x.kind,count(*) AS total FROM data.domain_entity x
     WHERE x.profile_id=ANY(ids) AND x.state='current' GROUP BY x.kind,x.profile_id
     ORDER BY x.kind,array_position(ids,x.profile_id)) e),'{}'::jsonb),
   'top',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',e.kind,'key',left(e.key,300),'lastSeen',e.last_seen,
       'value',CASE WHEN octet_length(e.value::text)<=500 THEN e.value END) ORDER BY e.kind,e.seen_count DESC,e.key)
     FROM (SELECT x.*,dense_rank() OVER (PARTITION BY x.kind ORDER BY array_position(ids,x.profile_id)) AS place,
         row_number() OVER (PARTITION BY x.kind,x.profile_id ORDER BY x.seen_count DESC,x.last_seen DESC,x.key) AS rank
       FROM data.domain_entity x WHERE x.profile_id=ANY(ids) AND x.state='current' AND x.kind IN ('keyword','rival','referrer','page')) e
     WHERE e.place=1 AND e.rank<=10),'[]'::jsonb)));
END $$;

-- The merged lists the action center reads for a website: its keywords in its own market and its
-- referring domains. Each comes from the name with the newest visible fetch, because an import
-- may still save under www. Two lists side by side would repeat entries and keep outdated ones.
DROP FUNCTION data.data_profile(uuid);
CREATE FUNCTION data.data_profile(w uuid) RETURNS TABLE(id uuid,market_key text,kind text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (k.kind) p.id,k.market_key,k.kind FROM app.workspace a
 CROSS JOIN LATERAL (VALUES ('keyword',lower(a.market)||'-'||a.language),('referrer','global')) k(kind,market_key)
 CROSS JOIN LATERAL unnest(data.market_names(lower(a.domain))) WITH ORDINALITY t(name,place)
 JOIN data.domain_profile p ON p.organization_id=a.organization_id AND p.customer_id=a.customer_id AND p.domain=t.name
 JOIN data.domain_observation o ON o.profile_id=p.id AND o.market_key=k.market_key
   AND data.domain_entity_kind(o.module)=k.kind
 WHERE a.id=w AND o.erased_at IS NULL AND data.market_source(w,o)
 ORDER BY k.kind,o.observed_day DESC,t.place
$$;
REVOKE ALL ON FUNCTION data.data_profile(uuid) FROM PUBLIC,cf_app,cf_worker;

-- All markers must match the installed predecessor as often as stated or the migration rolls back.
DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.data_candidates(uuid,text,bigint)',2,$old$x.body->>'domain' IN (domain,'www.'||domain)$old$,
    $new$x.body->>'domain'=ANY((SELECT data.market_names(domain))::text[])$new$),
   ('data.data_followup(uuid,data.data_evidence,bigint,text)',2,$old$x.body->>'domain' IN (domain,'www.'||domain)$old$,
    $new$x.body->>'domain'=ANY((SELECT data.market_names(domain))::text[])$new$),
   ('data.data_candidates(uuid,text,bigint)',3,'AND e.kind=''keyword''','AND p.kind=''keyword'' AND e.kind=''keyword'''),
   ('data.data_candidates(uuid,text,bigint)',1,'AND e.kind=''referrer''','AND p.kind=''referrer'' AND e.kind=''referrer'''),
   ('data.data_followup(uuid,data.data_evidence,bigint,text)',1,'AND e.kind=''keyword''',
    'AND p.kind=''keyword'' AND e.kind=''keyword'''),
   ('data.data_followup(uuid,data.data_evidence,bigint,text)',1,'AND e.kind=''referrer''',
    'AND p.kind=''referrer'' AND e.kind=''referrer'''),
   -- rank_host cuts www. from every result, so the target needs its name without it as well.
   ('data.domain_entity_rows(text,text,jsonb)',1,'data.rank_is_own(data.rank_host(y->>''url''),target)',
    'data.rank_is_own(data.rank_host(y->>''url''),(SELECT (data.market_names(target))[1]))'),
   ('jobs.admit_automation_links(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)',1,
    'cents integer; doc uuid; blocker text; j jobs.market_order;',
    $new$cents integer; doc uuid; blocker text; j jobs.market_order;
 names text[]:=(SELECT data.market_names(w.domain) FROM app.workspace w WHERE w.id=s.workspace_id);$new$),
   ('jobs.admit_automation_links(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)',1,
    $old$AND terms#>>'{selection,domain}'=(SELECT w.domain FROM app.workspace w WHERE w.id=s.workspace_id)$old$,
    $new$AND terms#>>'{selection,domain}'=names[1]$new$),
   -- A list or open purchase under the earlier www name is the same purchase (receiptKeys).
   ('jobs.admit_automation_links(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)',1,
    $old$ IF doc IS NOT NULL THEN$old$,
    $new$ IF doc IS NULL AND names[2] IS NOT NULL THEN
   doc:=jobs.reusable_market(s.workspace_id,jsonb_set(terms,'{selection,domain}',to_jsonb(names[2]))||'{"sameDay":true}'::jsonb);
 END IF;
 IF doc IS NOT NULL THEN$new$),
   ('jobs.admit_automation_links(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)',1,
    $old$AND o.purchase_key=terms->>'key' AND o.state IN ('queued','checking','unresolved')$old$,
    $new$AND o.state IN ('queued','checking','unresolved') AND (o.purchase_key=terms->>'key'
     OR (o.plan#>>'{selection,kind}'='marketLinks' AND o.plan#>>'{selection,domain}'=names[2]
       AND o.plan->'report'=terms->'report' AND (o.plan ? 'pricing')=(terms ? 'pricing')
       AND (terms ? 'pricing' OR o.plan#>'{selection,market}'=terms#>'{selection,market}')))$new$)
 ) changes(signature,places,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>r.places+1 THEN
     RAISE EXCEPTION 'Unexpected market name marker in %: %',r.signature,left(r.prior,60);
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;

-- Keyword lists already merged under a www name miss their positions. The daily upkeep rebuilds
-- stale profiles from their stored documents (data.domain_maintain).
UPDATE data.domain_profile SET stale=true WHERE domain LIKE 'www.%' AND (data.market_names(domain))[1]<>domain;
