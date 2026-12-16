-- Preview one offer or the next check of each visible schedule without locks,
-- holds or counter creation. Admission still checks the live amounts under lock.
CREATE FUNCTION jobs.keyword_availability(w uuid,selected uuid[])
RETURNS TABLE(offer_id uuid,availability jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=app.config('org')::uuid; who text:=app.config('actor'); customer uuid;
 at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
 profile text:=app.config('keyword_scope'); channel text:=app.config('keyword_channel');
 wallet bigint; liquid bigint; spending bigint; daily bigint; slots bigint; exposure bigint;
 disclose boolean;
BEGIN
 IF w IS NULL OR w IS DISTINCT FROM app.module_site('keywords',false)
    OR app.preferences(w)->>'canManage' IS DISTINCT FROM 'true'
    OR cardinality(selected) NOT BETWEEN 1 AND 30 THEN RAISE insufficient_privilege; END IF;
 SELECT customer_id INTO STRICT customer FROM app.workspace WHERE id=w AND organization_id=team;
 -- Billing access is separate from permission to manage keywords. Never expose
 -- shared supplier capacity or the balances of a different payer.
 disclose:=billing.available(team) IS NOT NULL;
 IF channel<>'selfhost' THEN
   wallet:=coalesce((billing.reconciliation(team,at_ms)->>'availableCents')::bigint,0);
   IF disclose AND wallet>0 THEN
     SELECT coalesce(sum(f.available),0) INTO liquid FROM billing.funding(team) f
       WHERE f.kind<>'gift' AND f.eligible AND (f.kind='opening' OR f.granted_at<=at_ms);
   END IF;
 END IF;
 SELECT min(leftover) FILTER (WHERE unit='jobs'),min(leftover) FILTER (WHERE unit='cents'),
        min(leftover) FILTER (WHERE unit='cents' AND kind='organization' AND period='daily')
 INTO slots,spending,daily
 FROM (
   SELECT b.kind,b.period,b.unit,b.maximum::bigint-coalesce(c.reserved,0)-coalesce(c.consumed,0) AS leftover
   FROM billing.applies(w,team,customer,who) b LEFT JOIN billing.counter c ON c.budget=b.id
    AND c."window"=CASE b.period WHEN 'daily' THEN (at_ms/86400000)::text ELSE b.period END
   WHERE b.unit<>'pages'
 ) limits;
 -- Match jobs.reserve_keyword_wallet, including unsettled and unresolved work.
 SELECT coalesce(sum(greatest(o.exposure,(o.receipt->>'costCents')::bigint)),0) INTO exposure
 FROM jobs.keyword_order o WHERE o.scope_key=profile AND o.accepted_at IS NOT NULL
   AND (o.settled_at IS NULL OR o.state='unresolved' OR o.sent_at>=at_ms-86400000);
 RETURN QUERY
 WITH targets AS (
   SELECT j.id,j.plan,j.price,j.exposure AS needed,j.created_at
   FROM jobs.keyword_order j WHERE j.workspace_id=w AND j.organization_id=team AND j.customer_id=customer
     AND j.id=ANY(selected) AND j.actor=who AND j.session_hash=app.session_digest()
     AND j.state='quoted' AND j.epoch=app.config('epoch')::uuid AND j.scope_key=profile
     AND j.plan#>>'{quote,channel}'=channel AND j.access_stamp=app.config('stamp')
     AND j.modules_stamp=app.module_stamp(team) AND w=app.module_site('keywords',true)
   UNION ALL
   SELECT r.id,r.plan,(r.plan#>>'{quote,maximumCents}')::integer,(r.plan->>'exposureCents')::integer,at_ms
   FROM jobs.visible_campaigns(w) r WHERE r.id=ANY(selected) AND r.actor=who
     AND r.state IN ('active','paused','blocked') AND r.plan->>'scope'=profile
     AND r.plan#>>'{quote,channel}'=channel AND jobs.campaign_valid(r)
 ), costs AS (
   SELECT t.*,coalesce(t.plan#>>'{rates,connectTest}'='true',false) AS remote,
     CASE WHEN channel='selfhost' AND t.plan#>'{rates,direct}' IS NOT NULL
       THEN billing.direct_remaining(w,team,customer,(t.plan#>>'{rates,riskLimitCents}')::bigint,at_ms)
     END AS shared_remaining
   FROM targets t WHERE jobs.keyword_direct_allowed(w,team,customer,t.plan)
 )
 SELECT t.id,jsonb_build_object('checkedAt',at_ms,
   'availableCents',CASE WHEN disclose AND NOT t.remote THEN
     CASE WHEN channel='selfhost' THEN CASE WHEN least(daily,t.shared_remaining) IS NOT NULL
          THEN greatest(0,least(daily,t.shared_remaining)) END
          ELSE greatest(0,least(wallet,spending)) END END,
   'giftCents',CASE WHEN disclose AND NOT t.remote AND liquid IS NOT NULL
     THEN least(t.price,greatest(0,wallet-liquid)) END,
   'reason',CASE
     WHEN EXISTS(SELECT FROM jobs.keyword_order o
       WHERE o.workspace_id=w AND o.customer_id=customer AND o.scope_key=profile AND o.id<>t.id
        AND (o.plan#>>'{quote,kind}'='metrics')=(t.plan#>>'{quote,kind}'='metrics')
        AND o.accepted_at IS NOT NULL AND (o.settled_at IS NULL OR o.state='unresolved' OR o.settled_at>=t.created_at)
        AND EXISTS(SELECT FROM jsonb_array_elements_text(t.plan->'purchases') p WHERE jobs.keyword_blocks(o,p.value)))
       THEN 'overlap'
     WHEN slots<1 OR spending<t.price OR (channel='selfhost' AND least(daily,t.shared_remaining)<t.needed) THEN 'limit'
     WHEN NOT t.remote AND wallet<t.price THEN 'balance'
     WHEN exposure+t.needed>(t.plan#>>'{rates,riskLimitCents}')::bigint THEN 'capacity'
   END)
   || CASE WHEN t.shared_remaining IS NOT NULL THEN jsonb_build_object('budget',
       jsonb_build_object('maximumCents',t.needed,'eurPerUsd',t.plan#>>'{rates,eurPerUsd}'))
      ELSE '{}'::jsonb END
 FROM costs t;
END $$;
REVOKE ALL ON FUNCTION jobs.keyword_availability(uuid,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.keyword_availability(uuid,uuid[]) TO cf_app;
