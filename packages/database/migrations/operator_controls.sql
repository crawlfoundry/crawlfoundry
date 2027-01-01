-- Check at reservation and again at the adapter's last authorization.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('jobs.reserve_agent_call(uuid,integer,uuid,integer,text,text,text,integer,integer,integer)',
   $a$IF app.service_mode()='cloud' THEN$a$,
   $b$IF app.service_mode()='cloud' THEN
    IF billing.channel_closed('cloud','openrouter') THEN RETURN 'stopped'; END IF;$b$),
  ('jobs.renew_agent_run(uuid,integer,bigint)',
   $a$IF NOT jobs.live_agent(r) THEN RETURN false; END IF;$a$,
   $b$IF NOT jobs.live_agent(r) THEN RETURN false; END IF;
 IF app.service_mode()='cloud' AND r.runner='platform'
   AND EXISTS(SELECT FROM billing.agent_dispatch d JOIN app.provider_usage u ON u.id=d.ref
     WHERE d.run_id=r.id AND d.generation=gen AND u.cost_cents IS NULL)
   AND billing.channel_closed('cloud','openrouter') THEN RETURN false; END IF;$b$),
  ('jobs.authorize_agent_close(uuid,integer,uuid)',
   $a$UPDATE jobs.agent_stop SET closing_revision=NULL$a$,
   $b$IF app.service_mode()='cloud' AND billing.channel_closed('cloud','openrouter') THEN RETURN false; END IF;
 UPDATE jobs.agent_stop SET closing_revision=NULL$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- Leave opening, agreements and renewals to the maintenance command.
CREATE FUNCTION billing.operator_stop_sales(sales_channel text,provider text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); stamp bigint:=billing.now_ms(); changed boolean;
BEGIN
 IF ($1 IN ('cloud','connect') AND $2 IN ('dataforseo','seranking','openrouter')
    AND EXISTS(SELECT FROM app.installation i WHERE billing.channel_served(i.service_mode,$1))) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO billing.purchase_channel AS c(channel,supplier,epoch,open,changed_at,changed_by)
 SELECT $1,$2,i.epoch,false,stamp,who FROM app.installation i
 ON CONFLICT(channel,supplier) DO UPDATE SET epoch=excluded.epoch,open=false,
   changed_at=excluded.changed_at,changed_by=excluded.changed_by
 WHERE c.open OR c.epoch<>excluded.epoch;
 changed:=FOUND;
 IF changed THEN
   INSERT INTO app.system_event(at,event,actor) VALUES(stamp,'sales_stopped:'||$1||':'||$2,who);
 END IF;
 RETURN jsonb_build_object('changed',changed);
END $$;

-- The server verifies the password and the app code for this same session.
-- Compare the amount again under the lock used by purchase admission.
CREATE FUNCTION billing.operator_connect_limit(cents bigint,expected bigint,proof text,verified text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); prior bigint; generation uuid; stamp bigint; factor boolean;
BEGIN
 SELECT epoch INTO generation FROM app.installation WHERE service_mode IN ('cloud','connect-cloud');
 IF generation IS NULL OR ($1 BETWEEN 100 AND 100000000) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT l.cents INTO prior FROM billing.connect_supply_limit l WHERE l.epoch=generation FOR UPDATE;
 IF prior=$1 THEN RETURN jsonb_build_object('changed',false); END IF;
 IF prior IS DISTINCT FROM expected THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF prior IS NULL OR $1>prior THEN
   SELECT "twoFactorEnabled" INTO factor FROM auth."user" WHERE id=who FOR SHARE;
   IF proof IS NULL OR proof IS DISTINCT FROM app.personal_password()
     OR (factor IS NOT FALSE AND verified IS DISTINCT FROM who)
   THEN RETURN jsonb_build_object('error','forbidden'); END IF;
 END IF;
 stamp:=billing.now_ms();
 IF prior IS NULL THEN
   INSERT INTO billing.connect_supply_limit(epoch,cents,changed_at,changed_by)
    VALUES(generation,$1,stamp,who) ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
 ELSE
   UPDATE billing.connect_supply_limit SET cents=$1,changed_at=stamp,changed_by=who
    WHERE epoch=generation AND billing.connect_supply_limit.cents=prior;
 END IF;
 INSERT INTO app.system_event(at,event,actor) VALUES(stamp,'connect_limit:'||coalesce(prior::text,'none')||':'||$1,who);
 RETURN jsonb_build_object('changed',true);
END $$;

-- A preference follows the installation. Repeated clicks do not toggle it.
CREATE FUNCTION app.operator_daily(enabled boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.operator_actor(); previous boolean; stamp bigint;
BEGIN
 IF enabled IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.operator.daily'));
 SELECT event='operator_daily_on',at INTO previous,stamp FROM app.system_event
 WHERE event IN ('operator_daily_on','operator_daily_off') ORDER BY at DESC LIMIT 1;
 IF previous IS NOT DISTINCT FROM enabled THEN RETURN jsonb_build_object('changed',false); END IF;
 INSERT INTO app.system_event(at,event,actor) VALUES(greatest(stamp+1,billing.now_ms()),
   CASE WHEN enabled THEN 'operator_daily_on' ELSE 'operator_daily_off' END,who);
 RETURN jsonb_build_object('changed',true);
END $$;

-- Keep the existing request lock, journals, ceiling and wallet reconciliation.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('app.operator_status(text)',
   $a$CASE WHEN details IS NOT NULL THEN details$a$,
   $b$CASE WHEN details IS NOT NULL AND app.mail_operator() IS NOT NULL
     AND app.config('credential')::jsonb->>'kind'='session' THEN details$b$),
  ('app.operator_organizations(text,text,boolean,integer)',
   $a$'credit',billing.test_profile()$a$,
   $b$'credit',billing.test_profile() OR app.service_mode() IN ('cloud','connect-cloud')$b$),
  ('app.operator_credit(uuid,uuid,integer,text)',
   $a$IF request IS NULL OR note IS NULL OR amount IS NULL$a$,
   $b$IF request IS NULL OR note IS NULL OR length(btrim(note)) NOT BETWEEN 1 AND 500
     OR note !~ '[^[:space:]]' OR note ~ '[[:cntrl:]]' OR length(note)>500 OR amount IS NULL$b$),
  ('app.operator_credit(uuid,uuid,integer,text)',
   $a$-- The book is closed to real installations until billing is released.
   IF NOT billing.test_profile() THEN RETURN jsonb_build_object('error','forbidden'); END IF;$a$,
   $b$PERFORM billing.lock_wallet(team,'operator:'||team::text);
   IF billing.book_open(team) IS NOT TRUE THEN RETURN jsonb_build_object('error','forbidden'); END IF;
   IF EXISTS(SELECT FROM billing.ledger_event WHERE id=request) THEN RETURN jsonb_build_object('error','conflict'); END IF;$b$),
  ('app.operator_credit(uuid,uuid,integer,text)',
   $a$billing.grant_gift(team,request,gen_random_uuid(),'operator:'||team::text,amount,at_ms,NULL)$a$,
   $b$billing.grant_payment_gift(team,request,gen_random_uuid(),'operator:'||team::text,amount,at_ms,NULL,1)$b$)
 ) AS edits(target,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.target::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected operator definition'; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION billing.operator_stop_sales(text,text),billing.operator_connect_limit(bigint,bigint,text,text),
 app.operator_daily(boolean) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION billing.operator_stop_sales(text,text),billing.operator_connect_limit(bigint,bigint,text,text),
 app.operator_daily(boolean) TO cf_app;
