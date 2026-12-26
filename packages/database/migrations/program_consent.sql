-- The administrator of a self-hosted installation confirms that the contract with DataForSEO lets
-- connected programs read and buy its data (docs/adr/0020-agent-access.md). The consent is a row of
-- billing.supplier_agreement like every other agreement and nothing else decides beside it. It covers
-- only the own account of the installation, only api and mcp, and it lasts until it is withdrawn.
ALTER TABLE billing.supplier_agreement ADD COLUMN wording text,ADD COLUMN confirmed_by text,ADD COLUMN revoked_by text;
-- 'all': whatever the account bought. A recorded contract names its products.
ALTER TABLE billing.supplier_agreement ADD CONSTRAINT supplier_agreement_consent CHECK (CASE WHEN confirmed_by IS NULL
  THEN wording IS NULL AND revoked_by IS NULL AND NOT 'all'=ANY(products)
  ELSE coalesce(length(wording) BETWEEN 1 AND 2000,false) AND channel='selfhost' AND supplier='dataforseo' AND products=ARRAY['all']
   AND uses=ARRAY['api','mcp'] AND ends_at IS NULL AND (revoked_by IS NULL OR revoked_at IS NOT NULL) END);
CREATE UNIQUE INDEX supplier_agreement_one_consent ON billing.supplier_agreement(epoch) WHERE confirmed_by IS NOT NULL AND revoked_at IS NULL;

-- The two names under which purchases store one account: market data, research and answers
-- (installationAccount), keywords and local grids (rateScope).
CREATE FUNCTION billing.account_names(account text) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY[account,billing.cloud_metrics_profile((substr(account,1,8)||'-'||substr(account,9,4)||'-8'||substr(account,14,3)||'-a'
   ||substr(account,18,3)||'-'||substr(account,21,12))::uuid)]
$$;
CREATE FUNCTION billing.account_name(id text,login text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to('["dataforseo/installation/v1",'||to_json(id)||','||to_json(login)||']','UTF8')),'hex')
$$;
CREATE OR REPLACE FUNCTION billing.connect_accounts(link uuid) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.account_names(billing.account_name(link::text,'connect.'||link))
$$;
-- The own supplier account that pays now. NULL: Crawl Foundry sells the data, or no account is stored here.
CREATE FUNCTION billing.own_account() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.account_name(p.grant_id::text,p.settings->>'login') FROM app.provider_setting p
 WHERE p.kind='dataforseo' AND NOT app.connect_login(p.settings->>'login')
   AND app.service_mode()='selfhost' AND app.supply_source('data')='own_key'
$$;

CREATE OR REPLACE FUNCTION billing.agreement_covers(p_channel text,p_supplier text,p_account text,p_product text,p_use text,
 p_reference text DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.supplier_agreement a JOIN app.installation i ON i.epoch=a.epoch
   CROSS JOIN LATERAL (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms) t
   WHERE a.channel=p_channel AND a.supplier=p_supplier
     -- A consent counts while its account is the one of this installation, then also for what was bought before.
     AND CASE WHEN a.confirmed_by IS NULL THEN a.account_hash=p_account AND (p_product IS NULL OR p_product=ANY(a.products))
       ELSE a.account_hash=billing.own_account() AND p_account=ANY(billing.account_names(a.account_hash)) END
     AND billing.channel_served(i.service_mode,a.channel) AND i.enabled AND NOT i.paused
     AND (p_use IS NULL OR p_use=ANY(a.uses))
     AND (p_reference IS NULL OR p_reference IN (a.reference,a.id::text))
     AND a.revoked_at IS NULL AND a.starts_at<=t.now_ms AND (a.ends_at IS NULL OR a.ends_at>t.now_ms))
$$;

