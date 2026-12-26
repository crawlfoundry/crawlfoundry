-- Data bought through Connect may be read by programs where the agreement of the
-- supplier covers it. That agreement is with Crawl Foundry. The relay therefore
-- states for each product of a link on which ways the data may leave the
-- installation and signs it. Without a statement nothing leaves, as before.

-- ---- Crawl Foundry ----------------------------------------------------------
CREATE INDEX connect_sale_account ON billing.connect_sale(grant_id,product,account_hash) WHERE product IS NOT NULL;
-- A way counts only if the agreement covers it for the account that sells now and
-- for every account this link has bought from. Earlier purchases are therefore
-- covered as well, and a change of the account never opens foreign data.
CREATE FUNCTION billing.connect_link_uses(gid uuid,installation_id uuid,key text,offers jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=billing.now_ms(); open_end constant bigint:=9007199254740991;
BEGIN
 IF session_user<>'cf_app' OR billing.connect_signer(gid,installation_id,key) IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH source AS (
   SELECT o->>'product' AS product,o->>'accountHash' AS account FROM jsonb_array_elements(offers) o WHERE o->>'supplier'='dataforseo'
   UNION SELECT s.product,s.account_hash FROM billing.connect_sale s WHERE s.grant_id=gid AND s.product IS NOT NULL
     AND s.supplier='dataforseo' AND s.state NOT IN ('failed','denied')
  ), covered AS (
   SELECT s.product,w.way,e.ends FROM source s CROSS JOIN unnest(ARRAY['api','mcp','report','export','reuse']) w(way)
    LEFT JOIN LATERAL (SELECT max(coalesce(a.ends_at,open_end)) AS ends FROM billing.supplier_agreement a
      WHERE a.channel='connect' AND a.supplier='dataforseo' AND a.account_hash=s.account
       AND billing.agreement_covers('connect','dataforseo',s.account,s.product,w.way,a.id::text)) e ON true
  ), way AS (
   SELECT product,way,bool_and(ends IS NOT NULL) AS allowed,min(ends) AS ends FROM covered GROUP BY product,way
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('link',gid,'product',p.product,'at',at_ms,'uses',p.uses,'until',p.until) ORDER BY p.product),'[]')
  FROM (SELECT product,coalesce(jsonb_agg(way ORDER BY way) FILTER(WHERE allowed),'[]') AS uses,
     nullif(min(ends) FILTER(WHERE allowed),open_end) AS until FROM way GROUP BY product) p);
END $$;

-- ---- The installation -------------------------------------------------------
-- Every change of a statement is kept with its signature, so it can be shown later
-- what applied when something was bought or passed on. The newest one counts.
CREATE TABLE billing.connect_use (
 grant_id uuid NOT NULL REFERENCES billing.connect_grant(id),
 product text NOT NULL CHECK (product~'^[a-zA-Z][a-zA-Z0-9._-]{1,63}$'),
 stated_at bigint NOT NULL CHECK (stated_at>0),
 -- Exactly as stated, so that the signature can be checked again.
 uses text[] NOT NULL CHECK (array_position(uses,NULL) IS NULL AND cardinality(uses)<=20),
 until bigint CHECK (until>0),
 signature text NOT NULL CHECK (length(signature) BETWEEN 40 AND 200),
 received_at bigint NOT NULL,
 PRIMARY KEY(grant_id,product,stated_at)
);
ALTER TABLE billing.connect_use ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.connect_use FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.connect_use TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.connect_use FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER immutable_connect_use BEFORE UPDATE OR DELETE ON billing.connect_use
 FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting();
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'billing.connect_use','shared',NULL,NULL,NULL,'{}'::jsonb,'installation' FROM app.erasure_rule;

