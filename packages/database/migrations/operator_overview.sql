-- One preference for the installation. Keep the report separate from alerts.
CREATE FUNCTION app.daily_enabled() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT event='operator_daily_on' FROM app.system_event
   WHERE event IN ('operator_daily_on','operator_daily_off') ORDER BY at DESC LIMIT 1),
   app.service_mode() IN ('cloud','connect-cloud'))
 WHERE (session_user='cf_worker' AND app.ready() AND EXISTS(SELECT FROM app.installation WHERE operator_id IS NOT NULL))
    OR (app.mail_operator() IS NOT NULL AND app.config('credential')::jsonb->>'kind'='session')
$$;

CREATE FUNCTION app.operator_attention() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=billing.now_ms(); spent bigint; generation uuid; report jsonb; welcome jsonb;
BEGIN
 IF app.mail_operator() IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RETURN NULL; END IF;
 generation:=app.config('epoch')::uuid;
 spent:=billing.connect_supply_used(stamp);
 welcome:=billing.operator_welcome();
 report:=billing.operator_payments();
 RETURN jsonb_build_object(
   'refunds',jsonb_array_length(report->'refunds'),
   'paymentReviews',(SELECT count(*) FROM billing.checkout_event e WHERE e.provider<>'sample'
      AND (e.status='quarantined' OR e.conflict_hash IS NOT NULL)),
   'signups',(SELECT count(*) FROM app.signup_request r WHERE r.step='approval' AND r.epoch=generation AND r.expires_at>stamp),
   'giftReviews',(SELECT count(*) FROM billing.welcome_review v JOIN auth."user" u ON u.id=v.beneficiary WHERE v.decision='review'),
   'welcome',welcome-'reviews',
   'dailyMail',app.daily_enabled(),
   'dailyTo',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id),
   'sales',(SELECT coalesce(jsonb_agg(jsonb_build_object('channel',c.channel,'supplier',c.supplier,'open',c.open)
       ORDER BY c.channel,c.supplier),'[]'::jsonb) FROM billing.purchase_channel c WHERE c.epoch=generation
       AND c.channel IN ('cloud','connect')),
   'openRouterRefused',EXISTS(SELECT FROM app.system_event e WHERE e.event='openrouter_limit'
     AND e.at>=app.month_start(stamp)),
   'connectUsedCents',spent,'connectMissing',billing.connect_supply_missing(),
   'connectLimitCents',(SELECT cents FROM billing.connect_supply_limit WHERE epoch=generation),
   'connectRefused',EXISTS(SELECT FROM billing.connect_supply_limit WHERE epoch=generation
     AND refused_at>=greatest(changed_at,billing.month_start(stamp))),
   'queues',jobs.operator_queue(),
   'runs',(SELECT jsonb_build_object('unresolved',count(*) FILTER(WHERE state='unresolved'),
     'failedDay',count(*) FILTER(WHERE state='failed' AND started>=stamp-86400000),
     'stalled',count(*) FILTER(WHERE state IN ('queued','running') AND started<=stamp-3600000))
     FROM jobs.operator_entries(stamp-86400000,true)));
END $$;