-- The command line records contracts, but never a consent. A consent comes from the administrator who
-- is signed in to the app, and only for the account of now.
CREATE OR REPLACE FUNCTION billing.guard_supplier_agreement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF TG_OP='DELETE' OR session_user NOT IN ('cf_migrate','cf_app') OR (session_user='cf_app' AND NEW.confirmed_by IS NULL) THEN
   RAISE insufficient_privilege; END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
      OR to_jsonb(OLD)-ARRAY['revoked_at','revoked_by']<>to_jsonb(NEW)-ARRAY['revoked_at','revoked_by']
      OR NEW.revoked_by IS DISTINCT FROM (CASE WHEN session_user='cf_app' THEN app.operator_actor() END) THEN RAISE insufficient_privilege; END IF;
   NEW.revoked_at:=at_ms;
   RETURN NEW;
 END IF;
 IF NEW.revoked_at IS NOT NULL OR coalesce(NEW.ends_at<=at_ms,false)
    OR NOT EXISTS(SELECT FROM app.installation i WHERE i.epoch=NEW.epoch AND i.enabled
      AND billing.channel_served(i.service_mode,NEW.channel)) THEN RAISE insufficient_privilege; END IF;
 IF NEW.confirmed_by IS NOT NULL AND (session_user<>'cf_app' OR NEW.confirmed_by IS DISTINCT FROM app.operator_actor()
    OR NEW.account_hash IS DISTINCT FROM billing.own_account()) THEN RAISE insufficient_privilege; END IF;
 NEW.created_at:=at_ms;
 RETURN NEW;
END $$;

