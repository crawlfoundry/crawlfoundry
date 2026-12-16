-- No credential is upgraded. The only application path that can add the
-- extra permission must create a fresh, one-hour, zero-cost grant first.
ALTER TABLE app.market_reader FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.market_reader TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION app.issue_market_reader(subject text,w uuid,channel text,label text,endpoint text,
 fingerprint text,request_key uuid,confirmed_domain text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE issued jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RAISE insufficient_privilege; END IF;
 issued:=app.issue_reader(subject,w,channel,label,endpoint,fingerprint,request_key);
 IF issued ? 'id' THEN
   -- The workspace is still locked by issue_reader. A stale confirmation
   -- rolls back the complete issuance, including the base grant.
   IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND domain=confirmed_domain)
   THEN RAISE insufficient_privilege; END IF;
   INSERT INTO app.market_reader(grant_id) VALUES((issued->>'id')::uuid);
 END IF;
 RETURN issued;
END $$;

CREATE FUNCTION app.reader_scopes(w uuid)
RETURNS TABLE(id uuid,kind text,client text,resource text,expires bigint,market boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id,g.kind,g.client,g.resource,g.expires,m.grant_id IS NOT NULL
 FROM app.list_readers(w) g LEFT JOIN app.market_reader m ON m.grant_id=g.id
 ORDER BY g.expires DESC,g.id
$$;

-- Ordinary document RLS and the interactive module checks remain unchanged.
-- Re-evaluate the exact workspace, credential and enabled modules on every page.
CREATE FUNCTION app.market_kinds(w uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(
   SELECT k.label FROM (VALUES ('domainSnapshot'),('marketLinks')) k(label)
   CROSS JOIN app.organization o CROSS JOIN app.installation i
   WHERE session_user='cf_app' AND app.permits(w,false) AND o.id=app.config('org')::uuid
     AND data.document_module(k.label)=ANY(app.features())
     AND NOT data.document_module(k.label)=ANY(i.disabled_modules||o.disabled_modules)
     AND (app.config('credential')::jsonb->>'kind'='session' OR EXISTS(
       SELECT FROM app.identity() a JOIN app.market_reader m ON a.binding='grant:'||m.grant_id::text
       WHERE a.granted_site=w AND a.granted_org=o.id))
 )
$$;

-- Project only rank evidence. Other imported fields such as provider scores,
-- prices, traffic estimates, notes and document titles are not part of this grant.
CREATE FUNCTION data.market_hits(hits jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
   'position',hit->'position','absolute',hit->'absolute','url',hit->'url')) ORDER BY n),'[]'::jsonb)
 FROM jsonb_array_elements(hits) WITH ORDINALITY AS results(hit,n)
$$;

CREATE FUNCTION data.market_page(w uuid,label text,doc uuid,skip_rows integer,take_rows integer)
RETURNS TABLE(id uuid,version integer,snapshot jsonb,observed integer,items jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (label=ANY(app.market_kinds(w)) AND skip_rows BETWEEN 0 AND 999999999
    AND take_rows BETWEEN 1 AND 10) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY
 SELECT d.id,d.version,jsonb_strip_nulls(jsonb_build_object(
   'domain',d.body->'domain','date',d.body->'date','source',d.body->'source',
   'sourceVersion',d.body->'sourceVersion','origin',d.body->'origin','partial',d.body->'partial',
   'delivery',CASE WHEN d.body->>'delivery'='library' THEN 'library' END,
   'total',d.body->'total','depth',d.body->'depth'
 )) || jsonb_build_object('market',jsonb_build_object(
   'market',d.body#>'{market,market}','language',d.body#>'{market,language}',
   'engine',d.body#>'{market,engine}','device',d.body#>'{market,device}',
   'location',d.body#>'{market,location}')),
   jsonb_array_length(entries),
   CASE WHEN doc IS NULL THEN '[]'::jsonb ELSE (
     SELECT coalesce(jsonb_agg(CASE WHEN label='domainSnapshot' THEN
       jsonb_strip_nulls(jsonb_build_object('phrase',r->'phrase',
         'organic',data.market_hits(r->'organic'),'paid',data.market_hits(r->'paid')))
     ELSE jsonb_build_object('from',r->'from','to',r->'to','anchor',r->'anchor',
       'follow',r->'follow','first',r->'first','lost',r->'lost','status',r->'status') END
       ORDER BY n),'[]'::jsonb)
     FROM generate_series(skip_rows,least(skip_rows+take_rows,jsonb_array_length(entries))-1) n
     CROSS JOIN LATERAL (VALUES (entries->n)) row_data(r)
   ) END
 FROM data.document d CROSS JOIN LATERAL (VALUES (d.body->(CASE label WHEN 'marketLinks' THEN 'links' ELSE 'rows' END))) content(entries)
 WHERE d.workspace_id=w AND d.kind=label AND (doc IS NULL OR d.id=doc)
 ORDER BY d.body->>'date' DESC,d.updated_at DESC,d.id
 LIMIT CASE WHEN doc IS NULL THEN take_rows+1 ELSE 1 END
 OFFSET CASE WHEN doc IS NULL THEN skip_rows ELSE 0 END;
END $$;

GRANT EXECUTE ON FUNCTION app.issue_market_reader(text,uuid,text,text,text,text,uuid,text),
 app.reader_scopes(uuid),app.market_kinds(uuid),data.market_page(uuid,text,uuid,integer,integer) TO cf_app;
