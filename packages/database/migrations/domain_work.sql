-- Action center work from the domain profile (docs/domain-profile.md). The
-- market source reads the merged keyword list of the own domain in the
-- website's market: keywords on positions 4 to 10 and on page two, top-ten
-- results that features push down and results whose linking strength lies
-- below the result page. The spam source reads referring domains with a
-- supplier spam score of 60 or more. Nothing is purchased. Each signal adds
-- at most five candidates per run, tracked keywords stay with their ranking.
CREATE OR REPLACE FUNCTION data.data_feature(source text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE source WHEN 'link' THEN 'backlinks' WHEN 'spam' THEN 'backlinks' WHEN 'ranking' THEN 'keywords'
   WHEN 'gap' THEN 'keywords' WHEN 'market' THEN 'keywords' END
$$;

-- The own profile of a website, the same customer and domain with or without www.
CREATE FUNCTION data.data_profile(w uuid) RETURNS TABLE(id uuid,market_key text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.id,lower(a.market)||'-'||a.language FROM app.workspace a
 JOIN data.domain_profile p ON p.organization_id=a.organization_id AND p.customer_id=a.customer_id
   AND p.domain IN (lower(a.domain),'www.'||lower(a.domain),data.rank_host('https://'||a.domain))
 WHERE a.id=w
$$;

CREATE FUNCTION data.data_market_row(e data.domain_entity,signal text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('source','market','signal',signal,'keyword',e.value->>'phrase',
   'url',data.data_page(e.value->>'url'),
   'position',CASE WHEN jsonb_typeof(e.value->'position')='number' THEN round((e.value->>'position')::numeric)::int END,
   'volume',CASE WHEN jsonb_typeof(e.value#>'{stats,volume}')='number' THEN round((e.value#>>'{stats,volume}')::numeric)::bigint END,
   'traffic',CASE WHEN jsonb_typeof(e.value->'traffic')='number' THEN round((e.value->>'traffic')::numeric)::bigint END))
   ||jsonb_build_object('url',data.data_page(e.value->>'url'),
     'position',CASE WHEN jsonb_typeof(e.value->'position')='number' THEN round((e.value->>'position')::numeric)::int END)
$$;

-- Result page elements that take attention before organic results.
CREATE FUNCTION data.data_features(e data.domain_entity) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(t ORDER BY t),'[]'::jsonb) FROM (
   SELECT DISTINCT t FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.value->'serpTypes')='array'
     THEN e.value->'serpTypes' ELSE '[]' END) t
   WHERE t IN ('ai_overview','featured_snippet','local_pack','map','top_stories','video','short_videos',
     'shopping','popular_products','images','carousel','people_also_ask') LIMIT 8) x
$$;