-- When Crawl Foundry last stated anything, also if nothing had changed. Contacts overlap:
-- a slow one must not bring back what a newer one has already closed.
ALTER TABLE billing.connect_local ADD COLUMN stated_at bigint CHECK (stated_at>0);
-- The caller has checked the signatures. A repeated statement is not stored again,
-- an older one never replaces a newer one.
CREATE FUNCTION billing.connect_local_uses(gid uuid,list jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stated bigint:=(SELECT max((u#>>'{use,at}')::bigint) FROM jsonb_array_elements(list) u);
BEGIN
 IF session_user NOT IN ('cf_app','cf_worker') OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.connect_grant WHERE id=gid AND side='local' AND term=2 AND revoked_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 UPDATE billing.connect_local l SET stated_at=stated WHERE l.grant_id=gid AND stated>coalesce(l.stated_at,0);
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO billing.connect_use(grant_id,product,stated_at,uses,until,signature,received_at)
 SELECT gid,n.product,n.stated_at,n.uses,n.until,n.signature,billing.now_ms()
 FROM (SELECT u#>>'{use,product}' AS product,(u#>>'{use,at}')::bigint AS stated_at,(u#>>'{use,until}')::bigint AS until,
    ARRAY(SELECT jsonb_array_elements_text(u#>'{use,uses}')) AS uses,u->>'signature' AS signature
   FROM jsonb_array_elements(list) u) n
  LEFT JOIN LATERAL (SELECT x.stated_at,x.uses,x.until FROM billing.connect_use x WHERE x.grant_id=gid AND x.product=n.product
   ORDER BY x.stated_at DESC LIMIT 1) o ON true
 WHERE o.stated_at IS NULL OR (n.stated_at>o.stated_at AND (n.uses,n.until) IS DISTINCT FROM (o.uses,o.until));
END $$;
-- The names under which purchases over a link store its account: market data and
-- research (installationAccount), keywords and local grids (rateScope).
CREATE FUNCTION billing.connect_accounts(link uuid) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY[h,billing.cloud_metrics_profile((substr(h,1,8)||'-'||substr(h,9,4)||'-8'||substr(h,14,3)||'-a'||substr(h,18,3)||'-'||substr(h,21,12))::uuid)]
 FROM (SELECT encode(sha256(convert_to('["dataforseo/installation/v1","'||link||'","connect.'||link||'"]','UTF8')),'hex') AS h) a
$$;
CREATE FUNCTION billing.connect_covers(account text,wanted text,way text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_grant g CROSS JOIN LATERAL (SELECT x.uses,x.until FROM billing.connect_use x
    WHERE x.grant_id=g.id AND x.product=wanted ORDER BY x.stated_at DESC LIMIT 1) u
  WHERE g.side='local' AND g.term=2 AND way=ANY(u.uses) AND (u.until IS NULL OR u.until>billing.now_ms())
   AND account=ANY(billing.connect_accounts(g.id)))
$$;

-- Next to the single approvals and the own agreement of the installation.
DO $change$
DECLARE target constant regprocedure:='billing.supplier_permitted(uuid,uuid,uuid,text,text,text,uuid,uuid)';
 source text:=pg_get_functiondef(target); prior constant text:=$old$OR ($7 IS NOT NULL AND EXISTS(SELECT FROM app.installation i WHERE i.epoch=$3)$old$;
BEGIN
 IF cardinality(string_to_array(source,prior))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 EXECUTE replace(source,prior,$new$OR ($6 IN ('api','mcp','report','export','reuse') AND $7 IS NOT NULL AND $8 IS NULL
    AND EXISTS(SELECT FROM app.installation i WHERE i.epoch=$3 AND i.enabled) AND billing.connect_covers($4,$5,$6))
  $new$||prior);
END $change$;

REVOKE ALL ON FUNCTION billing.connect_link_uses(uuid,uuid,text,jsonb),billing.connect_local_uses(uuid,jsonb),
 billing.connect_accounts(uuid),billing.connect_covers(text,text,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.connect_link_uses(uuid,uuid,text,jsonb) TO cf_app;
GRANT EXECUTE ON FUNCTION billing.connect_local_uses(uuid,jsonb) TO cf_app,cf_worker;
