-- One wallet reservation per conversation. No foreign key to private text.
CREATE TABLE billing.chat_sale (
 chat_id uuid PRIMARY KEY,
 organization_id uuid NOT NULL,
 workspace_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 actor text NOT NULL,
 terms jsonb NOT NULL,
 maximum_cents integer NOT NULL,
 created_at bigint NOT NULL,
 holds jsonb NOT NULL,
 charged_cents integer,
 settled_at bigint,
 CONSTRAINT chat_sale_terms CHECK (jsonb_typeof(terms)='object' AND octet_length(terms::text)<=8192
   AND jsonb_typeof(holds)='array'),
 CONSTRAINT chat_sale_amount CHECK (maximum_cents BETWEEN 1 AND 100
   AND (settled_at IS NULL)=(charged_cents IS NULL) AND charged_cents BETWEEN 0 AND maximum_cents)
);
CREATE INDEX chat_sale_month ON billing.chat_sale(organization_id,created_at);
CREATE INDEX chat_sale_open ON billing.chat_sale(created_at) WHERE settled_at IS NULL;
ALTER TABLE billing.chat_sale ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.chat_sale FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.chat_sale TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON billing.chat_sale FROM PUBLIC,cf_app,cf_worker,cf_auth;
CREATE TRIGGER fixed_chat_sale BEFORE UPDATE ON billing.chat_sale FOR EACH ROW
 WHEN (OLD.settled_at IS NOT NULL OR OLD.chat_id IS DISTINCT FROM NEW.chat_id
   OR OLD.organization_id IS DISTINCT FROM NEW.organization_id OR OLD.workspace_id IS DISTINCT FROM NEW.workspace_id
   OR OLD.customer_id IS DISTINCT FROM NEW.customer_id OR OLD.actor IS DISTINCT FROM NEW.actor
   OR OLD.terms IS DISTINCT FROM NEW.terms OR OLD.maximum_cents IS DISTINCT FROM NEW.maximum_cents
   OR OLD.created_at IS DISTINCT FROM NEW.created_at OR NOT NEW.holds @> OLD.holds)
 EXECUTE FUNCTION billing.immutable_posting();
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,note)
 SELECT max(position)+1,'billing.chat_sale','keep',NULL,NULL,NULL,'accounting' FROM app.erasure_rule;
-- @online
CREATE INDEX chat_sale_usage ON app.provider_usage ((chat_binding->>'chat'))
 WHERE chat_binding->>'payer'='wallet';