CREATE OR REPLACE FUNCTION data.data_candidates(w uuid, domain text, moment bigint)
RETURNS TABLE(source text, fingerprint text, keyword_id uuid, document_id uuid, checked_at bigint, snapshot jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 (SELECT 'ranking',data.data_fingerprint(jsonb_build_array('data','ranking',k.id)),k.id,NULL::uuid,r.observed_at,
    jsonb_build_object('source','ranking','keyword',k.phrase,'url',r.landing,'position',r.position)
  FROM data.keyword k
  CROSS JOIN LATERAL (SELECT x.observed_at,x.position,x.landing FROM data.keyword_reading x
    WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp' AND x.profile=''
    ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) r
  WHERE k.workspace_id=w AND k.tracked AND r.position BETWEEN 4 AND 20
    AND data.data_page(r.landing) IS NOT NULL AND data.expiry(r.observed_at)>moment
  ORDER BY r.position,k.normalized,k.id LIMIT 10)
 UNION ALL
 (SELECT 'gap',data.data_fingerprint(jsonb_build_array('data','gap',d.body#>>'{report,rival}',d.body->'market',lower(g->>'phrase'))),
    NULL::uuid,d.id,data.data_day(d.body),
    jsonb_build_object('source','gap','keyword',g->>'phrase','rival',d.body#>>'{report,rival}','url',g->>'url',
      'position',(g->>'position')::int,'volume',CASE WHEN jsonb_typeof(g#>'{stats,volume}')='number' THEN (g#>>'{stats,volume}')::bigint END)
  FROM (SELECT DISTINCT ON (x.body#>>'{report,rival}',x.body->'market') x.id,x.body FROM data.document x
    WHERE x.workspace_id=w AND x.kind='domainReport' AND x.body#>>'{report,type}'='gap'
      AND x.body->>'domain' IN (domain,'www.'||domain) AND data.data_day(x.body) IS NOT NULL
    ORDER BY x.body#>>'{report,rival}',x.body->'market',x.body->>'date' DESC,x.updated_at DESC,x.id) d
  CROSS JOIN LATERAL jsonb_array_elements(d.body#>'{report,rows}') g
  WHERE jsonb_typeof(g->'position')='number' AND (g->>'position')::int<=10 AND data.data_page(g->>'url') IS NOT NULL
    AND data.expiry(data.data_day(d.body))>moment
  ORDER BY CASE WHEN jsonb_typeof(g#>'{stats,volume}')='number' THEN (g#>>'{stats,volume}')::numeric END DESC NULLS LAST,
    (g->>'position')::int,g->>'phrase' LIMIT 10)
 UNION ALL
 (SELECT 'link',data.data_fingerprint(jsonb_build_array('data','link',l->>'url')),NULL::uuid,d.id,data.data_day(d.body),
    jsonb_build_object('source','link','url',l->>'url','status',(l->>'status')::int,'links',(l->>'links')::bigint)
  FROM (SELECT x.id,x.body FROM data.document x
    WHERE x.workspace_id=w AND x.kind='linkReport' AND x.body#>>'{report,type}'='linkPages'
      AND x.body->>'domain' IN (domain,'www.'||domain) AND data.data_day(x.body) IS NOT NULL
    ORDER BY x.body->>'date' DESC,x.updated_at DESC,x.id LIMIT 1) d
  CROSS JOIN LATERAL jsonb_array_elements(d.body#>'{report,rows}') l
  WHERE jsonb_typeof(l->'status')='number' AND (l->>'status')::int BETWEEN 400 AND 599
    AND jsonb_typeof(l->'links')='number' AND (l->>'links')::bigint>0
    AND data.data_page(l->>'url') IS NOT NULL AND data.expiry(data.data_day(d.body))>moment
  ORDER BY (l->>'links')::bigint DESC,l->>'url' LIMIT 10)
 UNION ALL
 (SELECT 'market',data.data_fingerprint(jsonb_build_array('data','market',m.signal,m.market_key,m.key)),NULL::uuid,NULL::uuid,
    m.checked,m.snapshot
  FROM (
    SELECT x.*,row_number() OVER (PARTITION BY x.signal ORDER BY x.weight DESC,x.key) AS n FROM (
      SELECT CASE WHEN (e.value->>'position')::numeric BETWEEN 4 AND 10 THEN 'striking' ELSE 'pageTwo' END AS signal,
        e.key,e.market_key,(extract(epoch FROM e.last_seen::date)*1000)::bigint AS checked,
        data.data_market_row(e,CASE WHEN (e.value->>'position')::numeric BETWEEN 4 AND 10 THEN 'striking' ELSE 'pageTwo' END) AS snapshot,
        coalesce((e.value->>'traffic')::numeric,0)+coalesce((e.value#>>'{stats,volume}')::numeric,0)/100 AS weight
      FROM data.data_profile(w) p JOIN data.domain_entity e ON e.profile_id=p.id AND e.kind='keyword'
        AND e.market_key=p.market_key AND e.state='current'
      WHERE jsonb_typeof(e.value->'position')='number' AND (e.value->>'position')::numeric BETWEEN 4 AND 20
      UNION ALL
      SELECT 'feature',e.key,e.market_key,(extract(epoch FROM e.last_seen::date)*1000)::bigint,
        data.data_market_row(e,'feature')||jsonb_build_object('features',data.data_features(e)),
        (e.value->>'traffic')::numeric
      FROM data.data_profile(w) p JOIN data.domain_entity e ON e.profile_id=p.id AND e.kind='keyword'
        AND e.market_key=p.market_key AND e.state='current'
      WHERE jsonb_typeof(e.value->'position')='number' AND (e.value->>'position')::numeric<=10
        AND jsonb_typeof(e.value->'absolute')='number' AND (e.value->>'absolute')::numeric-(e.value->>'position')::numeric>=2
        AND jsonb_typeof(e.value->'traffic')='number' AND (e.value->>'traffic')::numeric>0
        AND jsonb_array_length(data.data_features(e))>0
      UNION ALL
      SELECT 'authority',e.key,e.market_key,(extract(epoch FROM e.last_seen::date)*1000)::bigint,
        data.data_market_row(e,'authority')||jsonb_build_object('own',round((e.value#>>'{authority,value}')::numeric,1),
          'average',round((e.value#>>'{serpLinks,rank}')::numeric,1)),
        (e.value#>>'{serpLinks,rank}')::numeric-(e.value#>>'{authority,value}')::numeric
      FROM data.data_profile(w) p JOIN data.domain_entity e ON e.profile_id=p.id AND e.kind='keyword'
        AND e.market_key=p.market_key AND e.state='current'
      WHERE jsonb_typeof(e.value->'position')='number' AND (e.value->>'position')::numeric BETWEEN 2 AND 20
        AND e.value#>>'{authority,name}'='Page rank' AND e.value#>'{authority,max}'='1000'::jsonb
        AND jsonb_typeof(e.value#>'{authority,value}')='number' AND jsonb_typeof(e.value#>'{serpLinks,rank}')='number'
        AND (e.value#>>'{serpLinks,rank}')::numeric-(e.value#>>'{authority,value}')::numeric>=50
    ) x
    WHERE data.data_page(x.snapshot->>'url') IS NOT NULL AND data.expiry(x.checked)>moment
      AND length(x.snapshot->>'keyword') BETWEEN 1 AND 200
      AND NOT EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.tracked
        AND data.rank_fold(k.normalized)=x.key AND lower(k.market)||'-'||k.language=x.market_key)
  ) m
  WHERE m.n<=5
  ORDER BY m.signal,m.n LIMIT 20)
 UNION ALL
 (SELECT 'spam',data.data_fingerprint(jsonb_build_array('data','spam',e.key)),NULL::uuid,NULL::uuid,
    (extract(epoch FROM e.last_seen::date)*1000)::bigint,
    jsonb_build_object('source','spam','domain',e.key,'spam',(e.value->>'spam')::int,
      'links',CASE WHEN jsonb_typeof(e.value->'links')='number' THEN (e.value->>'links')::bigint ELSE 0 END)
  FROM data.data_profile(w) p JOIN data.domain_entity e ON e.profile_id=p.id AND e.kind='referrer'
    AND e.market_key='global' AND e.state='current'
  WHERE jsonb_typeof(e.value->'spam')='number' AND (e.value->>'spam')::int BETWEEN 60 AND 100
    AND e.key ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND length(e.key)<=253
    AND data.expiry((extract(epoch FROM e.last_seen::date)*1000)::bigint)>moment
  ORDER BY (e.value->>'spam')::int DESC,(e.value->>'links')::numeric DESC NULLS LAST,e.key LIMIT 5)
$$;

-- A follow-up of a market signal reads the merged keyword list again, a spam
-- signal the merged referring domains. Gone from a complete list counts as fixed.
CREATE OR REPLACE FUNCTION data.data_followup(w uuid, b data.data_evidence, since bigint, domain text)
RETURNS TABLE(checked_at bigint, document_id uuid, outcome text, snapshot jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.observed_at,NULL::uuid,
   CASE WHEN r.position IS NULL OR r.position>(b.snapshot->>'position')::int THEN 'worse'
     WHEN r.position<(b.snapshot->>'position')::int THEN 'improved' ELSE 'unchanged' END,
   jsonb_build_object('source','ranking','keyword',k.phrase,'url',CASE WHEN r.position IS NOT NULL THEN data.data_page(r.landing) END,'position',r.position)
 FROM data.keyword k
 CROSS JOIN LATERAL (SELECT x.observed_at,x.position,x.landing,x.depth FROM data.keyword_reading x
   WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp' AND x.profile=''
   ORDER BY x.observed_at DESC,(x.source='provider') DESC LIMIT 1) r
 WHERE b.source='ranking' AND k.workspace_id=w AND k.id=b.keyword_id AND r.observed_at>since
   AND (r.position IS NOT NULL OR r.depth>=(b.snapshot->>'position')::int)
 UNION ALL
 SELECT data.data_day(d.body),d.id,CASE WHEN g.row IS NULL THEN 'improved' ELSE 'unchanged' END,
   jsonb_build_object('source','gap','keyword',b.snapshot->>'keyword','rival',b.snapshot->>'rival',
     'url',CASE WHEN g.row IS NOT NULL THEN data.data_page(g.row->>'url') END,
     'position',CASE WHEN g.row IS NOT NULL THEN (g.row->>'position')::int END,'volume',b.snapshot->'volume')
 FROM data.document o
 CROSS JOIN LATERAL (SELECT x.id,x.body FROM data.document x
   WHERE x.workspace_id=w AND x.kind='domainReport' AND x.body#>>'{report,type}'='gap'
     AND x.body#>>'{report,rival}'=b.snapshot->>'rival' AND x.body->'market'=o.body->'market'
     AND x.body->>'domain' IN (domain,'www.'||domain) AND data.data_day(x.body) IS NOT NULL
   ORDER BY x.body->>'date' DESC,x.updated_at DESC,x.id LIMIT 1) d
 LEFT JOIN LATERAL (SELECT y AS row FROM jsonb_array_elements(d.body#>'{report,rows}') y
   WHERE lower(y->>'phrase')=lower(b.snapshot->>'keyword') AND jsonb_typeof(y->'position')='number' LIMIT 1) g ON true
 WHERE b.source='gap' AND o.workspace_id=w AND o.id=b.document_id AND data.data_day(d.body)>since
   AND (g.row IS NOT NULL OR d.body->'partial'='false'::jsonb)
 UNION ALL
 SELECT data.data_day(d.body),d.id,CASE WHEN (l.row->>'status')::int<400 THEN 'improved' ELSE 'unchanged' END,
   jsonb_build_object('source','link','url',b.snapshot->>'url','status',(l.row->>'status')::int,'links',(l.row->>'links')::bigint)
 FROM (SELECT x.id,x.body FROM data.document x
   WHERE x.workspace_id=w AND x.kind='linkReport' AND x.body#>>'{report,type}'='linkPages'
     AND x.body->>'domain' IN (domain,'www.'||domain) AND data.data_day(x.body) IS NOT NULL
   ORDER BY x.body->>'date' DESC,x.updated_at DESC,x.id LIMIT 1) d
 CROSS JOIN LATERAL (SELECT y AS row FROM jsonb_array_elements(d.body#>'{report,rows}') y
   WHERE y->>'url'=b.snapshot->>'url' AND jsonb_typeof(y->'status')='number' AND jsonb_typeof(y->'links')='number'
     AND (y->>'status')::int BETWEEN 100 AND 599 LIMIT 1) l
 WHERE b.source='link' AND data.data_day(d.body)>since
 UNION ALL
 SELECT (extract(epoch FROM e.last_seen::date)*1000)::bigint,NULL::uuid,
   CASE WHEN e.state='lost' OR p2.position IS NULL THEN CASE WHEN e.state='lost' THEN 'worse' ELSE 'unchanged' END
     WHEN p2.position<(b.snapshot->>'position')::int THEN 'improved'
     WHEN p2.position>(b.snapshot->>'position')::int THEN 'worse' ELSE 'unchanged' END,
   (b.snapshot-'position'-'url'-'traffic')||jsonb_strip_nulls(jsonb_build_object(
     'traffic',CASE WHEN e.state<>'lost' AND jsonb_typeof(e.value->'traffic')='number' THEN round((e.value->>'traffic')::numeric)::bigint END))
   ||jsonb_build_object('position',CASE WHEN e.state<>'lost' THEN p2.position END,
     'url',CASE WHEN e.state<>'lost' THEN data.data_page(e.value->>'url') END)
 FROM data.data_profile(w) p
 JOIN data.domain_entity e ON e.profile_id=p.id AND e.kind='keyword' AND e.market_key=p.market_key
 CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(e.value->'position')='number'
   THEN round((e.value->>'position')::numeric)::int END AS position) p2
 WHERE b.source='market' AND jsonb_typeof(b.snapshot->'position')='number'
   AND e.key=data.rank_fold(lower(b.snapshot->>'keyword'))
   AND (extract(epoch FROM greatest(e.last_seen,coalesce(e.lost_day,e.last_seen))::date)*1000)::bigint>since
 UNION ALL
 SELECT (extract(epoch FROM coalesce(e.lost_day,e.last_seen)::date)*1000)::bigint,NULL::uuid,
   CASE WHEN e.state='lost' THEN 'improved'
     WHEN (e.value->>'spam')::int<(b.snapshot->>'spam')::int THEN 'improved' ELSE 'unchanged' END,
   jsonb_build_object('source','spam','domain',e.key,
     'spam',CASE WHEN jsonb_typeof(e.value->'spam')='number' THEN (e.value->>'spam')::int END,
     'links',CASE WHEN e.state='lost' THEN 0 WHEN jsonb_typeof(e.value->'links')='number' THEN (e.value->>'links')::bigint ELSE 0 END)
 FROM data.data_profile(w) p
 JOIN data.domain_entity e ON e.profile_id=p.id AND e.kind='referrer' AND e.market_key='global'
 WHERE b.source='spam' AND e.key=b.snapshot->>'domain'
   AND (extract(epoch FROM coalesce(e.lost_day,e.last_seen)::date)*1000)::bigint>since
$$;

CREATE OR REPLACE FUNCTION data.derive_data_work(w uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE site app.workspace; moment bigint; made integer:=0; room integer; c record; task uuid;
 words boolean; links boolean;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   THEN RAISE insufficient_privilege; END IF;
 PERFORM data.lock_site(w);
 SELECT * INTO STRICT site FROM app.workspace WHERE id=w AND organization_id=app.config('org')::uuid;
 words:=app.module_site('keywords',true) IS NOT DISTINCT FROM w;
 links:=app.module_site('backlinks',true) IS NOT DISTINCT FROM w;
 moment:=floor(extract(epoch FROM clock_timestamp())*1000);
 room:=200-(SELECT count(*) FROM data.work_package WHERE workspace_id=w AND decision IS NULL);
 FOR c IN SELECT * FROM data.data_candidates(w,site.domain,moment) LOOP
   EXIT WHEN room<=0;
   CONTINUE WHEN (data.data_feature(c.source)='backlinks' AND NOT links)
     OR (data.data_feature(c.source)='keywords' AND NOT words)
     OR EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=c.fingerprint);
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
   VALUES(w,app.config('actor'),c.fingerprint,moment) RETURNING id INTO STRICT task;
   INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,keyword_id,document_id,snapshot)
   VALUES(w,task,c.source,true,c.checked_at,data.expiry(c.checked_at),'baseline',c.keyword_id,c.document_id,c.snapshot);
   made:=made+1; room:=room-1;
 END LOOP;
 IF made>0 THEN PERFORM app.changed(w); END IF;
 RETURN made;
END $$;

REVOKE ALL ON FUNCTION data.data_profile(uuid),data.data_market_row(data.domain_entity,text),
 data.data_features(data.domain_entity) FROM PUBLIC;