CREATE FUNCTION app.operator_organization(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=billing.now_ms(); month bigint:=billing.month_start(stamp);
BEGIN
 IF app.mail_operator() IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RETURN NULL; END IF;
 RETURN (SELECT jsonb_build_object('id',o.id,'name',o.name,
   'createdAt',(SELECT min(e.at) FROM app.organization_event e WHERE e.organization_id=o.id AND e.action='created'),
   'ownerEmail',(SELECT u.email FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
      WHERE m.organization_id=o.id AND m.active AND m.role='owner' ORDER BY u.id LIMIT 1),
   'credit',billing.book_open(o.id),'balanceCents',w.balance,'reservedCents',w.reserved,
   'availableCents',coalesce(k.usable,greatest(0,w.balance-w.reserved)),'origins',k.origins,
   'monthCents',(SELECT coalesce(max(billing.used(b,stamp)),0) FROM billing.budget b
      WHERE b.kind='organization' AND b.subject=o.id::text AND b.unit='cents' AND b.period='monthly'),
   'limits',(SELECT coalesce(jsonb_agg(jsonb_build_object('unit',b.unit,'period',b.period,
      'maximum',b.maximum,'used',billing.used(b,stamp)) ORDER BY b.unit,b.period),'[]'::jsonb)
      FROM billing.budget b WHERE b.kind='organization' AND b.subject=o.id::text),
   'members',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.name,'role',m.role)
      ORDER BY u.name,u.id),'[]'::jsonb) FROM app.membership m JOIN auth."user" u ON u.id=m.user_id
      WHERE m.organization_id=o.id AND m.active),
   'websites',(SELECT coalesce(jsonb_agg(s.id ORDER BY s.id),'[]'::jsonb) FROM app.workspace s WHERE s.organization_id=o.id),
   'payments',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'at',p.at,'cents',p.cents)
      ORDER BY p.at DESC,p.id),'[]'::jsonb) FROM (SELECT e.id,e.at,e.cents FROM billing.ledger_event e
      WHERE e.organization_id=o.id AND e.kind='paid' ORDER BY e.at DESC,e.id LIMIT 50) p),
   'runs',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'state',r.state,'startedAt',r.started,
      'maximumCents',r.maximum) ORDER BY r.started DESC,r.id),'[]'::jsonb)
      FROM jobs.operator_entries(NULL,true,o.id) r WHERE r.team=o.id AND r.state<>'failed'),
   'links',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'since',g.redeemed_at,
      'name',g.label,'host',regexp_replace(g.origin,'^https?://',''),'seenAt',g.seen_at,
      -- The same purchases the limit counts, with the maximum while one is open.
      'monthCents',CASE g.side WHEN 'local'
        THEN (SELECT coalesce(sum(coalesce(b.charged,b.maximum)),0) FROM billing.connect_order b
          WHERE b.organization_id=o.id AND b.accepted_at>=month)
        ELSE (SELECT coalesce(sum(coalesce(s.charged,s.maximum)),0) FROM billing.connect_sale s
          WHERE s.grant_id=g.id AND s.sent_at>=month) END,
      'monthlyCents',coalesce(a.monthly_limit,g.monthly_limit),'dailyCents',g.daily_limit,
      'paused',g.held IS NOT NULL) ORDER BY g.id),'[]'::jsonb)
      FROM billing.connect_grant g LEFT JOIN billing.connect_share a ON a.grant_id=g.id AND a.organization_id=o.id
      WHERE (g.organization_id=o.id OR (g.side='local' AND a.organization_id=o.id)) AND g.epoch=app.config('epoch')::uuid
       AND g.revoked_at IS NULL AND g.redeemed_at IS NOT NULL AND (g.term=2 OR g.expires_at>stamp)))
  FROM app.organization o JOIN billing.wallet w ON w.organization_id=o.id
  -- Where the balance comes from. NULL while the book and the wallet disagree.
  LEFT JOIN LATERAL (SELECT sum(x.usable) AS usable,
     jsonb_object_agg(x.origin,jsonb_build_object('leftCents',x.rest,'usableCents',x.usable)) AS origins
   FROM (SELECT v.origin,coalesce(sum(f.available+f.reserved+f.blocked),0) AS rest,
       coalesce(sum(f.available) FILTER(WHERE f.eligible AND (f.kind='opening' OR f.granted_at<=stamp)
         AND coalesce(f.expires_at>stamp,true)),0) AS usable
     FROM (VALUES('paid'),('start'),('goodwill')) v(origin) LEFT JOIN (billing.funding(o.id) f
       LEFT JOIN billing.welcome_claim c ON c.organization_id=o.id AND c.beneficiary=f.beneficiary)
       ON v.origin=CASE WHEN f.kind<>'gift' THEN 'paid'
         WHEN f.grant_id IN (c.first_grant,c.second_grant) THEN 'start' ELSE 'goodwill' END
     GROUP BY v.origin) x) k ON (billing.reconciliation(o.id,stamp)->>'matched')::boolean
  WHERE o.id=$1);
END $$;

-- Only the worker gets the fixed recipient and the previous complete UTC day.
CREATE FUNCTION app.operator_report() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stop_ms bigint:=billing.now_ms()/86400000*86400000; start_ms bigint:=stop_ms-86400000;
 amounts jsonb; recipient text; idem text:='operator:daily:'||start_ms;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF app.daily_enabled() IS NOT TRUE OR NOT EXISTS(SELECT FROM app.mail_setting)
   OR EXISTS(SELECT FROM app.mail_outbox WHERE idempotency=idem) THEN RETURN NULL; END IF;
 SELECT u.email INTO recipient FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id
 WHERE i.epoch=app.config('epoch')::uuid AND i.enabled AND NOT i.paused
   AND app.account_open(u.id) AND NOT app.factor_due(u.id);
 IF recipient IS NULL THEN RETURN NULL; END IF;
 amounts:=billing.operator_totals(start_ms,stop_ms)->'total';
 RETURN jsonb_build_object('key',idem,'to',recipient,'day',start_ms,
   'figures',amounts,
   'deposits',(SELECT coalesce(sum(cents),0) FROM billing.ledger_event WHERE kind='paid' AND at>=start_ms AND at<stop_ms)
     -(amounts->>'refundCents')::bigint-(amounts->>'chargebackCents')::bigint+(amounts->>'restoredCents')::bigint,
   'credits',(SELECT coalesce(sum(cents),0) FROM app.operator_event WHERE action='credit' AND at>=start_ms AND at<stop_ms),
   'failed',(SELECT count(*) FROM jobs.operator_entries(start_ms) WHERE state='failed' AND started<stop_ms),
   'accounts',(SELECT count(*) FROM auth."user" WHERE "createdAt">=to_timestamp(start_ms/1000) AND "createdAt"<to_timestamp(stop_ms/1000)));
END $$;
REVOKE ALL ON FUNCTION app.daily_enabled(),app.operator_attention(),app.operator_organization(uuid),app.operator_report()
 FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION app.operator_attention(),app.operator_organization(uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION app.operator_report() TO cf_worker;