-- A separate product. An agent agreement never opens chat.
CREATE FUNCTION billing.chat_open(team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.service_mode()='cloud' AND app.agent_source()='cloud' AND NOT billing.test_profile()
   AND app.ready() AND jobs.platform_environment(team) AND billing.book_open(team)
   AND billing.channel_markup('cloud')=50 AND jobs.sale_service()
   AND billing.purchase_block('cloud','openrouter','chat',billing.model_account()) IS NULL
   AND EXISTS(SELECT FROM app.agent_model_catalog WHERE fetched_at>billing.now_ms()-259200000)
   AND EXISTS(SELECT FROM app.provider_setting p WHERE p.kind='openrouter'
     AND p.test_outcome='ok' AND p.tested_at>=p.updated_at AND p.sealed IS NOT NULL
     AND (p.settings->>'eurPerUsd')::numeric>0 AND (p.settings->>'monthlyLimitCents')::bigint>0
     AND app.provider_spent(p.kind,app.month_start(billing.now_ms()))<=(p.settings->>'monthlyLimitCents')::bigint)
$$;

CREATE FUNCTION billing.chat_conditions(c app.chat,model_name text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('model',model_name,'price',app.agent_sale_price(model_name),
   'eurPerUsd',p.settings->>'eurPerUsd','grantId',p.grant_id,'version',p.version,
   'markupPercent',billing.channel_markup('cloud'),'priceVersion',l.price_version,
   'epoch',app.config('epoch'),'member',m.incarnation,'access',x.stamp,
   'channelRevision',(SELECT changed_at FROM billing.purchase_channel WHERE channel='cloud'
     AND supplier='openrouter' AND epoch=app.config('epoch')::uuid AND open),
   'settings',o.chat_settings->'version','rules',app.agent_model_rules(),
   'agreements',ARRAY(SELECT a.id FROM billing.supplier_agreement a WHERE a.epoch=app.config('epoch')::uuid
     AND a.channel='cloud' AND a.supplier='openrouter' AND a.account_hash=billing.model_account()
     AND 'chat'=ANY(a.products) AND 'wallet'=ANY(a.uses) AND a.revoked_at IS NULL
     AND a.starts_at<=billing.now_ms() AND (a.ends_at IS NULL OR a.ends_at>billing.now_ms()) ORDER BY a.id))
 FROM app.organization o JOIN app.membership m ON m.organization_id=o.id AND m.user_id=c.user_id
 JOIN billing.wallet l ON l.organization_id=o.id
 JOIN app.authority(c.user_id,c.workspace_id) x ON x.org=o.id AND x.site=c.workspace_id
   AND x.customer=c.customer_id AND x.writable
 JOIN app.provider_setting p ON p.kind='openrouter'
 WHERE o.id=c.organization_id AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
   AND app.agent_costs(o.id,c.user_id) AND app.account_open(c.user_id) AND app.person_closure(c.user_id) IS NULL
   AND app.closure_state(c.workspace_id) IS NULL AND NOT app.transfer_pending(c.workspace_id)
   AND model_name=app.chat_model(o.id,c.tier) AND app.agent_price_permitted(o.id,app.agent_sale_price(model_name))
   AND billing.cloud_balance(o.id,app.config('epoch')::uuid,billing.now_ms()) IS NOT NULL
   AND EXISTS(SELECT FROM billing.member_state(o.id,c.user_id,billing.now_ms()) b WHERE b.maximum>0 AND b.maximum>=b.used)
$$;

CREATE FUNCTION billing.chat_live(c app.chat,model_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.chat_sale s JOIN billing.ledger_event e ON e.source='chat'
   AND e.source_id=s.chat_id AND e.kind='reserve' AND e.organization_id=s.organization_id
   AND e.beneficiary=s.actor AND e.cents=s.maximum_cents AND e.price_version=(s.terms->>'priceVersion')::int
 WHERE s.chat_id=c.id AND s.settled_at IS NULL AND s.organization_id=c.organization_id
   AND s.workspace_id=c.workspace_id AND s.customer_id=c.customer_id AND s.actor=c.user_id
   AND s.terms-ARRAY['expiresAt','proof','priceReceipt']=billing.chat_conditions(c,model_name)
   AND NOT EXISTS(SELECT FROM app.agent_site_cap p WHERE p.workspace_id=s.workspace_id
     AND p.monthly_cents<jobs.site_used(s.workspace_id,billing.now_ms()))
   AND NOT EXISTS(SELECT FROM billing.ledger_transfer t LEFT JOIN billing.funding(s.organization_id) f ON f.grant_id=t.grant_id
     WHERE t.organization_id=s.organization_id AND t.event_id=e.id AND f.eligible IS NOT TRUE)
   AND NOT EXISTS(SELECT FROM billing.applies(s.workspace_id,s.organization_id,s.customer_id,s.actor) b
     WHERE b.unit='cents' AND (billing.used(b,billing.now_ms())>b.maximum OR
       NOT s.holds @> jsonb_build_array(jsonb_build_object('budget',b.id)))))
$$;

-- Operator costs are rounded per call. The wallet sees only the sum of verified USD.
CREATE FUNCTION billing.chat_amount(s billing.chat_sale,turn_id uuid DEFAULT NULL,
 verified_only boolean DEFAULT false) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN count(*)=count(u.cost_cents)
   THEN least(s.maximum_cents,ceil(coalesce(sum((u.receipt->>'usd')::numeric),0)
     *(s.terms->>'eurPerUsd')::numeric*(100+(s.terms->>'markupPercent')::int)))::int END
 FROM app.provider_usage u WHERE u.chat_binding->>'payer'='wallet' AND u.chat_binding->>'chat'=s.chat_id::text
   AND (turn_id IS NULL OR u.chat_binding->>'turn'=turn_id::text)
   AND (NOT verified_only OR u.cost_cents IS NOT NULL)
$$;

CREATE FUNCTION billing.chat_idle(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM app.chat c WHERE c.id=target AND greatest(c.last_at,
   (SELECT t.finished_at FROM app.chat_turn t WHERE t.chat_id=c.id ORDER BY t.number DESC LIMIT 1))
   >billing.now_ms()-1800000)
$$;

CREATE FUNCTION app.chat_wallet_terms(c app.chat,n integer,until_ms bigint,model_name text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE sale billing.chat_sale; account jsonb; cfg jsonb; room integer; cap integer; stamp text;
 now_ms bigint:=billing.now_ms(); spent integer; shared uuid[]; limits jsonb;
BEGIN
 SELECT * INTO sale FROM billing.chat_sale WHERE chat_id=c.id;
 IF sale.settled_at IS NOT NULL OR (sale.chat_id IS NOT NULL AND billing.chat_idle(c.id))
   OR (sale.chat_id IS NULL AND n<>1) THEN RETURN '{"reason":"limit_reached"}'; END IF;
 account:=billing.chat_conditions(c,model_name);
 IF account IS NULL THEN RETURN '{"reason":"forbidden"}'; END IF;
 SELECT chat_settings INTO cfg FROM app.organization WHERE id=c.organization_id;
 IF sale.chat_id IS NULL THEN
   IF session_user<>'cf_app' OR app.preferences(c.workspace_id)->>'canBuy' IS DISTINCT FROM 'true'
     THEN RETURN '{"reason":"forbidden"}'; END IF;
   SELECT least(100,c.limit_cents,(cfg->>'conversationCents')::int,
     least(2000,(cfg->>'organizationMonthlyCents')::int)-coalesce(sum(coalesce(charged_cents,maximum_cents)),0),
     (billing.purchase_cover(c.workspace_id,100)->>'coveredCents')::bigint,
     jobs.schedule_allowance(c.organization_id,c.user_id,now_ms),
     (SELECT monthly_cents FROM app.agent_site_cap WHERE workspace_id=c.workspace_id)-jobs.site_used(c.workspace_id,now_ms)
   ) INTO cap FROM billing.chat_sale WHERE organization_id=c.organization_id
     AND (settled_at IS NULL OR settled_at>=app.utc_month_start(now_ms));
   IF cap IS NULL OR cap<1 THEN RETURN '{"reason":"limit_reached"}'; END IF;
   limits:=billing.purchase_limits(c.workspace_id,'',cap);
   IF limits IS NULL THEN RETURN '{"reason":"forbidden"}'; END IF;
   IF limits->'blocked'='true' THEN
     cap:=coalesce((limits#>>'{limit,remainingCents}')::integer,0);
     IF cap<1 THEN RETURN '{"reason":"limit_reached"}'; END IF;
   END IF;
   room:=cap;
 ELSE
   IF billing.chat_live(c,model_name) IS NOT TRUE THEN RETURN '{"reason":"forbidden"}'; END IF;
   cap:=sale.maximum_cents;
   spent:=billing.chat_amount(sale);
   IF spent IS NULL AND session_user='cf_app' THEN RETURN '{"reason":"unavailable"}'; END IF;
   room:=cap-coalesce(spent,cap);
 END IF;
 SELECT array_agg(a.id ORDER BY a.id) INTO shared FROM billing.supplier_agreement a
 WHERE a.epoch=app.config('epoch')::uuid AND a.uses && ARRAY['chat','mcp'] AND a.revoked_at IS NULL
   AND a.starts_at<=now_ms AND (a.ends_at IS NULL OR a.ends_at>now_ms);
 stamp:=encode(sha256(convert_to(jsonb_build_array(c.id,c.organization_id,c.workspace_id,c.customer_id,c.user_id,
   c.tier,account,cap,n,until_ms,shared)::text,'UTF8')),'hex');
 RETURN jsonb_build_object('payer','wallet','stamp',stamp,'number',n,'until',until_ms,
   'models',jsonb_build_object('fast',cfg->'fast','deep',cfg->'deep'),
   'desk',app.agent_model_desk(c.organization_id),'selection',app.agent_model_choice(c.organization_id)->'selection',
   'rules',account->'rules','grantId',account->'grantId','version',account->'version','eurPerUsd',account->'eurPerUsd',
   'priceVersion',account->'priceVersion','maximumCents',cap,'available',room,
   'markupPercent',account->'markupPercent','approvalRequired',sale.chat_id IS NULL);
END $$;

-- The application must prove a live buyer before taking any order lock.
CREATE FUNCTION billing.lock_chat_buyer(target uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c app.chat;
BEGIN
 IF app.service_mode()<>'cloud' THEN RETURN true; END IF;
 SELECT * INTO c FROM app.chat WHERE id=target AND app.chat_access(target,true);
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF billing.chat_open(c.organization_id) IS NOT TRUE THEN RETURN false; END IF;
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.channel() IS DISTINCT FROM 'app' OR app.preferences(c.workspace_id)->>'canBuy' IS DISTINCT FROM 'true'
   OR current_setting('transaction_isolation')<>'read committed' THEN RAISE insufficient_privilege; END IF;
 PERFORM billing.lock_buyer(c.workspace_id);
 -- Account deletion takes the organization before the buyer.
 BEGIN
   PERFORM FROM app.organization WHERE id=c.organization_id FOR SHARE NOWAIT;
 EXCEPTION WHEN lock_not_available THEN RETURN false;
 END;
 PERFORM app.lock_purchase(c.workspace_id);
 PERFORM FROM app.agent_site_cap WHERE workspace_id=c.workspace_id FOR SHARE;
 PERFORM FROM app.provider_setting WHERE kind='openrouter' FOR SHARE;
 RETURN app.chat_provider_ready() IS TRUE
   AND billing.purchase_lock('cloud','openrouter','chat',billing.model_account()) IS NULL;
END $$;

CREATE FUNCTION billing.admit_chat(c app.chat,details jsonb,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer; offer jsonb; approval jsonb:=details->'wallet'; cap integer; conditions jsonb;
 b billing.budget; bucket text; held jsonb:='[]';
BEGIN
 IF session_user<>'cf_app' OR app.channel() IS DISTINCT FROM 'app'
   OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.chat_access(c.id,true) IS NOT TRUE OR app.preferences(c.workspace_id)->>'canBuy' IS DISTINCT FROM 'true'
   OR billing.purchase_lock('cloud','openrouter','chat',billing.model_account()) IS NOT NULL
   THEN RAISE insufficient_privilege; END IF;
 SELECT coalesce(max(number),0)+1 INTO n FROM app.chat_turn WHERE chat_id=c.id;
 offer:=app.chat_terms(c,n,at_ms);
 IF (offer->>'payer'='wallet' AND offer->>'stamp'=approval->>'stamp'
   AND approval->'number'=to_jsonb(n) AND (offer->>'available')::int>0
   AND (offer->>'until')::bigint>billing.now_ms()) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF n>1 THEN
   IF approval-ARRAY['stamp','number']<>'{}'::jsonb OR billing.chat_live(c,details->>'model') IS NOT TRUE
     THEN RAISE insufficient_privilege; END IF;
   RETURN;
 END IF;
 cap:=(offer->>'maximumCents')::int;
 IF (approval->'approved'='true' AND approval->'maximumCents'=to_jsonb(cap)
   AND offer->'approvalRequired'='true' AND cap BETWEEN 1 AND 100) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 conditions:=billing.chat_conditions(c,details->>'model');
 IF conditions IS NULL THEN RAISE insufficient_privilege; END IF;
 FOR b IN SELECT x.* FROM billing.budget x JOIN billing.applies(c.workspace_id,c.organization_id,c.customer_id,c.user_id) k
   ON k.id=x.id WHERE x.unit='cents' ORDER BY x.id FOR UPDATE OF x LOOP
   IF b.period='monthly' THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
   bucket:=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END;
   IF billing.hold_counter(b,bucket,cap) IS NOT TRUE THEN RAISE SQLSTATE 'CF409'; END IF;
   held:=held||jsonb_build_object('budget',b.id,'window',bucket);
 END LOOP;
 INSERT INTO billing.chat_sale(chat_id,organization_id,workspace_id,customer_id,actor,terms,maximum_cents,created_at,holds)
 VALUES(c.id,c.organization_id,c.workspace_id,c.customer_id,c.user_id,conditions||jsonb_build_object(
   'expiresAt',offer->'until','proof',offer->'stamp','priceReceipt',(details->>'priceReceipt')::uuid),cap,at_ms,held);
 IF billing.purchase_reserve(c.organization_id,'chat',c.id,c.user_id,cap,(conditions->>'priceVersion')::int,at_ms)
   IS DISTINCT FROM 'ok' THEN RAISE SQLSTATE 'CF409'; END IF;
 IF (offer->>'until')::bigint<=billing.now_ms() OR billing.chat_live(c,details->>'model') IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
END $$;

-- Recovery also works after the website or the membership is gone.
CREATE FUNCTION billing.lock_chat(target uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.chat_sale;
BEGIN
 SELECT * INTO s FROM billing.chat_sale WHERE chat_id=target AND settled_at IS NULL;
 -- Deletion can race the first approval, before its sale is visible.
 IF NOT FOUND AND session_user='cf_app' AND app.service_mode()='cloud' THEN
   SELECT organization_id,workspace_id,customer_id,user_id
     INTO s.organization_id,s.workspace_id,s.customer_id,s.actor
   FROM app.chat WHERE id=target AND app.chat_access(target,false);
 END IF;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM FROM billing.budget WHERE kind='installation' AND subject='local' ORDER BY id FOR UPDATE;
 PERFORM FROM billing.wallet WHERE organization_id=s.organization_id FOR UPDATE;
 PERFORM FROM app.organization WHERE id=s.organization_id FOR SHARE;
 PERFORM FROM app.membership WHERE organization_id=s.organization_id AND user_id=s.actor FOR SHARE;
 PERFORM FROM app.customer WHERE id=s.customer_id AND organization_id=s.organization_id FOR NO KEY UPDATE;
 PERFORM FROM app.workspace WHERE id=s.workspace_id AND organization_id=s.organization_id FOR UPDATE;
 PERFORM FROM billing.chat_sale WHERE chat_id=target AND organization_id=s.organization_id FOR UPDATE;
END $$;

CREATE FUNCTION billing.chat_overdue(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(max(created_at)<=billing.now_ms()-86400000,false) FROM app.provider_usage
 WHERE chat_binding->>'payer'='wallet' AND chat_binding->>'chat'=target::text AND cost_cents IS NULL
$$;

CREATE FUNCTION billing.close_chat(target uuid,force_close boolean) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.chat_sale; h record; charge integer; stamp bigint;
BEGIN
 PERFORM billing.lock_chat(target);
 SELECT * INTO s FROM billing.chat_sale WHERE chat_id=target AND settled_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 stamp:=billing.now_ms();
 charge:=billing.chat_amount(s);
 IF charge IS NULL THEN
   IF NOT billing.chat_overdue(target) THEN RETURN; END IF;
   -- Waive only unresolved calls. Earlier verified receipts still count once.
   charge:=billing.chat_amount(s,NULL,true);
 ELSIF NOT force_close AND NOT billing.chat_idle(target) AND charge<s.maximum_cents
   AND EXISTS(SELECT FROM app.organization o WHERE o.id=s.organization_id
     AND o.chat_settings->'version'=s.terms->'settings')
   AND NOT EXISTS(SELECT FROM app.chat_turn t WHERE t.chat_id=target AND t.reason IN ('limit_reached','forbidden'))
   THEN RETURN;
 END IF;
 IF NOT billing.purchase_settle(s.organization_id,'chat',target,charge,stamp) THEN RAISE check_violation; END IF;
 FOR h IN SELECT x.id,x.period,e->>'window' AS bucket FROM jsonb_array_elements(s.holds) e
   JOIN billing.budget x ON x.id=(e->>'budget')::uuid ORDER BY x.id FOR UPDATE OF x LOOP
   IF h.period='monthly' THEN PERFORM billing.roll_period(h.id,stamp); END IF;
   UPDATE billing.counter SET reserved=reserved-s.maximum_cents,consumed=consumed+charge
     WHERE budget=h.id AND "window"=h.bucket AND reserved>=s.maximum_cents;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 UPDATE billing.chat_sale SET charged_cents=charge,settled_at=stamp
   WHERE chat_id=target AND organization_id=s.organization_id AND settled_at IS NULL;
 IF NOT FOUND THEN RAISE check_violation; END IF;
END $$;

CREATE FUNCTION jobs.recover_chat_sales() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE candidate uuid;
BEGIN
 IF session_user NOT IN ('cf_agent','cf_worker') OR app.service_mode() IS DISTINCT FROM 'cloud' THEN RETURN; END IF;
 -- Do not rebuild a buyer's balance on each poll. The live turn checks revocations.
 FOR candidate IN SELECT s.chat_id FROM billing.chat_sale s
   LEFT JOIN app.organization o ON o.id=s.organization_id
   LEFT JOIN LATERAL (SELECT state,reason FROM app.chat_turn WHERE chat_id=s.chat_id
     ORDER BY number DESC LIMIT 1) last_turn ON true
   WHERE s.settled_at IS NULL AND (billing.chat_overdue(s.chat_id) OR
     ((billing.chat_idle(s.chat_id) OR o.chat_settings->'version' IS DISTINCT FROM s.terms->'settings'
       OR last_turn.reason IN ('limit_reached','forbidden')
       OR (last_turn.state IN ('stopped','failed') AND billing.chat_amount(s)>=s.maximum_cents))
       AND billing.chat_amount(s) IS NOT NULL))
   ORDER BY s.organization_id,s.chat_id LIMIT 50 LOOP
   PERFORM billing.close_chat(candidate,false);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION billing.chat_open(uuid),billing.chat_conditions(app.chat,text),
 billing.chat_live(app.chat,text),billing.chat_amount(billing.chat_sale,uuid,boolean),billing.chat_idle(uuid),
 app.chat_wallet_terms(app.chat,integer,bigint,text),billing.lock_chat_buyer(uuid),
 billing.admit_chat(app.chat,jsonb,bigint),billing.lock_chat(uuid),billing.chat_overdue(uuid),
 billing.close_chat(uuid,boolean),jobs.recover_chat_sales() FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Another tab may already have accepted the first quote.
CREATE FUNCTION app.discard_chat(target uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.channel()='chat' THEN RAISE insufficient_privilege; END IF;
 IF app.chat_access(target,false) IS NOT TRUE THEN RETURN false; END IF;
 PERFORM billing.lock_chat(target);
 PERFORM FROM app.chat WHERE id=target AND app.chat_access(target,false) FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT FROM app.chat_turn WHERE chat_id=target) THEN RETURN false; END IF;
 RETURN app.delete_chat(target);
END $$;
REVOKE ALL ON FUNCTION app.discard_chat(uuid) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.discard_chat(uuid) TO cf_app;

-- Preserve the existing guards, including session, turn, generation and proof.
DO $change$
DECLARE edit record; source text;
 reserve_call text:='jobs.chat_reserve(jsonb,uuid,integer,integer,text)';
 write_turn text:='jobs.write_chat(uuid,uuid,uuid,integer,text,text,text,integer,jsonb)';
BEGIN
 -- Only extend a validated list. New postings must satisfy the check immediately.
 SELECT pg_get_constraintdef(oid) INTO STRICT source FROM pg_constraint
   WHERE conrelid='billing.ledger_event'::regclass AND conname='ledger_event_source' AND convalidated;
 IF cardinality(string_to_array(source,$a$ARRAY['brief'::text,$a$))<>2 THEN
   RAISE EXCEPTION 'Unexpected ledger sources'; END IF;
 ALTER TABLE billing.ledger_event DROP CONSTRAINT ledger_event_source;
 EXECUTE 'ALTER TABLE billing.ledger_event ADD CONSTRAINT ledger_event_source '
   ||replace(source,$a$ARRAY['brief'::text,$a$,$b$ARRAY['chat'::text, 'brief'::text,$b$)||' NOT VALID';

 FOR edit IN SELECT * FROM (VALUES
  ('app.empty_domain(app.workspace)',
   $a$AND NOT EXISTS(SELECT FROM app.chat WHERE workspace_id=s.id)$a$,
   $b$AND NOT EXISTS(SELECT FROM app.chat WHERE workspace_id=s.id)
   AND NOT EXISTS(SELECT FROM billing.chat_sale WHERE workspace_id=s.id)$b$),
  ('app.handover_blocks(app.workspace,uuid)',
   $a$OR EXISTS(SELECT FROM jobs.company_brief WHERE workspace_id=s.id AND settled_at IS NULL)$a$,
   $b$OR EXISTS(SELECT FROM jobs.company_brief WHERE workspace_id=s.id AND settled_at IS NULL)
     OR EXISTS(SELECT FROM billing.chat_sale WHERE workspace_id=s.id AND settled_at IS NULL)$b$),
  ('app.closure_blocks(text,text)',
   $a$OR EXISTS(SELECT FROM jobs.company_brief b WHERE b.workspace_id IN (SELECT id FROM sites) AND b.settled_at IS NULL)$a$,
   $b$OR EXISTS(SELECT FROM jobs.company_brief b WHERE b.workspace_id IN (SELECT id FROM sites) AND b.settled_at IS NULL)
    OR EXISTS(SELECT FROM billing.chat_sale s WHERE s.workspace_id IN (SELECT id FROM sites) AND s.settled_at IS NULL)$b$),
  ('billing.wallet_reserve(uuid,text,uuid,text,integer,integer,integer,bigint)',
   $a$origin NOT IN ('brief','audit',$a$,$b$origin NOT IN ('chat','brief','audit',$b$),
  ('billing.order_needs(text,uuid,uuid)',$a$-- next source$a$,
   $b$WHEN 'chat' THEN RETURN QUERY SELECT 'openrouter'::text,'chat'::text,billing.model_account(),false
     FROM billing.chat_sale s WHERE s.chat_id=p_order AND s.organization_id=p_team AND s.settled_at IS NULL
       AND s.terms->>'grantId'=(SELECT grant_id::text FROM app.provider_setting WHERE kind='openrouter');
  -- next source$b$),
  ('app.chat_model_allowed(uuid,text)',
   $a$WHEN (app.service_mode()='selfhost' AND app.agent_source()='own_key') IS NOT TRUE$a$,
   $b$WHEN ((app.service_mode()='selfhost' AND app.agent_source()='own_key') OR billing.chat_open(team)) IS NOT TRUE$b$),
  ('app.chat_settings(uuid)',
   $a$app.agent_source()='own_key' AND app.service_mode()='selfhost'$a$,
   $b$(app.agent_source()='own_key' AND app.service_mode()='selfhost') OR billing.chat_open(team)$b$),
  ('app.chat_terms(app.chat,integer,bigint)',$a$IF model<>'local' THEN$a$,
   $b$IF app.service_mode()='cloud' THEN RETURN app.chat_wallet_terms(c,n,until_ms,model); END IF;
 IF model<>'local' THEN$b$),
  ('app.chat_terms(app.chat,integer,bigint)',$a$WHERE chat_binding IS NOT NULL AND chat_binding->>'org'$a$,
   $b$WHERE chat_binding IS NOT NULL AND chat_binding->>'payer' IS DISTINCT FROM 'wallet' AND chat_binding->>'org'$b$),
  ('app.chat_quote(uuid)',$a$BEGIN$a$,$b$BEGIN
 IF NOT billing.lock_chat_buyer(target) THEN RETURN '{"reason":"unavailable"}'; END IF;$b$),
  ('app.accept_chat(uuid,jsonb)',$a$BEGIN$a$,$b$BEGIN
 IF NOT billing.lock_chat_buyer(target) THEN RAISE insufficient_privilege; END IF;$b$),
  ('app.accept_chat(uuid,jsonb)',$a$UPDATE app.chat a SET last_at=at_ms$a$,
   $b$IF app.service_mode()='cloud' THEN PERFORM billing.admit_chat(c,details,at_ms);
 ELSIF details ? 'wallet' THEN RAISE insufficient_privilege; END IF;
 UPDATE app.chat a SET last_at=at_ms$b$),
  ('app.chat_live(app.chat,app.chat_turn)',$a$AND (t.model='local')=(t.price_receipt IS NULL)$a$,
   $b$AND (t.model='local')=(t.price_receipt IS NULL)
   AND CASE WHEN app.service_mode()='cloud' THEN billing.chat_live(c,t.model)
     ELSE NOT EXISTS(SELECT FROM billing.chat_sale WHERE chat_id=c.id) END$b$),

  -- Site caps include the whole wallet hold, never the operator's individual calls.
  ('jobs.site_used(uuid,bigint)',$a$WHERE u.chat_binding IS NOT NULL$a$,
   $b$WHERE u.chat_binding IS NOT NULL AND u.chat_binding->>'payer' IS DISTINCT FROM 'wallet'$b$),
  ('jobs.site_used(uuid,bigint)',$a$FROM jobs.agent_run r WHERE r.workspace_id=w$a$,
   $b$+ (SELECT coalesce(sum(coalesce(s.charged_cents,s.maximum_cents)),0) FROM billing.chat_sale s
      WHERE s.workspace_id=w AND s.organization_id=(SELECT organization_id FROM app.workspace WHERE id=w)
        AND (s.settled_at IS NULL OR s.settled_at>=app.utc_month_start(at_ms)))
 FROM jobs.agent_run r WHERE r.workspace_id=w$b$),
  (reserve_call,$a$DECLARE terms jsonb; t app.chat_turn; result text;$a$,
   $b$DECLARE terms jsonb; t app.chat_turn; result text; exposure integer:=cap; sale billing.chat_sale;$b$),
  ('jobs.claim_chat(uuid,uuid,uuid,integer,text)',$a$IF session_user NOT IN ('cf_agent','cf_worker')$a$,
   $b$IF (app.service_mode()='cloud' AND session_user<>'cf_agent') OR session_user NOT IN ('cf_agent','cf_worker')$b$),
  (reserve_call,$a$-- Agent admission also locks the workspace before the provider.$a$,
   $b$IF app.service_mode()='cloud' THEN
   IF session_user<>'cf_agent' THEN RETURN 'stopped'; END IF;
   PERFORM billing.lock_chat((SELECT chat_id FROM app.chat_turn WHERE id=(v->>'turnId')::uuid));
 END IF;$b$),
  (reserve_call,$a$IF terms->>'payer' IS DISTINCT FROM 'direct'$a$,
   $b$IF terms->>'payer' IS DISTINCT FROM (CASE WHEN app.service_mode()='cloud' THEN 'wallet' ELSE 'direct' END)$b$),
  (reserve_call,$a$IF cap>(terms->>'available')::integer OR cap+coalesce($a$,
   $b$IF terms->>'payer'='wallet' THEN
   SELECT * INTO sale FROM billing.chat_sale WHERE chat_id=t.chat_id AND actor=v->>'subject'
     AND organization_id::text=v->>'organizationId' AND workspace_id::text=v->>'workspaceId' AND settled_at IS NULL;
   IF NOT FOUND OR billing.purchase_lock('cloud','openrouter','chat',billing.model_account()) IS NOT NULL
     OR NOT jobs.sale_service() THEN RETURN 'stopped'; END IF;
   exposure:=(v->>'operatorMaximum')::int;
   IF (exposure BETWEEN 1 AND cap AND cap<=ceil(exposure*1.5)
     AND cap<=(terms->>'available')::int AND cap+billing.chat_amount(sale,t.id)
       <=coalesce((terms#>>'{rules,maximumRunCents}')::int,100)) IS NOT TRUE THEN RETURN 'limit'; END IF;
 ELSIF cap>(terms->>'available')::integer OR cap+coalesce($b$),
  (reserve_call,$a$result:=app.reserve_provider_usage('openrouter',ref,cap);$a$,
   $b$BEGIN
   result:=app.reserve_provider_usage('openrouter',ref,exposure);
   IF result='ok' AND sale.chat_id IS NOT NULL AND
     billing.reserve_trial_ai(sale.organization_id,ref,exposure,billing.now_ms()) IS NOT TRUE
     THEN RAISE SQLSTATE 'CF001'; END IF;
 EXCEPTION WHEN SQLSTATE 'CF001' THEN RETURN 'limit';
 END;$b$),
  (reserve_call,$a$SET chat_binding=jsonb_build_object($a$,
   $b$SET chat_binding=CASE WHEN sale.chat_id IS NULL THEN '{}'::jsonb
     ELSE jsonb_build_object('payer','wallet','maximumCents',cap) END||jsonb_build_object($b$),
  ('jobs.chat_account(jsonb,uuid,jsonb,integer)',$a$UPDATE app.provider_usage u SET receipt=$a$,
   $b$IF app.service_mode()='cloud' THEN
   PERFORM billing.lock_chat((SELECT (u.chat_binding->>'chat')::uuid FROM app.provider_usage u
     WHERE u.id=ref AND u.chat_binding->>'payer'='wallet' AND u.chat_binding->>'turn'=v->>'turnId'));
 END IF;
 UPDATE app.provider_usage u SET receipt=$b$),
  ('jobs.chat_account(jsonb,uuid,jsonb,integer)',$a$AND ((cost IS NULL AND envelope IS NOT NULL$a$,
   $b$AND (u.chat_binding->>'payer' IS DISTINCT FROM 'wallet' OR (
     session_user='cf_agent' AND u.created_at>billing.now_ms()-86400000
     AND EXISTS(SELECT FROM billing.chat_sale s WHERE s.chat_id::text=u.chat_binding->>'chat'
       AND s.organization_id::text=v->>'organizationId' AND s.workspace_id::text=v->>'workspaceId'
       AND s.actor=v->>'subject' AND s.settled_at IS NULL AND u.chat_binding->>'grant'=s.terms->>'grantId'
       AND u.chat_binding->>'model'=s.terms->>'model' AND u.chat_binding->>'eurPerUsd'=s.terms->>'eurPerUsd')
     AND CASE WHEN envelope IS NOT NULL THEN
       envelope-ARRAY['provider','hash','usd']='{}'::jsonb AND envelope->>'provider'='openrouter'
       AND envelope->>'hash'~'^[0-9a-f]{64}$' AND envelope->>'usd'~'^[0-9]{1,8}([.][0-9]{1,18})?$'
     WHEN u.receipt IS NULL THEN cost=0 ELSE
       cost=ceil((u.receipt->>'usd')::numeric*(u.chat_binding->>'eurPerUsd')::numeric*100)
       AND ceil((u.receipt->>'usd')::numeric*(u.chat_binding->>'eurPerUsd')::numeric*150)
         <=(u.chat_binding->>'maximumCents')::int END))
   AND ((cost IS NULL AND envelope IS NOT NULL$b$),

  -- Close under the same parent locks as admission. An unresolved send waits for recovery.
  (write_turn,$a$SELECT a.* INTO t FROM app.chat_turn a$a$,
   $b$IF op IN ('done','failed') THEN
   PERFORM billing.lock_chat((SELECT chat_id FROM app.chat_turn WHERE id=turn));
 END IF;
 SELECT a.* INTO t FROM app.chat_turn a$b$),
  (write_turn,$a$RETURN 0;$a$,
   $b$IF app.service_mode()='cloud' THEN PERFORM billing.close_chat(c.id,false); END IF;
   RETURN 0;$b$),
  ('app.delete_chat(uuid)',$a$DELETE FROM app.chat c WHERE$a$,
   $b$IF app.channel()='chat' THEN RAISE insufficient_privilege; END IF;
 IF app.chat_access(target,false) IS NOT TRUE THEN RETURN false; END IF;
 PERFORM billing.lock_chat(target);
 DELETE FROM app.chat c WHERE$b$),
  ('app.delete_chat(uuid)',$a$RETURN FOUND;$a$,
   $b$IF NOT FOUND THEN RETURN false; END IF;
 PERFORM billing.close_chat(target,true);
 RETURN true;$b$),
  ('app.set_chat_settings(uuid,text,integer,jsonb)',$a$member:=app.lock_org(team,stamp,expected);$a$,
   $b$IF app.service_mode()='cloud' THEN
   PERFORM FROM billing.budget WHERE kind='installation' AND subject='local' ORDER BY id FOR UPDATE;
   PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 END IF;
 member:=app.lock_org(team,stamp,expected);$b$),
  ('app.set_chat_settings(uuid,text,integer,jsonb)',$a$-- Never revive expired conversations$a$,
   $b$IF app.service_mode()='cloud' THEN
   PERFORM billing.close_chat(s.chat_id,true) FROM billing.chat_sale s
     WHERE s.organization_id=team AND s.settled_at IS NULL ORDER BY s.chat_id;
 END IF;
 -- Never revive expired conversations$b$),
  ('jobs.interrupt_chats()',$a$WITH due AS ($a$,
   $b$PERFORM jobs.recover_chat_sales();
 WITH due AS ($b$),
  ('app.expire_exports()',$a$PERFORM jobs.interrupt_chats();$a$,$b$$b$),
  ('app.expire_exports()',$a$DELETE FROM app.export_part c USING app.export_file f$a$,
   $b$PERFORM jobs.interrupt_chats();
 DELETE FROM app.export_part c USING app.export_file f$b$),

  -- Limits created after the purchase must inherit the same holds.
  ('billing.day_purchases(uuid,bigint)',$a$SELECT 'brief',b.id,NULL,b.maximum_cents$a$,
   $b$SELECT 'chat',s.chat_id,NULL,s.maximum_cents,coalesce(s.charged_cents,s.maximum_cents),s.settled_at IS NULL
 FROM day JOIN billing.chat_sale s ON s.organization_id=team AND s.created_at>=lo AND s.created_at<hi
 UNION ALL
 SELECT 'brief',b.id,NULL,b.maximum_cents$b$),
  ('billing.daily_limit_direct(uuid,text,integer,integer)',
   $a$PERFORM FROM jobs.company_brief WHERE organization_id=team AND id=ANY(ending)$a$,
   $b$PERFORM FROM billing.chat_sale WHERE organization_id=team AND chat_id=ANY(ending)
       ORDER BY chat_id FOR NO KEY UPDATE NOWAIT;
     PERFORM FROM jobs.company_brief WHERE organization_id=team AND id=ANY(ending)$b$),
  ('billing.daily_limit_direct(uuid,text,integer,integer)',$a$),areas AS ($a$,
   $b$),chats AS (
     UPDATE billing.chat_sale s SET holds=s.holds||jsonb_build_object('budget',prior.id,'window',bucket)
     FROM held WHERE held.source='chat' AND s.chat_id=held.ref AND s.organization_id=team AND s.settled_at IS NULL
   ),areas AS ($b$),
  ('billing.client_month(uuid,uuid,bigint)',$a$SELECT j.workspace_id,j.customer_id,CASE WHEN j.settled_at IS NULL$a$,
   $b$SELECT s.workspace_id,s.customer_id,CASE WHEN s.settled_at IS NULL THEN s.maximum_cents ELSE 0 END,
   coalesce(s.charged_cents,0)
 FROM billing.chat_sale s WHERE s.organization_id=team AND (s.settled_at IS NULL OR s.settled_at>=start_ms)
   AND s.holds @> jsonb_build_array(jsonb_build_object('budget',cap))
 UNION ALL
 SELECT j.workspace_id,j.customer_id,CASE WHEN j.settled_at IS NULL$b$),
  ('billing.seed_client(uuid,text,uuid,uuid,bigint)',$a$UPDATE billing.period_state SET zone=area,started_at=start_ms WHERE budget=fresh;$a$,
   $b$PERFORM FROM billing.chat_sale WHERE organization_id=team AND settled_at IS NULL
   AND (CASE WHEN k='workspace' THEN workspace_id ELSE customer_id END)=dest
   AND holds @> jsonb_build_array(jsonb_build_object('budget',cap)) ORDER BY chat_id FOR NO KEY UPDATE NOWAIT;
 UPDATE billing.period_state SET zone=area,started_at=start_ms WHERE budget=fresh;$b$),
  ('billing.seed_client(uuid,text,uuid,uuid,bigint)',$a$UPDATE jobs.company_brief SET holds=$a$,
   $b$UPDATE billing.chat_sale SET holds=holds||jsonb_build_object('budget',fresh,'window','monthly')
 WHERE organization_id=team AND (CASE WHEN k='workspace' THEN workspace_id ELSE customer_id END)=dest
   AND settled_at IS NULL AND holds @> jsonb_build_array(jsonb_build_object('budget',cap));
 UPDATE jobs.company_brief SET holds=$b$),
  ('billing.booking_job(uuid,text,uuid)',$a$SELECT r.id,r.workspace_id,r.customer_id,'agent'$a$,
   $b$SELECT s.chat_id,s.workspace_id,s.customer_id,'chat' FROM billing.chat_sale s
   WHERE origin='chat' AND s.chat_id=reference AND s.organization_id=team
 UNION ALL
 SELECT r.id,r.workspace_id,r.customer_id,'agent'$b$),
  ('billing.spending_usage(uuid,bigint,bigint)',$a$SELECT r.id,'agent',r.workspace_id$a$,
   $b$SELECT s.chat_id,'chat',s.workspace_id,s.customer_id,s.actor,false,NULL,NULL,s.created_at,
   CASE WHEN s.settled_at<=as_of THEN s.settled_at END,
   CASE WHEN s.charged_cents>0 THEN 'delivered' ELSE 'none' END,NULL,NULL,false,NULL,NULL,NULL::numeric
 FROM billing.chat_sale s WHERE s.organization_id=team AND s.created_at<=as_of
   AND (s.settled_at IS NULL OR s.settled_at>=from_ms)
 UNION ALL
 SELECT r.id,'agent',r.workspace_id$b$),
  ('billing.spending_month(uuid,bigint)',$a$SELECT b.settled_at,coalesce(b.charged_cents,b.maximum_cents) FROM cap JOIN jobs.company_brief b$a$,
   $b$SELECT s.settled_at,s.charged_cents FROM cap JOIN billing.chat_sale s
     ON s.organization_id=team AND s.settled_at>=cap.from_ms AND s.holds @> jsonb_build_array(jsonb_build_object('budget',cap.id))
   UNION ALL
   SELECT b.settled_at,coalesce(b.charged_cents,b.maximum_cents) FROM cap JOIN jobs.company_brief b$b$)
 ) changes(name,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.name::regprocedure),E'\r\n',E'\n');
   edit.marker:=replace(edit.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.name;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;
-- @online
ALTER TABLE billing.ledger_event VALIDATE CONSTRAINT ledger_event_source;
