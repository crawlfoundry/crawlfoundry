-- The consent for connected programs belongs to one supplier (docs/adr/0022-data-suppliers.md). The one
-- for DataForSEO stays as it is, the one for the second supplier starts switched off. Neither of them
-- opens the data of the other. A new key or a removed account ends it.
ALTER TABLE billing.supplier_agreement DROP CONSTRAINT supplier_agreement_consent;
ALTER TABLE billing.supplier_agreement ADD CONSTRAINT supplier_agreement_consent CHECK (CASE WHEN confirmed_by IS NULL
  THEN wording IS NULL AND revoked_by IS NULL AND NOT 'all'=ANY(products)
  ELSE coalesce(length(wording) BETWEEN 1 AND 2000,false) AND channel='selfhost' AND supplier IN ('dataforseo','seranking')
   AND products=ARRAY['all'] AND uses=ARRAY['api','mcp'] AND ends_at IS NULL AND (revoked_by IS NULL OR revoked_at IS NOT NULL) END);
DROP INDEX billing.supplier_agreement_one_consent;
CREATE UNIQUE INDEX supplier_agreement_one_consent ON billing.supplier_agreement(epoch,supplier)
 WHERE confirmed_by IS NOT NULL AND revoked_at IS NULL;

CREATE FUNCTION billing.installation_account(k text,id uuid) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to('["'||k||'/installation/v1","'||id::text||'"]','UTF8')),'hex') $$;

