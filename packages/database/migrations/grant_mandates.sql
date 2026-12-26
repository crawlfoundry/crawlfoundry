-- The budget of a connection: what an owner lets one program buy without asking
-- (docs/adr/0020-agent-access.md). It is counted in billing.budget beside every
-- other limit, so the tightest one wins and nothing is booked twice.
CREATE TABLE app.grant_mandate(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 grant_id uuid NOT NULL REFERENCES app.access_grant(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES app.organization(id),
 sites uuid[] NOT NULL CONSTRAINT grant_mandate_sites CHECK(cardinality(sites) BETWEEN 1 AND 100),
 groups text[] NOT NULL CONSTRAINT grant_mandate_groups CHECK(cardinality(groups)>0 AND groups<@app.grant_areas()),
 payer text NOT NULL CONSTRAINT grant_mandate_payer CHECK(payer IN ('wallet','connect','supplier')),
 -- Where the installation bought data when the owner agreed. Another way rests the budget.
 supply text NOT NULL,
 per_purchase_cents integer NOT NULL,
 per_period_cents integer NOT NULL,
 total_cents integer NOT NULL,
 CONSTRAINT grant_mandate_cents CHECK(per_purchase_cents>=0 AND per_period_cents>=0 AND total_cents>=0),
 starts_at bigint NOT NULL,
 ends_at bigint NOT NULL,
 -- What was agreed to, word for word. Lowering never changes it.
 terms jsonb NOT NULL,
 wording text NOT NULL CONSTRAINT grant_mandate_wording CHECK(length(wording) BETWEEN 1 AND 2000),
 confirmed_by text NOT NULL,
 paused_at bigint,
 ended_at bigint,
 CONSTRAINT grant_mandate_time CHECK(ends_at>=starts_at AND ends_at<=starts_at+31536000000)
);
CREATE UNIQUE INDEX grant_mandate_open ON app.grant_mandate(grant_id) WHERE ended_at IS NULL;
CREATE INDEX grant_mandate_history ON app.grant_mandate(grant_id,starts_at DESC);
CREATE INDEX grant_mandate_organization ON app.grant_mandate(organization_id);
ALTER TABLE app.grant_mandate ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.grant_mandate FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.grant_mandate TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.grant_mandate FROM PUBLIC,cf_app,cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+1,'app.grant_mandate','cascade',NULL,NULL,NULL,'{}'::jsonb,'with app.access_grant';

-- Nothing but a new confirmation of an owner gives a program more.
CREATE FUNCTION app.guard_mandate() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (NEW.id,NEW.grant_id,NEW.organization_id,NEW.sites,NEW.payer,NEW.supply,NEW.starts_at,NEW.terms,NEW.wording,NEW.confirmed_by)
     IS DISTINCT FROM (OLD.id,OLD.grant_id,OLD.organization_id,OLD.sites,OLD.payer,OLD.supply,OLD.starts_at,OLD.terms,OLD.wording,OLD.confirmed_by)
   OR NOT NEW.groups<@OLD.groups OR NEW.per_purchase_cents>OLD.per_purchase_cents OR NEW.per_period_cents>OLD.per_period_cents
   OR NEW.total_cents>OLD.total_cents OR NEW.ends_at>OLD.ends_at OR (OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at)
 THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_mandate BEFORE UPDATE ON app.grant_mandate FOR EACH ROW EXECUTE FUNCTION app.guard_mandate();

ALTER TABLE billing.budget DROP CONSTRAINT budget_kind;
-- grant: a budget of a connection, in total and per 30 days. purchase: one confirmed preview.
ALTER TABLE billing.budget ADD CONSTRAINT budget_kind CHECK(kind IN
 ('installation','person','organization','customer','workspace','host','member','grant','purchase'));
CREATE FUNCTION billing.open_budget(label text,target text,most integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES(gen_random_uuid(),label,target,'cents','lifetime',most)
 ON CONFLICT(kind,subject,unit,period) DO NOTHING $$;
-- Charged and reserved. Both end up in the same row of billing.counter.
CREATE FUNCTION billing.budget_use(label text,target text) RETURNS TABLE(charged bigint,held bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(c.consumed),0)::bigint,coalesce(sum(c.reserved),0)::bigint
 FROM billing.budget b JOIN billing.counter c ON c.budget=b.id WHERE b.kind=label AND b.subject=target AND b.unit='cents' $$;

-- Who pays for bought data at the moment.
CREATE FUNCTION app.current_payer() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE app.supply_source('data') WHEN 'cloud' THEN 'wallet' WHEN 'connect' THEN 'connect' WHEN 'own_key' THEN 'supplier' END $$;
-- Fixed periods of 30 days from the confirmation. Calendar months would let 90 days touch four of them.
CREATE FUNCTION app.mandate_period(m app.grant_mandate,at_ms bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT greatest(0,(at_ms-m.starts_at)/2592000000) $$;
CREATE FUNCTION app.newest_mandate(key_id uuid) RETURNS app.grant_mandate
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT m FROM app.grant_mandate m WHERE m.grant_id=key_id ORDER BY m.ended_at IS NULL DESC,m.starts_at DESC,m.id LIMIT 1 $$;
CREATE FUNCTION app.mandate_left(m app.grant_mandate,at_ms bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('perPurchaseCents',m.per_purchase_cents,'periodLeftCents',greatest(0,m.per_period_cents-p.charged-p.held),
   'periodEndsAt',least(m.ends_at,m.starts_at+(app.mandate_period(m,at_ms)+1)*2592000000),
   'totalLeftCents',greatest(0,m.total_cents-t.charged-t.held),'endsAt',m.ends_at,'paused',m.paused_at IS NOT NULL)
 FROM billing.budget_use('grant',m.id||':'||app.mandate_period(m,at_ms)) p,billing.budget_use('grant',m.id::text) t
 WHERE m.id IS NOT NULL $$;

-- Every other call here is made by an owner in the browser (app.connection_owner).
-- ask: the terms, payer and wording as the owner saw them.
CREATE FUNCTION app.write_mandate(g app.access_grant,who text,ask jsonb,sentence text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); days integer:=(ask->>'days')::integer;
BEGIN
 IF (days BETWEEN 1 AND 365 AND (ask->>'perPurchaseCents')::integer>=1 AND (ask->>'perPurchaseCents')::integer<=(ask->>'perPeriodCents')::integer
   AND (ask->>'perPeriodCents')::integer<=(ask->>'totalCents')::integer AND ask->'confirmed'='true'::jsonb) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 UPDATE app.grant_mandate SET ended_at=at_ms WHERE grant_id=g.id AND ended_at IS NULL;
 INSERT INTO app.grant_mandate(grant_id,organization_id,sites,groups,payer,supply,per_purchase_cents,per_period_cents,total_cents,
   starts_at,ends_at,terms,wording,confirmed_by)
 VALUES(g.id,g.organization_id,ARRAY(SELECT t.workspace_id FROM app.grant_site t WHERE t.grant_id=g.id ORDER BY t.workspace_id),
   ARRAY(SELECT v FROM jsonb_array_elements_text(ask->'groups') v ORDER BY v),ask->>'payer',app.supply_source('data'),
   (ask->>'perPurchaseCents')::integer,(ask->>'perPeriodCents')::integer,(ask->>'totalCents')::integer,
   at_ms,at_ms+days*86400000::bigint,ask,sentence,who);
END $$;
-- Locks the connection. NULL when it ended or belongs to another organization.
CREATE FUNCTION app.lock_connection(team uuid,key_id uuid) RETURNS app.access_grant
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant;
BEGIN
 PERFORM FROM app.workspace w WHERE w.id IN (SELECT t.workspace_id FROM app.grant_site t JOIN app.access_grant x ON x.id=t.grant_id
   WHERE t.grant_id=key_id AND x.organization_id=team) ORDER BY w.id FOR UPDATE;
 SELECT * INTO g FROM app.access_grant x WHERE x.id=key_id AND x.organization_id=team AND app.live_grant(x) FOR UPDATE;
 RETURN g;
END $$;
CREATE FUNCTION app.mandate_changed(g app.access_grant,what text,who text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.connection_changed(g,what,who,ARRAY(SELECT t.workspace_id FROM app.grant_site t WHERE t.grant_id=g.id)) $$;
CREATE FUNCTION app.confirm_mandate(team uuid,key_id uuid,ask jsonb,sentence text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); g app.access_grant:=app.lock_connection(team,key_id);
BEGIN
 IF g.id IS NULL THEN RETURN 'not_found'; END IF;
 -- The owner agreed to another payer than the one of now.
 IF ask->>'payer' IS DISTINCT FROM app.current_payer() THEN RETURN 'conflict'; END IF;
 PERFORM app.write_mandate(g,who,ask,sentence);
 PERFORM app.mandate_changed(g,'grant_budget_confirmed',who);
 RETURN 'ok';
END $$;
-- Downwards only and at once. ask: budgetId with groups, amounts and endsAt. What is missing stays.
CREATE FUNCTION app.lower_mandate(team uuid,key_id uuid,ask jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); g app.access_grant:=app.lock_connection(team,key_id); m app.grant_mandate;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); kept text[];
BEGIN
 SELECT * INTO m FROM app.grant_mandate x WHERE x.grant_id=g.id AND x.id=(ask->>'budgetId')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 kept:=CASE WHEN ask ? 'groups' THEN ARRAY(SELECT v FROM jsonb_array_elements_text(ask->'groups') v ORDER BY v) ELSE m.groups END;
 IF m.ended_at IS NOT NULL OR NOT kept<@m.groups OR (ask->>'perPurchaseCents')::integer>m.per_purchase_cents
   OR (ask->>'perPeriodCents')::integer>m.per_period_cents OR (ask->>'totalCents')::integer>m.total_cents
   OR (ask->>'endsAt')::bigint>m.ends_at THEN RETURN 'conflict'; END IF;
 UPDATE app.grant_mandate SET groups=kept,per_purchase_cents=coalesce((ask->>'perPurchaseCents')::integer,per_purchase_cents),
   per_period_cents=coalesce((ask->>'perPeriodCents')::integer,per_period_cents),total_cents=coalesce((ask->>'totalCents')::integer,total_cents),
   ends_at=greatest(starts_at,coalesce((ask->>'endsAt')::bigint,ends_at)) WHERE id=m.id RETURNING * INTO m;
 UPDATE billing.budget SET maximum=least(maximum,CASE WHEN subject=m.id::text THEN m.total_cents ELSE m.per_period_cents END)
   WHERE kind='grant' AND (subject=m.id::text OR subject LIKE m.id||':%');
 PERFORM app.mandate_changed(g,'grant_budget_lowered',who);
 RETURN 'ok';
END $$;
CREATE FUNCTION app.set_mandate(team uuid,key_id uuid,budget uuid,action text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.connection_owner(team,true); g app.access_grant:=app.lock_connection(team,key_id); m app.grant_mandate;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF (action IN ('pause','resume','end')) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO m FROM app.grant_mandate x WHERE x.grant_id=g.id AND x.id=budget FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF m.ended_at IS NOT NULL THEN RETURN CASE WHEN action='end' THEN 'ok' ELSE 'conflict' END; END IF;
 UPDATE app.grant_mandate SET paused_at=CASE action WHEN 'pause' THEN coalesce(paused_at,at_ms) WHEN 'end' THEN paused_at END,
   ended_at=CASE WHEN action='end' THEN at_ms END WHERE id=m.id;
 PERFORM app.mandate_changed(g,'grant_budget_'||CASE action WHEN 'pause' THEN 'paused' WHEN 'resume' THEN 'resumed' ELSE 'ended' END,who);
 RETURN 'ok';
END $$;
