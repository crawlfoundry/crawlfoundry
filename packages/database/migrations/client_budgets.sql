-- Client limits share the monthly counters and settlement paths of the payer.
DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['billing.budget_ceiling','app.budget_delegate'] LOOP
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('CREATE POLICY maintenance ON %s TO cf_migrate USING (true) WITH CHECK (true)',rel);
   EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,cf_app,cf_worker',rel);
 END LOOP;
 INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'billing.budget_ceiling','erase','kind=''workspace'' AND target=$1',
   'organization_id=$1',NULL,'{}','Monthly ceiling' FROM app.erasure_rule;
 INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'app.budget_delegate','erase','workspace_id=$1',
   'organization_id=$1','user_id=$1','{}','Website budget delegation' FROM app.erasure_rule;
END $$;

CREATE FUNCTION billing.client_scope(m app.membership,client uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.active AND m.level<>'customer' AND (m.role IN ('owner','admin') OR m.scope='all' OR
   (m.scope='customer' AND EXISTS(SELECT FROM app.assignment a
     WHERE a.organization_id=m.organization_id AND a.user_id=m.user_id AND a.target=client)))
$$;

CREATE FUNCTION billing.can_budget(m app.membership,k text,dest uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.active AND (m.role IN ('owner','admin') OR (m.level='manage' AND CASE k
   WHEN 'customer' THEN billing.client_scope(m,dest)
   WHEN 'workspace' THEN EXISTS(SELECT FROM app.budget_delegate d JOIN app.authority(m.user_id,dest) a ON a.site=d.workspace_id
     WHERE d.organization_id=m.organization_id AND a.org=m.organization_id
       AND d.user_id=m.user_id AND d.incarnation=m.incarnation AND d.workspace_id=dest)
   ELSE false END))
$$;

-- The wallet serializes purchases and moves. Check the session and membership again after waiting.
CREATE FUNCTION billing.lock_client(team uuid,expected text,version integer,k text,dest uuid) RETURNS app.membership
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; client uuid;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.channel() IS DISTINCT FROM 'app' OR app.org_info(team) IS NULL
   OR k IS NULL OR k NOT IN ('workspace','customer') OR dest IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN NULL; END IF;
 client:=CASE WHEN k='customer' THEN dest ELSE
   (SELECT customer_id FROM app.workspace WHERE id=dest AND organization_id=team) END;
 PERFORM FROM app.customer WHERE id=client AND organization_id=team AND (k='workspace' OR name IS NOT NULL)
   AND NOT EXISTS(SELECT FROM app.closure WHERE kind='customer' AND target=client::text) FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF k='workspace' THEN
   PERFORM FROM app.workspace WHERE id=dest AND organization_id=team AND customer_id=client
     AND app.closure_state(id) IS NULL FOR UPDATE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 PERFORM FROM billing.budget WHERE unit='cents' AND period='monthly'
   AND (kind,subject) IN (('organization',team::text),('customer',client::text),(k,dest::text))
   ORDER BY id FOR UPDATE;
 SELECT u.* INTO m FROM app.membership u JOIN app.identity() i ON i.actor=u.user_id
   WHERE u.organization_id=team AND u.active AND i.granted_site IS NULL AND i.granted_org IS NULL
     AND u.level<>'customer' AND app.org_stamp(u)=expected;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN m;
END $$;

CREATE OR REPLACE FUNCTION billing.member_zone(team uuid,zone_name text,at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b uuid;
BEGIN
 FOR b IN SELECT x.id FROM billing.budget x JOIN (
   SELECT 'member' AS kind,billing.member_subject(team,user_id) AS subject FROM app.membership WHERE organization_id=team
   UNION ALL SELECT 'customer',id::text FROM app.customer WHERE organization_id=team
   UNION ALL SELECT 'workspace',id::text FROM app.workspace WHERE organization_id=team
 ) a USING(kind,subject) WHERE x.period='monthly' ORDER BY x.id FOR UPDATE OF x LOOP
   PERFORM billing.roll_period(b,at_ms);
   UPDATE billing.period_state SET zone=zone_name,started_at=billing.month_start(at_ms,zone_name) WHERE budget=b;
 END LOOP;
END $$;

-- The first limit and a read before it exists use the same calendar and sources.
CREATE FUNCTION billing.client_month(team uuid,cap uuid,start_ms bigint)
RETURNS TABLE(site uuid,client uuid,held bigint,spent bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.workspace_id,o.customer_id,0::bigint,j.amount::bigint FROM billing.journal j JOIN jobs.operation o
   ON o.id=j.operation_id AND o.workspace_id=j.workspace_id
 WHERE o.organization_id=team AND j.entry='capture' AND j.created_at>=start_ms
 UNION ALL
 SELECT o.workspace_id,o.customer_id,j.amount,0 FROM billing.journal j JOIN jobs.operation o
   ON o.id=j.operation_id AND o.workspace_id=j.workspace_id
 WHERE o.organization_id=team AND j.entry='reserve' AND j.amount>0
   AND NOT EXISTS(SELECT FROM billing.journal r WHERE r.operation_id=o.id AND r.entry<>'reserve')
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN CASE WHEN o.plan#>>'{quote,channel}'='selfhost' AND o.sent_at IS NOT NULL
     THEN coalesce((o.receipt->>'costCents')::integer,o.exposure) ELSE o.charged END ELSE 0 END
 FROM billing.keyword_hold h JOIN jobs.keyword_order o ON o.id=h.order_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR o.settled_at>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN billing.market_cost(o) ELSE 0 END
 FROM billing.market_hold h JOIN jobs.market_order o ON o.id=h.order_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR o.settled_at>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN billing.check_cost(o) ELSE 0 END
 FROM billing.check_hold h JOIN jobs.check_order o ON o.id=h.order_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR o.settled_at>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN billing.local_volume_cost(o) ELSE 0 END
 FROM billing.local_volume_hold h JOIN jobs.local_volume_order o ON o.id=h.order_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR o.settled_at>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN h.captured ELSE 0 END
 FROM billing.discovery_hold h JOIN data.discovery_task o ON o.id=h.task_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR h.settled_at>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN coalesce(o.charged_cents,h.amount) ELSE 0 END
 FROM billing.agent_hold h JOIN jobs.agent_run o ON o.id=h.run_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR o.settled_at>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN coalesce(h.captured,o.charged_cents,h.amount) ELSE 0 END
 FROM billing.visibility_exploration_hold h JOIN data.visibility_exploration o ON o.id=h.exploration_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR coalesce(h.settled_at,o.finished_at)>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN coalesce(h.captured,o.charged_cents,h.amount) ELSE 0 END
 FROM billing.visibility_hold h JOIN data.visibility_run o ON o.id=h.run_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR coalesce(h.settled_at,o.finished_at)>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN h.captured ELSE 0 END
 FROM billing.visibility_batch_hold h JOIN jobs.visibility_batch o ON o.id=h.batch_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR h.settled_at>=start_ms)
 UNION ALL
 SELECT d.workspace_id,d.customer_id,0,d.charged_cents FROM billing.discovery_archive d
 WHERE d.organization_id=team AND d.finished_at>=start_ms
 UNION ALL
 SELECT a.workspace_id,a.customer_id,CASE WHEN a.settled_at IS NULL THEN a.maximum_cents ELSE 0 END,
   CASE WHEN a.settled_at IS NOT NULL THEN coalesce(a.cost_cents,a.maximum_cents) ELSE 0 END
 FROM jobs.area_run a WHERE a.organization_id=team AND (a.settled_at IS NULL OR a.settled_at>=start_ms)
   AND a.holds @> jsonb_build_array(jsonb_build_object('id',cap))
 UNION ALL
 SELECT j.workspace_id,j.customer_id,CASE WHEN j.settled_at IS NULL THEN j.maximum_cents ELSE 0 END,
   CASE WHEN j.settled_at IS NOT NULL THEN coalesce(j.charged_cents,j.maximum_cents) ELSE 0 END
 FROM jobs.company_brief j WHERE j.organization_id=team AND (j.settled_at IS NULL OR j.settled_at>=start_ms)
   AND j.holds @> jsonb_build_array(jsonb_build_object('budget',cap))
$$;

-- Mirror the payer's holds once. Settlements and corrections follow the recorded budget ID.
CREATE FUNCTION billing.seed_client(team uuid,k text,dest uuid,fresh uuid,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE cap uuid; area text; start_ms bigint; item record; ending uuid[];
BEGIN
 SELECT b.id,p.zone INTO STRICT cap,area FROM billing.budget b JOIN billing.period_state p ON p.budget=b.id
   WHERE b.kind='organization' AND b.subject=team::text AND b.unit='cents' AND b.period='monthly';
 start_ms:=billing.month_start(at_ms,area);
 -- Include orders still open from previous months. Their settlement can lock the order first.
 SELECT array_agg(ref) INTO ending FROM (
   SELECT task_id AS ref FROM billing.discovery_hold WHERE budget=cap AND NOT settled
   UNION ALL SELECT run_id FROM billing.visibility_hold WHERE budget=cap AND NOT settled
   UNION ALL SELECT exploration_id FROM billing.visibility_exploration_hold WHERE budget=cap AND NOT settled
   UNION ALL SELECT run_id FROM billing.agent_hold WHERE budget=cap AND NOT settled
   UNION ALL SELECT order_id FROM billing.check_hold WHERE budget=cap AND NOT settled
 ) pending;
 PERFORM FROM data.discovery_task WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
 PERFORM FROM data.visibility_run WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
 PERFORM FROM data.visibility_exploration WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
 PERFORM FROM jobs.agent_run WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
 PERFORM FROM jobs.check_order WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
 UPDATE billing.period_state SET zone=area,started_at=start_ms WHERE budget=fresh;
 INSERT INTO billing.counter(budget,"window",reserved,consumed)
 SELECT fresh,'monthly',coalesce(sum(held),0),coalesce(sum(spent),0)
 FROM billing.client_month(team,cap,start_ms) WHERE (CASE WHEN k='workspace' THEN site ELSE client END)=dest;
 INSERT INTO billing.hold(workspace_id,operation_id,budget,"window",amount)
 SELECT o.workspace_id,o.id,fresh,'monthly',j.amount FROM billing.journal j JOIN jobs.operation o
   ON o.id=j.operation_id AND o.workspace_id=j.workspace_id
 WHERE o.organization_id=team AND j.entry='reserve' AND j.amount>0
   AND (CASE WHEN k='workspace' THEN o.workspace_id ELSE o.customer_id END)=dest
   AND NOT EXISTS(SELECT FROM billing.journal r WHERE r.operation_id=o.id AND r.entry<>'reserve');
 FOR item IN SELECT * FROM (VALUES
   ('keyword_hold','jobs.keyword_order','order_id','o.settled_at'),
   ('market_hold','jobs.market_order','order_id','o.settled_at'),
   ('check_hold','jobs.check_order','order_id','o.settled_at'),
   ('local_volume_hold','jobs.local_volume_order','order_id','o.settled_at'),
   ('discovery_hold','data.discovery_task','task_id','h.settled_at'),
   ('agent_hold','jobs.agent_run','run_id','o.settled_at'),
   ('visibility_exploration_hold','data.visibility_exploration','exploration_id','coalesce(h.settled_at,o.finished_at)'),
   ('visibility_hold','data.visibility_run','run_id','coalesce(h.settled_at,o.finished_at)'),
   ('visibility_batch_hold','jobs.visibility_batch','batch_id','h.settled_at')
 ) v(rel,orders,key,ended) LOOP
   EXECUTE format($query$
     INSERT INTO billing.%I SELECT (jsonb_populate_record(h,jsonb_build_object('budget',$5))).*
     FROM billing.%I h JOIN %s o ON o.id=h.%I
     WHERE h.budget=$1 AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR %s>=$2)
       AND (CASE WHEN $3='workspace' THEN o.workspace_id ELSE o.customer_id END)=$4
   $query$,item.rel,item.rel,item.orders,item.key,item.ended) USING cap,start_ms,k,dest,fresh;
 END LOOP;
 UPDATE jobs.area_run SET holds=holds||jsonb_build_object('id',fresh,'bucket','monthly')
 WHERE organization_id=team AND (CASE WHEN k='workspace' THEN workspace_id ELSE customer_id END)=dest
   AND settled_at IS NULL AND holds @> jsonb_build_array(jsonb_build_object('id',cap));
 UPDATE jobs.company_brief SET holds=holds||jsonb_build_object('budget',fresh,'window','monthly')
 WHERE organization_id=team AND (CASE WHEN k='workspace' THEN workspace_id ELSE customer_id END)=dest
   AND settled_at IS NULL AND holds @> jsonb_build_array(jsonb_build_object('budget',cap));
END $$;

CREATE FUNCTION billing.client_budget(team uuid,expected text,version integer,k text,dest uuid,cents integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.lock_client(team,expected,version,k,dest);
 b billing.budget; prior integer; next_max integer:=coalesce(cents,2147483647);
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); label text;
BEGIN
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF billing.can_budget(m,k,dest) IS NOT TRUE OR cents NOT BETWEEN 0 AND 2147483646 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO b FROM billing.budget WHERE kind=k AND subject=dest::text AND unit='cents' AND period='monthly' FOR UPDATE;
 prior:=coalesce(b.maximum,2147483647);
 IF b.id IS NOT NULL THEN PERFORM billing.roll_period(b.id,at_ms); END IF;
 IF EXISTS(SELECT FROM billing.budget_ceiling WHERE organization_id=team AND kind=k AND target=dest AND ceiling_cents<next_max)
   OR (k='workspace' AND EXISTS(SELECT FROM billing.budget x JOIN app.workspace w ON w.id=dest AND w.organization_id=team
     WHERE (x.kind,x.subject) IN (('organization',team::text),('customer',w.customer_id::text))
       AND x.unit='cents' AND x.period='monthly' AND x.maximum<cents))
 THEN RETURN jsonb_build_object('error','limit_reached'); END IF;
 IF b.id IS NULL AND cents IS NOT NULL THEN
   INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES(gen_random_uuid(),k,dest::text,'cents','monthly',next_max) RETURNING * INTO b;
   PERFORM billing.seed_client(team,k,dest,b.id,at_ms);
 END IF;
 IF EXISTS(SELECT FROM billing.counter WHERE budget=b.id AND "window"='monthly' AND reserved>next_max)
 THEN RAISE SQLSTATE 'CF116'; END IF;
 IF prior<>next_max THEN
   UPDATE billing.budget SET maximum=next_max,
     set_by=CASE WHEN cents IS NULL THEN NULL WHEN m.role IN ('owner','admin') THEN 'admin' ELSE 'manager' END
   WHERE id=b.id AND kind=k AND subject=dest::text;
   label:=CASE WHEN k='customer' THEN (SELECT name FROM app.customer WHERE id=dest AND organization_id=team)
     ELSE (SELECT domain FROM app.workspace WHERE id=dest AND organization_id=team) END;
   PERFORM app.org_event(team,CASE WHEN k='customer' THEN 'customerBudget' ELSE 'siteBudget' END,m.user_id,dest::text,label,
     coalesce(nullif(prior,2147483647)::text,'none'),coalesce(cents::text,'none'));
 END IF;
 RETURN jsonb_build_object('organizationId',team);
EXCEPTION WHEN lock_not_available THEN
 RETURN jsonb_build_object('error','conflict');
WHEN SQLSTATE 'CF116' THEN
 RETURN jsonb_build_object('error','conflict','reason','budget_held');
END $$;

CREATE FUNCTION billing.budget_ceiling_set(team uuid,expected text,version integer,k text,dest uuid,cents integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.lock_client(team,expected,version,k,dest); prior integer; current_max integer;
 result jsonb:=jsonb_build_object('organizationId',team); label text;
BEGIN
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF m.role NOT IN ('owner','admin') OR cents NOT BETWEEN 0 AND 2147483646 THEN RAISE insufficient_privilege; END IF;
 SELECT ceiling_cents INTO prior FROM billing.budget_ceiling WHERE organization_id=team AND kind=k AND target=dest FOR UPDATE;
 IF prior IS NOT DISTINCT FROM cents THEN RETURN result; END IF;
 SELECT maximum INTO current_max FROM billing.budget WHERE kind=k AND subject=dest::text AND period='monthly' AND unit='cents';
 IF coalesce(current_max,2147483647)>cents THEN
   result:=billing.client_budget(team,expected,version,k,dest,cents);
   IF result ? 'error' THEN RETURN result; END IF;
 END IF;
 IF cents IS NULL THEN
   DELETE FROM billing.budget_ceiling WHERE organization_id=team AND kind=k AND target=dest;
 ELSE
   INSERT INTO billing.budget_ceiling VALUES(team,k,dest,cents,m.user_id,floor(extract(epoch FROM clock_timestamp())*1000))
     ON CONFLICT(organization_id,kind,target) DO UPDATE SET ceiling_cents=excluded.ceiling_cents,
       set_by=excluded.set_by,updated_at=excluded.updated_at;
 END IF;
 label:=CASE WHEN k='customer' THEN (SELECT name FROM app.customer WHERE id=dest AND organization_id=team)
   ELSE (SELECT domain FROM app.workspace WHERE id=dest AND organization_id=team) END;
 PERFORM app.org_event(team,'budgetCeiling',m.user_id,dest::text,label,coalesce(prior::text,'none'),coalesce(cents::text,'none'));
 RETURN result;
END $$;

CREATE FUNCTION app.budget_delegate_set(team uuid,expected text,version integer,w uuid,person text,enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.lock_client(team,expected,version,'workspace',w); u app.membership;
BEGIN
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF m.role NOT IN ('owner','admin') OR enabled IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO u FROM app.membership WHERE organization_id=team AND user_id=person AND active FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF enabled THEN
   IF u.role<>'member' OR u.level<>'manage' OR NOT EXISTS(SELECT FROM app.authority(person,w) a WHERE a.org=team)
   THEN RAISE insufficient_privilege; END IF;
   INSERT INTO app.budget_delegate VALUES(team,person,u.incarnation,w,m.user_id,floor(extract(epoch FROM clock_timestamp())*1000))
     ON CONFLICT DO NOTHING;
 ELSE
   DELETE FROM app.budget_delegate WHERE organization_id=team AND workspace_id=w AND user_id=person;
 END IF;
 IF FOUND THEN
   PERFORM app.org_event(team,'budgetDelegate',m.user_id,person,(SELECT domain FROM app.workspace WHERE id=w AND organization_id=team),
     (NOT enabled)::text,enabled::text);
 END IF;
 RETURN jsonb_build_object('organizationId',team);
END $$;

CREATE FUNCTION app.customer_markup(team uuid,expected text,version integer,client uuid,bps integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership:=billing.lock_client(team,expected,version,'customer',client); c app.customer;
BEGIN
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF bps<0 OR NOT (m.billing OR m.role IN ('owner','admin')) OR billing.client_scope(m,client) IS NOT TRUE
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT c FROM app.customer WHERE organization_id=team AND id=client AND name IS NOT NULL;
 IF c.markup_bps IS DISTINCT FROM bps THEN
   UPDATE app.customer SET markup_bps=bps WHERE id=client AND organization_id=team;
   PERFORM app.org_event(team,'customerMarkup',m.user_id,client::text,c.name,c.markup_bps::text,bps::text);
 END IF;
 RETURN jsonb_build_object('organizationId',team);
END $$;

CREATE FUNCTION billing.budgets(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; admin boolean; at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR app.channel() IS DISTINCT FROM 'app' OR app.org_info(team) IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT u.* INTO m FROM app.identity() i JOIN app.membership u ON u.user_id=i.actor
 WHERE i.granted_site IS NULL AND i.granted_org IS NULL AND u.organization_id=team AND u.active AND u.level<>'customer';
 IF NOT FOUND OR (m.role='member' AND NOT m.billing AND m.level<>'manage') THEN RAISE insufficient_privilege; END IF;
 admin:=m.role IN ('owner','admin');
 RETURN (WITH period AS MATERIALIZED (
   SELECT b.id,p.zone,billing.month_start(at_ms,p.zone) AS first_ms
   FROM billing.budget b JOIN billing.period_state p ON p.budget=b.id
   WHERE b.kind='organization' AND b.subject=team::text AND b.unit='cents' AND b.period='monthly'
 ), actual AS MATERIALIZED (
   SELECT k.kind,k.dest,sum(x.held) AS held,sum(x.spent+x.held) AS used
   FROM period p CROSS JOIN LATERAL billing.client_month(team,p.id,p.first_ms) x
   CROSS JOIN LATERAL (VALUES ('customer',x.client),('workspace',x.site)) k(kind,dest)
   WHERE x.site IS NOT NULL
   GROUP BY k.kind,k.dest
 ), targets AS (
   SELECT 'customer' AS kind,c.id AS dest,c.markup_bps FROM app.customer c WHERE c.organization_id=team AND c.name IS NOT NULL
     AND billing.client_scope(m,c.id) AND NOT EXISTS(SELECT FROM app.closure x WHERE x.kind='customer' AND x.target=c.id::text)
   UNION ALL
   SELECT 'workspace',s.site,NULL FROM app.sites(NULL) s WHERE s.org=team AND app.closure_state(s.site) IS NULL
     AND (admin OR m.billing OR billing.can_budget(m,'workspace',s.site))
 ), entries AS (
   SELECT t.*,nullif(b.maximum,2147483647) AS maximum,c.ceiling_cents,
     CASE WHEN b.maximum<2147483647 THEN b.set_by END AS setter,
     CASE WHEN NOT EXISTS(SELECT FROM period) THEN 'missing_period'
       WHEN t.kind='customer' AND EXISTS(SELECT FROM actual WHERE kind='customer' AND dest IS NULL AND used>0)
         THEN 'missing_customer' END AS reason,
     CASE WHEN b.id IS NULL THEN coalesce(a.used,0) ELSE billing.used(b,at_ms) END AS used,
     CASE WHEN b.id IS NULL THEN coalesce(a.held,0) ELSE coalesce(r.reserved,0) END AS held
   FROM targets t LEFT JOIN actual a USING(kind,dest)
   LEFT JOIN billing.budget b ON b.kind=t.kind AND b.subject=t.dest::text AND b.unit='cents' AND b.period='monthly'
   LEFT JOIN billing.counter r ON r.budget=b.id AND r."window"='monthly'
   LEFT JOIN billing.budget_ceiling c ON c.organization_id=team AND c.kind=t.kind AND c.target=t.dest
 )
 SELECT jsonb_build_object('organizationId',team,'revision',(SELECT revision FROM app.organization WHERE id=team),
   'zone',(SELECT zone FROM period),
   'items',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',t.kind,'target',t.dest,
     'maximumCents',t.maximum,'ceilingCents',t.ceiling_cents,'setBy',t.setter,'usageReason',t.reason,
     'reservedCents',CASE WHEN t.reason IS NULL THEN t.held END,
     'usedCents',CASE WHEN t.reason IS NULL THEN t.used END,'canChange',billing.can_budget(m,t.kind,t.dest),
     'managers',CASE WHEN admin THEN (
       SELECT jsonb_build_object('names',coalesce((array_agg(u.name ORDER BY u.name,u.id))[1:5],'{}'),'count',count(*))
       FROM app.membership manager JOIN auth."user" u ON u.id=manager.user_id
       WHERE manager.organization_id=team AND billing.can_budget(manager,t.kind,t.dest)
         AND NOT EXISTS(SELECT FROM app.account_state a WHERE a.user_id=u.id AND a.blocked_at IS NOT NULL)
     ) END)
     ||CASE WHEN t.kind='customer' AND (m.billing OR admin) THEN jsonb_build_object('markupBps',t.markup_bps) ELSE '{}'::jsonb END
     ORDER BY t.kind,t.dest) FROM entries t),'[]'::jsonb),
   'delegates',coalesce((SELECT jsonb_agg(jsonb_build_object('workspaceId',d.workspace_id,'userId',d.user_id)
     ORDER BY d.workspace_id,d.user_id) FROM app.budget_delegate d JOIN app.membership u
     ON u.organization_id=d.organization_id AND u.user_id=d.user_id AND u.incarnation=d.incarnation AND u.active
     WHERE admin AND d.organization_id=team AND app.closure_state(d.workspace_id) IS NULL),'[]'::jsonb)));
END $$;

REVOKE ALL ON FUNCTION billing.lock_client(uuid,text,integer,text,uuid),billing.client_scope(app.membership,uuid),
 billing.can_budget(app.membership,text,uuid),billing.client_month(uuid,uuid,bigint),billing.seed_client(uuid,text,uuid,uuid,bigint),
 billing.client_budget(uuid,text,integer,text,uuid,integer),billing.budget_ceiling_set(uuid,text,integer,text,uuid,integer),
 app.budget_delegate_set(uuid,text,integer,uuid,text,boolean),billing.budgets(uuid),app.customer_markup(uuid,text,integer,uuid,integer)
 FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.client_budget(uuid,text,integer,text,uuid,integer),
 billing.budget_ceiling_set(uuid,text,integer,text,uuid,integer),app.budget_delegate_set(uuid,text,integer,uuid,text,boolean),
 billing.budgets(uuid),app.customer_markup(uuid,text,integer,uuid,integer) TO cf_app;

-- A handover archives the original and creates a fresh site with its own jobs limit.
CREATE FUNCTION billing.detach_site(team uuid,w uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND organization_id=team) THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app.budget_delegate WHERE organization_id=team AND workspace_id=w;
 DELETE FROM billing.budget_ceiling WHERE organization_id=team AND kind='workspace' AND target=w;
 FOR b IN SELECT id FROM billing.budget WHERE kind='workspace' AND subject=w::text AND unit='cents' AND period='monthly'
   ORDER BY id FOR UPDATE LOOP
   IF EXISTS(SELECT FROM billing.counter WHERE budget=b AND reserved>0) THEN RAISE serialization_failure; END IF;
   BEGIN
     DELETE FROM billing.counter WHERE budget=b;
     DELETE FROM billing.budget WHERE id=b;
   EXCEPTION WHEN foreign_key_violation THEN
     -- Completed orders still reference this ID for corrections. Remove it from all future admissions.
     UPDATE billing.budget SET subject='closed:'||id::text,maximum=0 WHERE id=b;
   END;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION billing.detach_site(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
   ('billing.team_limits(uuid)',
     $a$WHERE r.billing AND b.maximum<2147483647$a$,
     $b$WHERE r.billing AND (b.unit<>'cents' OR r.buys) AND b.maximum<2147483647$b$),
   ('app.forget_person(text,text)',
     $a$DELETE FROM app.appearance WHERE user_id=person;$a$,
     $b$DELETE FROM app.budget_delegate WHERE user_id=person;
 UPDATE app.budget_delegate SET granted_by=NULL WHERE granted_by=person;
 UPDATE billing.budget_ceiling SET set_by=NULL WHERE set_by=person;
 DELETE FROM app.appearance WHERE user_id=person;$b$),
   ('app.transfer_blocks(app.workspace,uuid,text)',
     $a$((b.unit,b.period,b.maximum)<>('jobs','parallel',1) OR EXISTS(
         SELECT FROM billing.counter c WHERE c.budget=b.id AND (c.reserved>0 OR c.consumed>0)))$a$,
     $a$(((b.unit,b.period)<>('cents','monthly') AND (b.unit,b.period,b.maximum)<>('jobs','parallel',1)) OR EXISTS(
         SELECT FROM billing.counter c WHERE c.budget=b.id AND (c.reserved>0 OR ((b.unit,b.period)<>('cents','monthly') AND c.consumed>0))))$a$),
   ('app.handover_blocks(app.workspace,uuid)',
     $a$THEN 'jobs' END,$a$,
     $a$OR EXISTS(SELECT FROM billing.budget b JOIN billing.counter c ON c.budget=b.id
       WHERE b.kind='workspace' AND b.subject=s.id::text AND b.unit='cents' AND c.reserved>0)
     THEN 'jobs' END,$a$),
   ('app.finish_handover(app.site_handover,app.workspace,bigint)',
     $a$UPDATE billing.budget SET maximum=0 WHERE kind='workspace'$a$,
     $a$PERFORM billing.detach_site(h.source,s.id);
 UPDATE billing.budget SET maximum=0 WHERE kind='workspace'$a$),
   ('app.finish_handover(app.site_handover,app.workspace,bigint)',
     $a$VALUES(gen_random_uuid(),'workspace',fresh::text,'jobs','parallel',1);$a$,
     $a$SELECT gen_random_uuid(),'workspace',fresh::text,'jobs','parallel',1
 WHERE NOT EXISTS(SELECT FROM billing.budget WHERE kind='workspace' AND subject=fresh::text AND unit='jobs' AND period='parallel');$a$),
   ('app.erase_finish(app.closure)',
     $a$UPDATE app.customer SET name=NULL WHERE id=c.target::uuid;$a$,
     $a$DELETE FROM billing.budget_ceiling WHERE kind='customer' AND target=c.target::uuid AND organization_id=c.organization_id;
   UPDATE app.customer SET name=NULL,markup_bps=NULL WHERE id=c.target::uuid;$a$),
   ('app.erase_finish(app.closure)',
     $a$UPDATE app.customer SET name=NULL WHERE organization_id=c.target::uuid;$a$,
     $a$UPDATE app.customer SET name=NULL,markup_bps=NULL WHERE organization_id=c.target::uuid;$a$)
 ) changes(fn,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(change.fn::regprocedure),E'\r\n',E'\n');
   change.marker:=replace(change.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,change.marker)) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected definition of %',change.fn; END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;

-- A connection needs every current site of a client, including sites outside a custom selection.
CREATE FUNCTION billing.client_visible(team uuid,client uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.customer c WHERE c.id=client AND c.organization_id=team AND c.name IS NOT NULL
   AND NOT EXISTS(SELECT FROM app.closure x WHERE x.kind='customer' AND x.target=c.id::text))
 AND EXISTS(SELECT FROM app.sites(NULL) s WHERE s.org=team AND s.customer=client)
 AND NOT EXISTS(SELECT FROM app.workspace w WHERE w.organization_id=team AND w.customer_id=client
   AND NOT EXISTS(SELECT FROM app.sites(w.id) s WHERE s.org=team AND s.site=w.id))
$$;
REVOKE ALL ON FUNCTION billing.client_visible(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

-- Keep the existing team_limits array and its organization rows unchanged.
CREATE FUNCTION billing.team_customer_limits(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('customer',c.id,'unit',b.unit,'period',b.period,'maximum',b.maximum,
   'used',billing.used(b,floor(extract(epoch FROM statement_timestamp())*1000)::bigint))
   ORDER BY c.id,b.period,b.unit,b.id),'[]'::jsonb)
 FROM app.team_reader(team) r JOIN app.customer c ON c.organization_id=team
 JOIN billing.budget b ON b.kind='customer' AND b.subject=c.id::text
 WHERE r.billing AND (b.unit<>'cents' OR r.buys) AND b.maximum<2147483647 AND billing.client_visible(team,c.id)
$$;
REVOKE ALL ON FUNCTION billing.team_customer_limits(uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION billing.team_customer_limits(uuid) TO cf_app;

-- Recompute current limits separately from historical bookings.
CREATE FUNCTION billing.client_funds(team uuid,report jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=(report->>'asOf')::bigint;
BEGIN
 RETURN report||(SELECT jsonb_build_object(
   'limits',coalesce(jsonb_agg(line||jsonb_build_object('domain',domain)
     ORDER BY domain NULLS FIRST,period,unit,id) FILTER(WHERE client IS NULL),'[]'::jsonb),
   'customerLimits',coalesce(jsonb_agg(line||jsonb_build_object('customer',client,'name',name)
     ORDER BY name,client,period,unit,id) FILTER(WHERE client IS NOT NULL),'[]'::jsonb))
 FROM (
   SELECT b.id,b.period,b.unit,s.domain,c.id AS client,c.name,
     jsonb_build_object('unit',b.unit,'period',b.period,'maximum',b.maximum,
       'reserved',coalesce(r.reserved,0),'consumed',billing.used(b,at_ms)-coalesce(r.reserved,0)) AS line
   FROM app.identity() i JOIN app.membership m ON m.organization_id=team AND m.user_id=i.actor AND m.active
   JOIN billing.budget b ON b.maximum<2147483647
   LEFT JOIN app.sites(NULL) s ON b.kind='workspace' AND b.subject=s.site::text AND s.org=team
   LEFT JOIN app.customer c ON b.kind='customer' AND b.subject=c.id::text AND c.organization_id=team AND c.name IS NOT NULL
   LEFT JOIN billing.counter r ON r.budget=b.id AND r."window"=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END
   WHERE (b.kind='organization' AND b.subject=team::text) OR s.site IS NOT NULL
     OR (c.id IS NOT NULL AND billing.client_scope(m,c.id)
       AND NOT EXISTS(SELECT FROM app.closure x WHERE x.kind='customer' AND x.target=c.id::text))
 ) entries);
END $$;
REVOKE ALL ON FUNCTION billing.client_funds(uuid,jsonb) FROM PUBLIC,cf_app,cf_worker;
-- client_funds lists every limit itself, so the older list is no longer built.
CREATE OR REPLACE FUNCTION billing.funds(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE report jsonb:=billing.wallet_funds(team);
BEGIN
 report:=report||billing.supplier_spend(team,(report->>'asOf')::bigint);
 RETURN billing.client_funds(team,report);
END $$;

CREATE FUNCTION billing.spending_clients(team uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_object_agg(s.site,c.id),'{}'::jsonb)
 FROM billing.spending_caller(team) r CROSS JOIN app.sites(NULL) s
 JOIN app.customer c ON c.id=s.customer AND c.organization_id=s.org AND c.name IS NOT NULL
 WHERE s.org=team AND NOT EXISTS(SELECT FROM app.closure x WHERE x.kind='customer' AND x.target=c.id::text)
$$;
REVOKE ALL ON FUNCTION billing.spending_clients(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.spending_clients(uuid) TO cf_app;

-- Compare before redaction. No hidden amount travels in a second field.
CREATE FUNCTION billing.purchase_limits(w uuid,feature text,price integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH ctx AS MATERIALIZED (
   SELECT s.org,s.actor,s.customer,m AS member,
     (app.channel()='app' AND app.config('credential')::jsonb->>'kind'='session'
       AND EXISTS(SELECT FROM app.identity() i WHERE i.actor=s.actor AND i.granted_site IS NULL AND i.granted_org IS NULL)) AS person,
     floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at_ms,
     (m.billing OR m.role IN ('owner','admin')) AND (app.channel()='app' OR EXISTS(
       SELECT FROM app.grant_right r WHERE 'grant:'||r.grant_id=s.binding AND r.need='buy')) AS finance
   FROM app.sites(w) s JOIN app.membership m ON m.user_id=s.actor AND m.organization_id=s.org
   WHERE session_user='cf_app' AND m.active AND m.level<>'customer' AND s.site=w AND s.org=app.config('org')::uuid
     AND s.actor=app.config('actor') AND app.site_open(w,false)
     AND CASE WHEN feature='' THEN app.channel()='app' OR app.grant_opens(w,NULL) ELSE app.module_site(feature,false)=w END
 ), caps AS MATERIALIZED (
   SELECT b.id,b.kind,b.period,b.maximum,billing.used(b,x.at_ms) AS used,
     CASE b.kind WHEN 'customer' THEN x.customer WHEN 'workspace' THEN w WHEN 'organization' THEN x.org END AS target,
     (SELECT revision FROM app.organization WHERE id=x.org) AS revision,
     (SELECT ceiling_cents FROM billing.budget_ceiling WHERE organization_id=x.org AND kind=b.kind AND target::text=b.subject) AS ceiling,
     CASE WHEN b.kind='workspace' THEN (SELECT min(parent.maximum) FROM billing.budget parent
       WHERE (parent.kind,parent.subject) IN (('organization',x.org::text),('customer',x.customer::text))
         AND parent.period='monthly' AND parent.unit='cents') END AS parent_max,
     CASE b.kind WHEN 'organization' THEN x.finance
       WHEN 'customer' THEN (x.person AND billing.client_scope(x.member,x.customer))
         OR (NOT x.person AND x.finance AND billing.client_visible(x.org,x.customer))
       WHEN 'installation' THEN x.finance AND x.person
       ELSE true END AS visible,
     x.person AND CASE b.kind
       WHEN 'organization' THEN ((x.member).role='owner' AND b.period IN ('monthly','daily')) OR ((x.member).role='admin' AND b.period='monthly')
       WHEN 'customer' THEN b.period='monthly' AND billing.can_budget(x.member,b.kind,x.customer)
         AND NOT EXISTS(SELECT FROM billing.budget_ceiling WHERE organization_id=x.org AND kind=b.kind AND target=x.customer AND ceiling_cents<=b.maximum)
       WHEN 'workspace' THEN b.period='monthly' AND billing.can_budget(x.member,b.kind,w)
         AND NOT EXISTS(SELECT FROM billing.budget_ceiling WHERE organization_id=x.org AND kind=b.kind AND target=w AND ceiling_cents<=b.maximum)
         AND NOT EXISTS(SELECT FROM billing.budget parent WHERE (parent.kind,parent.subject) IN
           (('organization',x.org::text),('customer',x.customer::text)) AND parent.period='monthly'
           AND parent.unit='cents' AND parent.maximum<=b.maximum)
       ELSE false END AS may_raise,
     CASE b.period WHEN 'daily' THEN (x.at_ms/86400000+1)*86400000
       WHEN 'monthly' THEN billing.month_end(billing.month_start(x.at_ms,p.zone),p.zone) END AS resets
   FROM ctx x CROSS JOIN LATERAL billing.applies(w,x.org,x.customer,x.actor) b
   LEFT JOIN billing.period_state p ON p.budget=b.id
   WHERE b.unit='cents' AND b.period<>'parallel' AND b.maximum<2147483647
 ), tight AS (
   SELECT *,greatest(0,maximum-used) AS rest,used+price AS needed FROM caps
   ORDER BY greatest(0,maximum-used),visible NULLS FIRST,kind,period,id LIMIT 1
 )
 SELECT jsonb_build_object(
   'limits',coalesce((SELECT jsonb_agg(jsonb_build_object('scope',kind,'period',period,'maximumCents',maximum,
     'usedCents',least(used,2147483647),'canRaise',may_raise,'resetsAt',resets) ORDER BY id)
     FROM caps WHERE visible AND kind NOT IN ('grant','purchase')),'[]'::jsonb),
   'limit',(SELECT jsonb_build_object('scope',kind,'period',period,'remainingCents',CASE WHEN visible THEN rest END,
     'canRaise',may_raise,
     'raise',CASE WHEN may_raise AND visible AND price>rest AND needed<=least(2147483646,ceiling,parent_max)
       AND NOT EXISTS(SELECT FROM caps other WHERE other.id<>tight.id AND other.used+price>other.maximum)
       THEN jsonb_build_object('budgetKind',kind,'target',target,'revision',revision,
         'currentCents',maximum,'ceilingCents',ceiling,'neededCents',needed) END) FROM tight),
   'blocked',EXISTS(SELECT FROM tight WHERE price>rest))
 FROM ctx
$$;
CREATE FUNCTION billing.purchase_limits(w uuid,feature text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.purchase_limits(w,feature,0)
$$;
CREATE OR REPLACE FUNCTION data.discovery_limits(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(billing.purchase_limits(w,'keywords')->'limits','[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION billing.purchase_limits(uuid,text),billing.purchase_limits(uuid,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.purchase_limits(uuid,text),billing.purchase_limits(uuid,text,integer) TO cf_app;

-- Redact only display fields. The admission paths still compare the original amounts.
CREATE FUNCTION billing.series_coverage(c jobs.market_series,at_ms bigint) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN s.customer_id=c.customer_id AND room IS NOT NULL
     AND room#>'{limit,remainingCents}' IS DISTINCT FROM 'null'::jsonb THEN available
   WHEN available>=(c.plan->>'maximumCents')::bigint THEN (c.plan->>'maximumCents')::bigint ELSE 0 END
 FROM app.workspace s CROSS JOIN LATERAL (
   SELECT billing.purchase_limits(c.workspace_id,'') AS room,
     jobs.market_available(c.workspace_id,c.organization_id,c.customer_id,app.config('actor'),c.plan,at_ms) AS available
 ) coverage WHERE s.id=c.workspace_id AND s.organization_id=c.organization_id
$$;
REVOKE ALL ON FUNCTION billing.series_coverage(jobs.market_series,bigint) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE change record; source text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
   ('jobs.series_summary(jobs.market_series,text)',
     $a$jobs.market_available(c.workspace_id,c.organization_id,c.customer_id,app.config('actor'),c.plan,now_ms)$a$,
     $a$billing.series_coverage(c,now_ms)$a$),
   ('billing.visibility_wallet_info(uuid,text,bigint)',
     $a$'limitRemainingCents',(
     SELECT min(greatest(0,b.maximum::bigint-billing.used(b,at_ms)))::integer
     FROM billing.applies(w,a.organization_id,a.customer_id,subject_id) b
     WHERE b.unit='cents' AND b.maximum<2147483647
   )$a$,
     $a$'limitRemainingCents',billing.purchase_limits(w,'visibility')#>'{limit,remainingCents}'$a$),
   ('jobs.keyword_base_availability(uuid,uuid[])',
     $a$'availableCents',CASE WHEN disclose AND NOT t.remote THEN$a$,
     $a$'availableCents',CASE WHEN disclose AND NOT t.remote
       AND billing.purchase_limits(w,'keywords')#>'{limit,remainingCents}' IS DISTINCT FROM 'null'::jsonb THEN$a$)
 ) changes(fn,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(change.fn::regprocedure),E'\r\n',E'\n');
   change.marker:=replace(change.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,change.marker)) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Unexpected definition of %',change.fn; END IF;
   EXECUTE replace(source,change.marker,change.replacement);
 END LOOP;
END $$;