-- Every text below has to be in its function exactly once.
CREATE FUNCTION pg_temp.amend(target regprocedure,marker text,next text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE source text:=pg_get_functiondef(target);
BEGIN
 IF cardinality(string_to_array(source,marker)) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 EXECUTE replace(source,marker,next);
END $$;
SELECT pg_temp.amend('app.supplier_binding(text)',
 $q$encode(sha256(convert_to('["'||k||'/installation/v1","'||p.grant_id::text||'"]','UTF8')),'hex')$q$,
 $q$billing.installation_account(k,p.grant_id)$q$);

-- The account of a supplier that pays now. NULL: none is connected here, or Crawl Foundry sells the data.
CREATE FUNCTION billing.supplier_account(k text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE k WHEN 'dataforseo' THEN billing.own_account() WHEN 'seranking' THEN app.supplier_binding(k)->>'accountHash' END $$;
SELECT pg_temp.amend('billing.agreement_covers(text,text,text,text,text,text)',
 'ELSE a.account_hash=billing.own_account() AND p_account=ANY(billing.account_names(a.account_hash)) END',
 'WHEN a.supplier=''dataforseo'' THEN a.account_hash=billing.own_account() AND p_account=ANY(billing.account_names(a.account_hash))
       ELSE a.account_hash=billing.supplier_account(a.supplier) AND p_account=a.account_hash END');
SELECT pg_temp.amend('billing.guard_supplier_agreement()','billing.own_account()','billing.supplier_account(NEW.supplier)');

-- An account of the second supplier has no login. Another key may be another contract, so it counts as
-- another account and what the old one bought stays closed to programs.
CREATE FUNCTION billing.renew_account() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN NEW.grant_id:=gen_random_uuid(); RETURN NEW; END $$;
CREATE TRIGGER renew_account BEFORE UPDATE ON app.provider_setting FOR EACH ROW
 WHEN (OLD.kind='seranking' AND NEW.sealed IS DISTINCT FROM OLD.sealed) EXECUTE FUNCTION billing.renew_account();

-- Ends the open consents for one supplier except the one of an account that stays.
CREATE FUNCTION billing.end_consent(who text,k text,kept text,entry text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH ended AS (UPDATE billing.supplier_agreement a SET revoked_at=a.created_at,revoked_by=who
   WHERE a.confirmed_by IS NOT NULL AND a.revoked_at IS NULL AND a.supplier=k AND a.account_hash IS DISTINCT FROM kept RETURNING a.id)
 INSERT INTO app.system_event(at,event,actor,target) SELECT billing.now_ms(),entry,who,e.id FROM ended e $$;
CREATE OR REPLACE FUNCTION billing.follow_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF current_setting('cf.supply_change',true) IS DISTINCT FROM 'on' THEN
   PERFORM billing.end_consent(app.mail_operator(),OLD.kind,CASE WHEN TG_OP='UPDATE' THEN CASE OLD.kind
     WHEN 'dataforseo' THEN billing.account_name(NEW.grant_id::text,NEW.settings->>'login')
     ELSE billing.installation_account(OLD.kind,NEW.grant_id) END END,'program_consent_lapsed');
 END IF;
 RETURN NULL;
END $$;
DROP TRIGGER follow_account ON app.provider_setting;
CREATE TRIGGER follow_account AFTER UPDATE OR DELETE ON app.provider_setting FOR EACH ROW
 WHEN (OLD.kind IN ('dataforseo','seranking')) EXECUTE FUNCTION billing.follow_account();
SELECT pg_temp.amend(target,'IF k=''dataforseo'' THEN PERFORM billing.lock_consent();','IF k IN (''dataforseo'',''seranking'') THEN PERFORM billing.lock_consent();')
FROM unnest(ARRAY['app.store_provider_setting(text,int,jsonb,text,text)','app.remove_provider_setting(text,int)']::regprocedure[]) target;

-- For the window of one supplier. NULL: there is no own account to decide about.
CREATE FUNCTION app.program_consent(k text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL OR (k IN ('dataforseo','seranking')) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF app.service_mode() IS DISTINCT FROM 'selfhost' OR app.supply_source('data') IS DISTINCT FROM 'own_key'
   OR (k<>'dataforseo' AND billing.supplier_account(k) IS NULL) THEN RETURN NULL; END IF;
 RETURN EXISTS(SELECT FROM billing.supplier_agreement a WHERE a.confirmed_by IS NOT NULL AND a.revoked_at IS NULL
   AND a.supplier=k AND a.epoch=app.config('epoch')::uuid AND a.account_hash=billing.supplier_account(k));
END $$;
CREATE OR REPLACE FUNCTION app.program_consent() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ SELECT app.program_consent('dataforseo') $$;
CREATE FUNCTION app.set_program_consent(k text,allowed boolean,expected integer,sentence text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); current_version integer; account text; made uuid;
BEGIN
 IF allowed IS NULL OR (k IN ('dataforseo','seranking')) IS NOT TRUE OR app.service_mode() IS DISTINCT FROM 'selfhost'
   OR app.supply_source('data') IS DISTINCT FROM 'own_key' THEN RAISE insufficient_privilege; END IF;
 IF NOT allowed THEN
   PERFORM billing.end_consent(who,k,NULL,'program_consent_withdrawn');
   RETURN 'ok';
 END IF;
 PERFORM billing.lock_consent();
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.'||k));
 SELECT p.version INTO current_version FROM app.provider_setting p WHERE p.kind=k;
 IF NOT FOUND THEN RETURN 'not_configured'; END IF;
 IF current_version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 account:=billing.supplier_account(k);
 PERFORM billing.end_consent(who,k,account,'program_consent_lapsed');
 IF EXISTS(SELECT FROM billing.supplier_agreement a WHERE a.confirmed_by IS NOT NULL AND a.revoked_at IS NULL
   AND a.supplier=k AND a.epoch=app.config('epoch')::uuid) THEN RETURN 'ok'; END IF;
 INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at,wording,confirmed_by)
 VALUES(app.config('epoch')::uuid,'selfhost',k,account,ARRAY['all'],ARRAY['api','mcp'],'program-consent',
   encode(sha256(convert_to(sentence,'UTF8')),'hex'),billing.now_ms(),1,sentence,who) RETURNING id INTO made;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(billing.now_ms(),'program_consent_given',who,made);
 RETURN 'ok';
END $$;
CREATE OR REPLACE FUNCTION app.set_program_consent(allowed boolean,expected integer,sentence text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.set_program_consent('dataforseo',allowed,expected,sentence) $$;
DROP FUNCTION billing.end_consent(text,text,text);

-- A purchase of a program needs the consent for every supplier in it, with the price, when it is
-- confirmed and before each request (jobs.agent_may_send).
SELECT pg_temp.amend('jobs.agent_shares(app.access_grant,uuid,jsonb,jsonb)',
 $q$WHERE coalesce(x.supplier,'dataforseo')='dataforseo' AND$q$,
 $q$WHERE x.supplier='seranking' AND billing.agreement_covers('selfhost',x.supplier,coalesce(x.account_hash,''),x.product,g.kind) IS NOT TRUE
    OR coalesce(x.supplier,'dataforseo')='dataforseo' AND$q$);
-- Which consent a refused purchase lacks, so the answer can say who has to allow what.
CREATE FUNCTION jobs.refused_share(g app.access_grant,quotes jsonb,needs jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT '{"error":"not_shared"}'::jsonb||CASE WHEN EXISTS(SELECT FROM (
   SELECT n.supplier,n.product,n.account_hash FROM jsonb_array_elements(quotes) q
     CROSS JOIN LATERAL billing.order_needs(q->>'source',g.organization_id,(q->>'id')::uuid) n
   UNION ALL SELECT n->>'supplier',n->>'product',n->>'account' FROM jsonb_array_elements(needs) n) x
  WHERE x.supplier='seranking' AND billing.agreement_covers('selfhost',x.supplier,coalesce(x.account_hash,''),x.product,g.kind) IS NOT TRUE)
  THEN '{"supplier":"seranking"}'::jsonb ELSE '{}' END $$;
REVOKE ALL ON FUNCTION jobs.refused_share(app.access_grant,jsonb,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;
SELECT pg_temp.amend(v.target::regprocedure,'''{"error":"not_shared"}''',v.next) FROM (VALUES
 ('jobs.save_agent_offer(uuid,jsonb)','jobs.refused_share(g,offer->''quotes'',offer->''needs'')'),
 ('jobs.take_agent_offer(uuid,uuid)','jobs.refused_share((SELECT g FROM app.access_grant g WHERE g.id=o.grant_id),o.terms->''quotes'',o.terms->''needs'')'),
 ('jobs.price_agent_approval(uuid,integer,jsonb)','jobs.refused_share(g,offer->''quotes'',offer->''needs'')'),
 ('jobs.take_agent_approval(uuid,integer,uuid,integer,text)','jobs.refused_share(jobs.connection_buys(o),o.answer->''quotes'',o.answer->''needs'')')) v(target,next);
-- New phrases are priced once more while the confirmed purchase runs. The budget of the connection and
-- the frame of the purchase hold the money at admission. They are no limits that somebody reads here.
SELECT pg_temp.amend('data.discovery_limits(uuid)','AND b.maximum<2147483647','AND b.maximum<2147483647 AND b.kind NOT IN (''grant'',''purchase'')');
-- Whether programs may buy one kind of data from the second supplier. NULL: it is not connected.
CREATE FUNCTION data.supplier_shared(w uuid,product text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.agreement_covers('selfhost','seranking',b.account,product,'api') AND billing.agreement_covers('selfhost','seranking',b.account,product,'mcp')
 FROM (SELECT billing.supplier_account('seranking') AS account) b WHERE b.account IS NOT NULL AND w=app.module_site('keywords',false) $$;

-- Whose account bought a domain or a link list. Without a name it stays in the app.
ALTER TABLE data.supplier_domain ADD COLUMN account_hash text CONSTRAINT supplier_domain_account CHECK (account_hash~'^[0-9a-f]{64}$');
ALTER TABLE data.supplier_links ADD COLUMN account_hash text CONSTRAINT supplier_links_account CHECK (account_hash~'^[0-9a-f]{64}$');
UPDATE data.supplier_domain d SET account_hash=t.plan#>>'{binding,accountHash}' FROM data.discovery_task t WHERE t.id=d.task_id;
UPDATE data.supplier_links l SET account_hash=t.plan#>>'{binding,accountHash}' FROM data.discovery_task t WHERE t.id=l.purchase;
SELECT pg_temp.amend('data.save_supplier_domain'::regproc,v.marker,v.next) FROM (VALUES
 (1,'INSERT INTO data.supplier_domain(','INSERT INTO data.supplier_domain(account_hash,'),
 (2,'VALUES(t.organization_id','VALUES(t.plan#>>''{binding,accountHash}'',t.organization_id')) v(step,marker,next);
SELECT pg_temp.amend('data.save_supplier_links'::regproc,v.marker,v.next) FROM (VALUES
 (1,'INSERT INTO data.supplier_links(','INSERT INTO data.supplier_links(account_hash,'),
 (2,'SELECT t.workspace_id,t.organization_id','SELECT t.plan#>>''{binding,accountHash}'',t.workspace_id,t.organization_id')) v(step,marker,next);
SELECT pg_temp.amend('data.supplied_domain(uuid,uuid,text,text)',$q$AND d.supplier='seranking'$q$,
 $q$AND d.supplier='seranking' AND billing.supplier_released(d.supplier,coalesce(d.account_hash,''),'domainSnapshot')$q$);
DROP POLICY supplier_links_read ON data.supplier_links;
CREATE POLICY supplier_links_read ON data.supplier_links FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('backlinks',false)) AND organization_id=(SELECT app.config('org')::uuid)
   AND ((SELECT app.channel())='app' OR billing.supplier_released(supplier,coalesce(account_hash,''),'marketLinks')));

-- What a program does not get, so a value that is missing never looks like one nobody bought. leads: the
-- app shows the figures of the second supplier for this keyword, so nobody else's may stand in for them.
CREATE FUNCTION data.withheld_supplied_keywords(w uuid) RETURNS TABLE(keyword_id uuid,leads boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH refused AS MATERIALIZED (
   SELECT a.* FROM (SELECT DISTINCT m.supplier,m.account_hash,'keywordMetrics' AS product FROM data.supplier_metric m WHERE m.workspace_id=w
     UNION ALL SELECT DISTINCT i.supplier,i.account_hash,'keywordDiscovery' FROM data.supplier_idea i WHERE i.workspace_id=w) a
   WHERE NOT billing.supplier_released(a.supplier,a.account_hash,a.product))
 SELECT x.id,app.leading_supplier(w,'keywordMetrics')=x.supplier AND NOT EXISTS(SELECT FROM data.keyword_reading r
     WHERE r.workspace_id=w AND r.keyword_id=x.id AND r.kind='metrics' AND r.source<>'provider' AND r.observed_at>x.observed_at)
 FROM (SELECT DISTINCT ON (y.id) y.* FROM (SELECT k.id,v.supplier,v.account_hash,v.observed_at,'keywordMetrics' AS product
   FROM data.keyword k JOIN data.keyword o ON o.workspace_id=k.workspace_id AND o.normalized=k.normalized AND o.market=k.market
     AND o.language=k.language AND o.engine=k.engine AND o.location=k.location
   JOIN data.supplier_metric v ON v.workspace_id=o.workspace_id AND v.keyword_id=o.id AND v.value IS NOT NULL
   WHERE k.workspace_id=w AND k.location=''
   UNION ALL SELECT k.id,i.supplier,i.account_hash,i.measured_at,'keywordDiscovery' FROM data.keyword k JOIN data.supplier_idea i
     ON i.workspace_id=k.workspace_id AND i.market=k.market AND i.language=k.language AND i.key=data.rank_fold(k.normalized) AND i.volume IS NOT NULL
   WHERE k.workspace_id=w AND k.location='') y ORDER BY y.id,y.observed_at DESC) x
 JOIN refused f ON f.supplier=x.supplier AND f.account_hash=x.account_hash AND f.product=x.product
 WHERE app.channel() IN ('api','mcp') AND w=app.module_site('keywords',false) $$;
-- The parts of a domain (domainSnapshot, in one country) or of its links (marketLinks) whose newest list
-- is not released. Each follows its reader, or a closed list of another website of the customer would look like
-- one nobody bought: domains belong to the customer (data.supplied_domain), links to one website (supplier_links_read).
CREATE FUNCTION data.withheld_supplied_parts(w uuid,team uuid,product text,target text,region text) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT x.part FROM (
   SELECT DISTINCT ON (d.part) d.part,d.supplier,d.account_hash FROM data.domain_visible(w) v JOIN data.supplier_domain d
     ON d.organization_id=v.organization_id AND d.customer_id=v.customer_id
   JOIN app.workspace a ON a.id=d.workspace_id AND a.organization_id=v.organization_id AND a.customer_id=v.customer_id
   WHERE product='domainSnapshot' AND v.words AND v.organization_id=team AND d.domain=target AND d.market=region
   ORDER BY d.part,d.observed_at DESC,d.task_id) x
 WHERE NOT billing.supplier_released(x.supplier,coalesce(x.account_hash,''),product)
 UNION ALL
 SELECT y.part FROM (
   SELECT DISTINCT ON (l.part) l.part,l.supplier,l.account_hash FROM data.supplier_links l
   WHERE product='marketLinks' AND l.workspace_id=w AND w=app.module_site('backlinks',false) AND l.organization_id=team
     AND team=app.config('org')::uuid AND l.domain=target AND l.first_row=0
   ORDER BY l.part,l.observed_at DESC,l.purchase DESC) y
 WHERE NOT billing.supplier_released(y.supplier,coalesce(y.account_hash,''),product) $$;

REVOKE ALL ON FUNCTION billing.installation_account(text,uuid),billing.supplier_account(text),billing.renew_account(),
 billing.end_consent(text,text,text,text),app.program_consent(text),app.set_program_consent(text,boolean,integer,text),
 data.supplier_shared(uuid,text),data.withheld_supplied_keywords(uuid),data.withheld_supplied_parts(uuid,uuid,text,text,text)
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.program_consent(text),app.set_program_consent(text,boolean,integer,text),data.supplier_shared(uuid,text),
 data.withheld_supplied_keywords(uuid),data.withheld_supplied_parts(uuid,uuid,text,text,text) TO cf_app;
-- Answers about keywords name what is missing of this supplier themselves, all others count it as metrics.
SELECT pg_temp.amend('jobs.withheld_keyword_data(uuid)','SELECT ''metrics'' WHERE data.second_volumes_held(w)',
 'SELECT ''second_metrics'' WHERE data.second_volumes_held(w)');
DROP FUNCTION pg_temp.amend(regprocedure,text,text);