-- Whoever changes the account takes this lock before the one of the account. A purchase of a program
-- that is just being sent holds it too (jobs.agent_may_send), so nothing leaves after a withdrawal.
CREATE FUNCTION billing.lock_consent() RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT FROM billing.supplier_agreement a WHERE a.confirmed_by IS NOT NULL AND a.revoked_at IS NULL ORDER BY a.id FOR UPDATE $$;
-- Ends every open consent except the one of an account that stays.
CREATE FUNCTION billing.end_consent(who text,kept text,entry text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH ended AS (UPDATE billing.supplier_agreement a SET revoked_at=a.created_at,revoked_by=who
   WHERE a.confirmed_by IS NOT NULL AND a.revoked_at IS NULL AND a.account_hash IS DISTINCT FROM kept RETURNING a.id)
 INSERT INTO app.system_event(at,event,actor,target) SELECT billing.now_ms(),entry,who,e.id FROM ended e $$;
-- Another login is another contract. The old consent never comes back, not even with the old login.
-- While Crawl Foundry supplies the data the account only rests, and with it the consent (app.apply_supply).
CREATE FUNCTION billing.follow_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF current_setting('cf.supply_change',true) IS DISTINCT FROM 'on' THEN
   PERFORM billing.end_consent(app.mail_operator(),CASE WHEN TG_OP='UPDATE' THEN billing.account_name(NEW.grant_id::text,NEW.settings->>'login') END,
     'program_consent_lapsed');
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER follow_account AFTER UPDATE OR DELETE ON app.provider_setting FOR EACH ROW WHEN (OLD.kind='dataforseo')
 EXECUTE FUNCTION billing.follow_account();
DO $$
DECLARE target regprocedure; source text; marker constant text:=' PERFORM pg_advisory_xact_lock(hashtext(''cf.provider.''||k));';
BEGIN
 FOREACH target IN ARRAY ARRAY['app.store_provider_setting(text,int,jsonb,text,text)','app.remove_provider_setting(text,int)']::regprocedure[] LOOP
   source:=pg_get_functiondef(target);
   IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
   EXECUTE replace(source,marker,' IF k=''dataforseo'' THEN PERFORM billing.lock_consent(); END IF;
'||marker);
 END LOOP;
END $$;

-- For the window of the provider. NULL: this installation has no own account to decide about.
CREATE FUNCTION app.program_consent() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.mail_operator() IS NULL THEN RAISE insufficient_privilege; END IF;
 IF app.service_mode() IS DISTINCT FROM 'selfhost' OR app.supply_source('data') IS DISTINCT FROM 'own_key' THEN RETURN NULL; END IF;
 RETURN EXISTS(SELECT FROM billing.supplier_agreement a WHERE a.confirmed_by IS NOT NULL AND a.revoked_at IS NULL
   AND a.epoch=app.config('epoch')::uuid AND a.account_hash=billing.own_account());
END $$;
-- expected: the version of the account the administrator saw. A withdrawal never fails because of it.
CREATE FUNCTION app.set_program_consent(allowed boolean,expected integer,sentence text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); current_version integer; account text; made uuid;
BEGIN
 IF allowed IS NULL OR app.service_mode() IS DISTINCT FROM 'selfhost' OR app.supply_source('data') IS DISTINCT FROM 'own_key' THEN
   RAISE insufficient_privilege; END IF;
 IF NOT allowed THEN
   PERFORM billing.end_consent(who,NULL,'program_consent_withdrawn');
   RETURN 'ok';
 END IF;
 PERFORM billing.lock_consent();
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 SELECT p.version INTO current_version FROM app.provider_setting p WHERE p.kind='dataforseo';
 IF NOT FOUND THEN RETURN 'not_configured'; END IF;
 IF current_version IS DISTINCT FROM expected THEN RETURN 'conflict'; END IF;
 account:=billing.own_account();
 PERFORM billing.end_consent(who,account,'program_consent_lapsed');
 IF EXISTS(SELECT FROM billing.supplier_agreement a WHERE a.confirmed_by IS NOT NULL AND a.revoked_at IS NULL
   AND a.epoch=app.config('epoch')::uuid) THEN RETURN 'ok'; END IF;
 INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at,wording,confirmed_by)
 VALUES(app.config('epoch')::uuid,'selfhost','dataforseo',account,ARRAY['all'],ARRAY['api','mcp'],'program-consent',
   encode(sha256(convert_to(sentence,'UTF8')),'hex'),billing.now_ms(),1,sentence,who) RETURNING id INTO made;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(billing.now_ms(),'program_consent_given',who,made);
 RETURN 'ok';
END $$;

-- True while programs get no bought data here only because nobody has confirmed the contract yet.
-- A recorded contract that lets them out in both ways counts like the consent.
CREATE FUNCTION billing.consent_missing() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.service_mode() IS NOT DISTINCT FROM 'selfhost' AND app.current_payer() IS NOT DISTINCT FROM 'supplier' AND NOT EXISTS(
  SELECT FROM (SELECT billing.own_account() AS account) o JOIN billing.supplier_agreement a ON a.channel='selfhost' AND a.supplier='dataforseo'
    AND (o.account IS NULL OR a.account_hash=ANY(billing.account_names(o.account)))
  WHERE billing.agreement_covers('selfhost','dataforseo',a.account_hash,NULL,'api',a.id::text)
    AND billing.agreement_covers('selfhost','dataforseo',a.account_hash,NULL,'mcp',a.id::text)) $$;
-- The reason of a refusal, for whoever is signed in. It says nothing about the account.
CREATE FUNCTION app.program_consent_missing() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.identity()) AND billing.consent_missing() $$;
-- Whoever connects a program hears of it at once. The administrator is named under the same rule as
-- beside a blocked fetch (app.blocked_contact): only to members of the same organization.
CREATE OR REPLACE FUNCTION app.purchase_payer(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('payer',app.current_payer(),'payerName',o.name,
   'availableCents',CASE WHEN app.current_payer()='wallet' THEN billing.available(team)->'availableCents' END,
   'consent',CASE WHEN billing.consent_missing() THEN jsonb_build_object('mine',app.mail_operator() IS NOT NULL,
     'name',(SELECT u.name FROM app.installation i JOIN app.membership m ON m.user_id=i.operator_id AND m.organization_id=team AND m.active
       JOIN auth."user" u ON u.id=m.user_id WHERE app.mail_operator() IS NULL)) END)
 FROM app.organization o WHERE o.id=team $$;

-- The log of the installation names whoever gave or withdrew the consent.
DO $$
DECLARE target constant regprocedure:='app.operator_status()'; source text:=pg_get_functiondef(target);
 marker constant text:='SELECT e.event,e.at FROM app.system_event e';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 EXECUTE replace(source,marker,'SELECT e.event,e.at,(SELECT u.name FROM auth."user" u WHERE u.id=e.actor AND e.event LIKE ''program_consent_%'') AS "by" FROM app.system_event e');
END $$;

REVOKE ALL ON FUNCTION billing.account_names(text),billing.account_name(text,text),billing.own_account(),billing.lock_consent(),
 billing.end_consent(text,text,text),billing.follow_account(),billing.consent_missing(),app.program_consent(),
 app.set_program_consent(boolean,integer,text),app.program_consent_missing() FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.program_consent(),app.set_program_consent(boolean,integer,text),app.program_consent_missing() TO cf_app;
