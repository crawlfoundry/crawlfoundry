-- A reader grant controls the shape and site. A separate contract controls
-- the specific supplier document, account, channel and recipient at read time.
CREATE FUNCTION data.market_source(w uuid,o data.domain_observation) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.source='library' OR CASE WHEN o.workspace_id=w
   THEN billing.market_permitted(w,o.document_id,'app')
   ELSE billing.market_permitted(o.workspace_id,o.document_id,'reuse',w) END
$$;

-- Ordinary document RLS already requires an authorized module and a session.
-- This additional condition also applies to direct document queries.
CREATE FUNCTION data.market_local(w uuid,doc uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.config('site')::uuid=w AND billing.market_permitted(w,doc,'app')
$$;
REVOKE ALL ON FUNCTION data.market_local(uuid,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.market_local(uuid,uuid) TO cf_app;
CREATE POLICY market_channel ON data.document AS RESTRICTIVE FOR SELECT TO cf_app
 USING (kind NOT IN ('domainSnapshot','domainReport','marketLinks','linkReport')
   OR body->>'delivery' IS DISTINCT FROM 'purchase' OR data.market_local(workspace_id,id));

-- A merged entity includes sightings and losses contributed by other sites.
-- Reuse the materialized rows of unmixed series. For mixed series rebuild
-- the visible sightings from their allowed source documents only.
CREATE FUNCTION data.market_entities(w uuid,pid uuid)
RETURNS SETOF data.domain_entity LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH hidden AS MATERIALIZED (
   SELECT DISTINCT data.domain_entity_kind(o.module) AS kind,o.market_key,coalesce(o.rival,'') AS scope
   FROM data.domain_observation o
   WHERE o.profile_id=pid AND o.erased_at IS NULL AND o.source='purchase'
     AND data.domain_entity_kind(o.module) IS NOT NULL AND data.market_source(w,o) IS NOT TRUE
 ), seen AS (
   SELECT h.kind,h.market_key,h.scope,r.key,r.value,r.lost,o.observed_day,o.id,o.fetched_at
   FROM hidden h JOIN data.domain_observation o ON o.profile_id=pid
     AND data.domain_entity_kind(o.module)=h.kind AND o.market_key=h.market_key AND coalesce(o.rival,'')=h.scope
   JOIN data.domain_profile p ON p.id=o.profile_id
   JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id AND d.kind=o.kind
   CROSS JOIN LATERAL data.domain_entity_rows(o.module,p.domain,data.domain_items(d.kind,d.body)) r
   WHERE o.erased_at IS NULL AND data.market_source(w,o)
 )
 SELECT e.* FROM data.domain_entity e WHERE e.profile_id=pid
   AND NOT EXISTS(SELECT FROM hidden h WHERE (e.kind,e.market_key,e.scope)=(h.kind,h.market_key,h.scope))
 UNION ALL
 (SELECT DISTINCT ON (kind,market_key,scope,key)
   pid,kind,market_key,scope,key,min(observed_day) OVER series,observed_day,
   (count(*) OVER series)::int,id,CASE WHEN lost IS NULL THEN 'current' ELSE 'lost' END,lost,value
   FROM seen WINDOW series AS (PARTITION BY kind,market_key,scope,key)
   ORDER BY kind,market_key,scope,key,observed_day DESC,fetched_at DESC,id DESC)
$$;
REVOKE ALL ON FUNCTION data.market_source(uuid,data.domain_observation),data.market_entities(uuid,uuid)
 FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION data.market_readable(d data.document) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.body->>'delivery' IS DISTINCT FROM 'purchase' OR billing.market_permitted(d.workspace_id,d.id,
   CASE app.config('credential')::jsonb->>'kind' WHEN 'session' THEN 'app' WHEN 'api' THEN 'api' WHEN 'mcp' THEN 'mcp' END)
$$;
REVOKE ALL ON FUNCTION data.market_readable(data.document) FROM PUBLIC,cf_app,cf_worker;

-- A contract can expire or be withdrawn without a workspace revision change.
-- Recheck this exact page outside the reader's repeatable-read transaction.
CREATE FUNCTION data.market_page_allowed(w uuid,label text,docs uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT label=ANY(app.market_kinds(w)) AND cardinality(docs) BETWEEN 0 AND 11 AND
   (SELECT count(*) FROM data.document d WHERE d.workspace_id=w AND d.kind=label
      AND d.id=ANY(docs) AND data.market_readable(d))=cardinality(docs)
$$;
REVOKE ALL ON FUNCTION data.market_page_allowed(uuid,text,uuid[]) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.market_page_allowed(uuid,text,uuid[]) TO cf_app;

-- Keep pagination, projections and admission in their original owners. Apply
-- the source predicate before any ranking, aggregation, limit or offset.
DO $guard$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.market_page(uuid,text,uuid,integer,integer)','WHERE d.workspace_id=w AND d.kind=label',
    'WHERE d.workspace_id=w AND d.kind=label AND data.market_readable(d)'),
   ('data.domain_seen(uuid,text)','WHERE CASE WHEN data.domain_feature(o.module)',
    'WHERE data.market_source(w,o) AND CASE WHEN data.domain_feature(o.module)'),
   ('data.domain_documents(uuid,text[],text[],text,integer)','WHERE CASE WHEN data.domain_feature(o.module)',
    'WHERE data.market_source(w,o) AND CASE WHEN data.domain_feature(o.module)'),
   ('data.domain_document_of(uuid,uuid,text)','WHERE CASE WHEN data.domain_feature(o.module)',
    'WHERE data.market_source(w,o) AND CASE WHEN data.domain_feature(o.module)'),
   ('data.domain_observations(uuid,text,integer)','WHERE CASE WHEN data.domain_feature(o.module)',
    'WHERE data.market_source(w,o) AND CASE WHEN data.domain_feature(o.module)'),
   ('data.domain_history_rows(uuid,text,text,boolean,text)','WHERE o.profile_id=pid',
    $q$WHERE o.profile_id=pid AND data.market_source(app.config('site')::uuid,o)$q$),
   ('jobs.reusable_market(uuid,jsonb)','WHERE o.erased_at IS NULL',
    -- Internal duplicate suppression for a scheduled purchase on the same
    -- site never releases a document. It must not cause another purchase.
    $q$WHERE o.erased_at IS NULL AND ((o.workspace_id=w AND session_user IN ('cf_worker','cf_migrate'))
      OR data.market_source(w,o))$q$),
   ('data.domain_suggest(uuid)','WHERE o.id=oid AND o.module',
    'WHERE o.id=oid AND (o.workspace_id=s.id OR data.market_source(s.id,o)) AND o.module'),
   ('data.domain_orders(uuid,text)','WHERE o.accepted_at IS NOT NULL',
    $q$WHERE o.accepted_at IS NOT NULL AND (o.workspace_id=w
       OR billing.market_permitted(o.workspace_id,o.document_id,'reuse',w))$q$),
   ('data.domain_entity_page(uuid,text,text,text,text,text,text,text,text[],boolean,integer,integer)',
    'JOIN data.domain_entity e ON e.profile_id=p.id','JOIN LATERAL data.market_entities(w,p.id) e ON true'),
   ('data.domain_entities(uuid,text,text,text,text,integer,integer)',
    'JOIN data.domain_entity e ON e.profile_id=p.id','JOIN LATERAL data.market_entities(w,p.id) e ON true'),
   ('data.domain_keyword_stats(uuid,uuid[])',
    $q$JOIN data.domain_entity e ON e.kind IN ('keyword','gapKeyword') AND e.profile_id IN (SELECT id FROM p)$q$,
    $q$CROSS JOIN p JOIN LATERAL data.market_entities(w,p.id) e ON e.kind IN ('keyword','gapKeyword')$q$),
   ('data.data_candidates(uuid,text,bigint)','JOIN data.domain_entity e ON e.profile_id=p.id',
    'JOIN LATERAL data.market_entities(w,p.id) e ON true'),
   ('data.data_followup(uuid,data.data_evidence,bigint,text)','JOIN data.domain_entity e ON e.profile_id=p.id',
    'JOIN LATERAL data.market_entities(w,p.id) e ON true'),
   ('data.evidence_domain(uuid,integer)','AND x.domain=s.domain;',
    $q$AND x.domain=s.domain AND NOT EXISTS(SELECT FROM data.domain_observation o
      WHERE o.profile_id=x.id AND o.source='purchase'
        AND billing.market_permitted(o.workspace_id,o.document_id,'export',NULL) IS NOT TRUE);$q$)
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF position(r.prior IN definition)=0 THEN RAISE EXCEPTION 'Unexpected market reader %',r.signature; END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $guard$;

-- Stored editions are aggregates. Their release and every later read require
-- coverage of all contributing supplier values. Anonymous links have no
-- authorized recipient. Unrelated audit, traffic and imported sections stay free.
CREATE FUNCTION app.report_channel(w uuid,body jsonb,channel text,recipient uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE parts text[]; lo bigint; hi bigint; uncertain boolean;
BEGIN
 SELECT array_agg(coalesce(x->>'chapter',x->>'part','unknown')) INTO parts
   FROM jsonb_array_elements(body->'sections') x;
 IF parts IS NULL THEN RETURN false; END IF;
 uncertain:=parts && ARRAY['unknown','summary'];
 lo:=(extract(epoch FROM (body#>>'{period,from}')::date::timestamp AT TIME ZONE 'UTC')*1000)::bigint;
 hi:=(extract(epoch FROM ((body#>>'{period,to}')::date+1)::timestamp AT TIME ZONE 'UTC')*1000)::bigint;
 IF lo IS NULL OR hi IS NULL THEN RETURN false; END IF;
 IF (uncertain OR parts && ARRAY['rankings','competition','rankShare','movers','newLost','nearFirst',
     'cannibal','serpFeatures','rivals']) AND EXISTS(
   SELECT FROM jobs.keyword_order j WHERE j.workspace_id=w AND j.sent_at IS NOT NULL AND j.sent_at<hi
     AND j.settled_at>=lo AND j.plan#>>'{quote,kind}' IN ('tracking','serp')
     AND billing.keyword_permitted(w,j.id,channel,recipient) IS NOT TRUE
   UNION ALL
   SELECT FROM data.keyword_reading k WHERE k.workspace_id=w AND k.kind='serp' AND k.source='provider'
     AND k.observed_at>=lo AND k.observed_at<hi
     AND billing.keyword_permitted(w,k.order_id,channel,recipient) IS NOT TRUE)
   THEN RETURN false; END IF;
 IF (uncertain OR parts && ARRAY['visibility','ai']) AND EXISTS(
   SELECT FROM data.document d WHERE d.workspace_id=w AND d.kind='answer'
     AND (d.body->>'observedAt')::bigint>=lo AND (d.body->>'observedAt')::bigint<hi
     AND billing.visibility_permitted(w,d.id,channel,recipient) IS NOT TRUE)
   THEN RETURN false; END IF;
 -- Local measurements have no account-bound distribution grant.
 IF (uncertain OR 'local'=ANY(parts)) AND EXISTS(
   SELECT FROM jobs.area_run a WHERE a.workspace_id=w AND a.accepted_at>=lo AND a.accepted_at<hi
     AND cardinality(a.documents)>0) THEN RETURN false; END IF;
 IF (uncertain OR parts && ARRAY['links','rivals']) AND EXISTS(
   SELECT FROM data.domain_observation o WHERE o.workspace_id=w AND o.source='purchase'
     AND o.observed_day BETWEEN body#>>'{period,from}' AND body#>>'{period,to}'
     AND (uncertain OR ('links'=ANY(parts) AND o.kind='marketLinks') OR ('rivals'=ANY(parts) AND o.kind='domainSnapshot'))
     AND billing.market_permitted(w,o.document_id,channel,recipient) IS NOT TRUE)
   THEN RETURN false; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.report_channel(uuid,jsonb,text,uuid) FROM PUBLIC,cf_app,cf_worker;

-- A public projection omits internal section origins. On a matching edition
-- recheck the full source, otherwise use the frozen projection conservatively.
CREATE FUNCTION app.link_channel(l app.public_report_link) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.report_channel(l.workspace_id,coalesce((
   SELECT d.body FROM data.document d WHERE d.workspace_id=l.workspace_id AND d.id=l.document_id
     AND d.kind='report' AND app.report_projection(d.title,d.body)=l.content-'domain'),l.content),'report',NULL)
$$;
REVOKE ALL ON FUNCTION app.link_channel(app.public_report_link) FROM PUBLIC,cf_app,cf_worker;

DO $guard$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('app.report_state(uuid,uuid)','app.report_projection(d.title,d.body) IS NOT NULL',
    $q$(app.report_projection(d.title,d.body) IS NOT NULL AND app.report_channel(s.id,d.body,'report',s.customer_id))$q$),
   ('app.customer_reports(uuid,integer,text)','WHERE r.organization_id=team',
    $q$WHERE r.organization_id=team AND app.report_channel(s.id,d.body,'report',s.customer_id)$q$),
   ('app.create_report_link(uuid,uuid,text,text,text,bigint)','WHERE d.workspace_id=w AND d.id=doc',
    $q$WHERE d.workspace_id=w AND d.id=doc AND app.report_channel(w,d.body,'report',NULL)$q$),
   ('app.public_report_lookup(text)','AND l.id=link AND l.revoked_at IS NULL',
    'AND l.id=link AND l.revoked_at IS NULL AND app.link_channel(l)'),
   ('app.deliver_report_edition(uuid,text,text,bigint,jsonb)','WHERE d.workspace_id=e.workspace_id AND d.id=e.document_id',
    $q$WHERE d.workspace_id=e.workspace_id AND d.id=e.document_id AND app.report_channel(s.id,d.body,'report',NULL)$q$),
   ('app.report_edition_parts(uuid)',$q$x.kind='serp' AND x.observed_at>=lo$q$,
    $q$x.kind='serp' AND (x.source<>'provider' OR billing.keyword_permitted(s.id,x.order_id,'report',s.customer_id))
       AND x.observed_at>=lo$q$),
   ('app.report_edition_parts(uuid)',$q$WHERE a.workspace_id=s.id AND a.kind='answer'$q$,
    $q$WHERE a.workspace_id=s.id AND a.kind='answer' AND billing.visibility_permitted(s.id,a.id,'report',s.customer_id)$q$)
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF position(r.prior IN definition)=0 THEN RAISE EXCEPTION 'Unexpected report reader %',r.signature; END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $guard$;

-- The library can fill missing metrics from the domain profile. Recheck
-- that source as well as direct readings in both CSV and browser exports.
CREATE OR REPLACE FUNCTION data.keyword_csv(w uuid,ids uuid[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.workspace a WHERE a.id=w AND w=app.module_site('keywords',false)
   AND billing.keyword_export(w,a.customer_id,ids)
   AND NOT EXISTS(
     SELECT FROM data.domain_profile p JOIN LATERAL data.market_entities(w,p.id) e ON true
     JOIN data.domain_observation o ON o.id=e.last_observation_id AND o.source='purchase'
     JOIN data.keyword k ON k.workspace_id=w AND e.key=data.rank_fold(k.normalized) AND k.location=''
       AND e.market_key=lower(k.market)||'-'||k.language AND (ids IS NULL OR k.id=ANY(ids))
     WHERE p.organization_id=a.organization_id AND p.customer_id=a.customer_id
       AND e.kind IN ('keyword','gapKeyword') AND jsonb_typeof(e.value->'stats')='object'
       AND billing.market_permitted(o.workspace_id,o.document_id,'export',a.customer_id) IS NOT TRUE))
$$;

-- This decision is for a built-in download of an existing session view.
-- A reader token cannot request it or choose the contract recipient.
CREATE FUNCTION data.market_export(w uuid,q jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE recipient uuid; label text:=q->>'kind'; feature text; mod text; ids uuid[];
BEGIN
 feature:=CASE label WHEN 'report' THEN 'reports' WHEN 'keywords' THEN 'keywords'
   WHEN 'discovery' THEN 'keywords' WHEN 'area' THEN 'keywords' WHEN 'visibility' THEN 'visibility'
   WHEN 'links' THEN 'backlinks' WHEN 'backlinks' THEN 'backlinks' END;
 IF feature IS NULL OR app.module_site(feature,false) IS DISTINCT FROM w OR w IS NULL
   THEN RAISE insufficient_privilege; END IF;
 SELECT s.customer_id INTO STRICT recipient FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid;
 IF label IN ('keywords','visibility') THEN
   IF q ? 'ids' THEN
     ids:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(q->'ids'));
     IF cardinality(ids) NOT BETWEEN 1 AND 5000 THEN RETURN false; END IF;
   END IF;
   RETURN CASE WHEN label='keywords' THEN data.keyword_csv(w,ids)
     ELSE billing.visibility_export(w,recipient,ids) END;
 ELSIF label='discovery' THEN
   RETURN billing.discovery_export(w,(q->>'run')::uuid,ARRAY(SELECT value FROM jsonb_array_elements_text(q->'keys')));
 ELSIF label='area' THEN
   RETURN EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=(q->>'id')::uuid
     AND d.version=(q->>'revision')::int AND d.kind='areaMeasurement'
     AND NOT EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=w AND d.id=ANY(r.documents)));
 ELSIF label IN ('report','links') THEN
   RETURN EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.id=(q->>'id')::uuid
     AND d.version=(q->>'revision')::int AND CASE WHEN label='report' THEN d.kind='report'
       AND app.report_channel(w,d.body,'export',recipient)
     ELSE d.kind='marketLinks' AND billing.market_permitted(w,d.id,'export',recipient) END);
 END IF;
 mod:=CASE q->>'table' WHEN 'domains' THEN 'referrers' WHEN 'merged' THEN 'referrers'
   WHEN 'links' THEN 'links' WHEN 'pages' THEN 'linkPages' WHEN 'anchors' THEN 'anchors' END;
 IF mod IS NULL OR q->>'domain' IS NULL THEN RETURN false; END IF;
 -- Check the displayed day, not the next older list after a revocation.
 -- Comparison views can include losses from the previous distinct day.
 RETURN (SELECT max(src.observed_day)=q->>'date' AND bool_and(src.source='library'
     OR billing.market_permitted(src.workspace_id,src.document_id,'export',recipient) IS TRUE) FROM (
   SELECT o.*,dense_rank() OVER (ORDER BY o.observed_day DESC) AS day_no
   FROM data.domain_seen(w,q->>'domain') o
    WHERE o.module=mod AND o.erased_at IS NULL AND o.compacted_at IS NULL
      AND o.observed_day<=q->>'date'
 ) src WHERE src.day_no<=CASE WHEN q->>'table' IN ('links','merged','domains') THEN 2 ELSE 1 END) IS TRUE;
END $$;
REVOKE ALL ON FUNCTION data.market_export(uuid,jsonb) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.market_export(uuid,jsonb) TO cf_app;
