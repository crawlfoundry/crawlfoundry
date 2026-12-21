-- Display commitments for the selected half-open calendar window, using the
-- original admission time. These totals never release a hold, change an
-- invoice or replace installation limits (which may carry older holds).
-- Keep all authorization and unrelated branches of the existing projection.
DO $change$
DECLARE
 definition text:=pg_get_functiondef('jobs.unified_schedules(uuid,bigint,bigint)'::regprocedure);
 edit record;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.unified_schedules(w uuid, month_start bigint, month_end bigint)',
    'jobs.unified_schedules(w uuid, month_start bigint, month_end bigint, operator_prices jsonb)'),

   -- The total area ceiling covers all approved slots, not a calendar month.
   -- Only a complete, validated redelivery can reduce the original commitment.
   ($old$'estimatedRunCents', coalesce(ar.quoted_per_run_cents, 0),
        'capPerMonthCents', ar.cap_total_cents,
        'monthSpentCents', 0,$old$,
    $new$'estimatedRunCents', coalesce(CASE WHEN ar.channel='selfhost' THEN
          ceil(ar.quoted_external_usd::numeric*(ar.approved_rates->>'eurPerUsd')::numeric*100) END,
          ar.quoted_per_run_cents,0),
        'capPerMonthCents', NULL,
        'monthSpentCents', coalesce((
          SELECT sum(coalesce(CASE WHEN r.approval_hash=ar.approval_hash
            AND EXISTS(SELECT FROM jobs.area_adjustment a WHERE a.run_id=r.id) THEN (
              SELECT ceil(i.total_usd*(ar.approved_rates->>'eurPerUsd')::numeric*100)
              FROM jobs.area_effective_invoice(r) i
              WHERE i.valid AND r.cost_cents=ceil(r.usd*(ar.approved_rates->>'eurPerUsd')::numeric*100)
            ) END,r.cost_cents,r.maximum_cents))
          FROM jobs.area_run r WHERE r.schedule_id=ar.id AND r.workspace_id=ar.workspace_id
            AND r.organization_id=ar.organization_id AND r.customer_id=ar.customer_id AND r.epoch=ar.epoch
            AND r.accepted_at>=month_start AND r.accepted_at<month_end
        ),0),$new$),
   ('WHERE ar.workspace_id = w AND ar.organization_id = team',
    'WHERE ar.workspace_id = w AND ar.organization_id = team AND ar.customer_id = aw.customer_id'),

   -- A series slot owns one order, even after loss of access to the result.
   ($old$'monthSpentCents', 0,
        'runCount', coalesce(array_length(ms.slots, 1), 0),$old$,
    $new$'monthSpentCents', coalesce((
          SELECT sum(CASE WHEN j.settled_at IS NULL THEN j.price ELSE billing.market_cost(j) END)
          FROM jobs.market_order j WHERE j.series_id=ms.id AND j.workspace_id=ms.workspace_id
            AND j.organization_id=ms.organization_id AND j.customer_id=ms.customer_id AND j.epoch=ms.epoch
            AND j.accepted_at>=month_start AND j.accepted_at<month_end
        ),0),
        'runCount', coalesce(array_length(ms.slots, 1), 0),$new$),
   ('WHERE ms.workspace_id = w AND ms.organization_id = team',
    'WHERE ms.workspace_id = w AND ms.organization_id = team AND ms.customer_id = aw.customer_id'),

   -- Profiles include provider, model, payer, binding, maximum and FX. Match
   -- the in-memory operator offer or a reservation for this exact consent.
   -- Older zero-wallet plans with neither source have no recoverable quote.
   ($old$md5(vp.workspace_id::text || ':' || vp.prompt::text)$old$,
    $new$md5(vp.workspace_id::text || ':' || vp.prompt::text || ':' || vp.provider)$new$),
   ($old$'estimatedRunCents', 0,
        'capPerMonthCents', NULL,
        'monthSpentCents', 0,
        'runCount', 0,$old$,
    $new$'estimatedRunCents', CASE WHEN vp.provider='local' OR vp.maximum_cents>0 THEN vp.maximum_cents
          ELSE coalesce(totals.quoted,(operator_prices->>vp.profile)::int,0) END,
        'capPerMonthCents', NULL,
        'monthSpentCents', coalesce(totals.spent,0),
        'runCount', totals.runs,$new$),
   ($old$WHERE vp.workspace_id = w AND aw.organization_id = team AND vp.remaining > 0$old$,
    $new$CROSS JOIN LATERAL (
        SELECT count(*) AS runs,max(u.maximum_cents) AS quoted,
          sum(CASE WHEN v.maximum_cents>0 THEN coalesce(v.charged_cents,v.maximum_cents)
            ELSE coalesce(u.cost_cents,u.maximum_cents) END)
            FILTER (WHERE v.started_at>=month_start AND v.started_at<month_end) AS spent
        FROM data.visibility_run v
        LEFT JOIN app.provider_usage u ON u.id=v.id AND v.maximum_cents=0 AND v.provider<>'local'
          AND u.kind=CASE WHEN billing.visibility_market(v.provider) THEN 'dataforseo' ELSE v.provider END
        WHERE v.workspace_id=vp.workspace_id AND v.prompt=vp.prompt AND v.provider=vp.provider
          AND v.plan=vp.version AND v.actor=vp.actor AND v.authority=vp.authority
          AND v.profile=vp.profile AND v.model=vp.model AND v.maximum_cents=vp.maximum_cents
      ) totals
      WHERE vp.workspace_id = w AND aw.organization_id = team AND vp.remaining > 0
        AND vp.authority=data.visibility_authority(w,vp.prompt,vp.actor)$new$)
 ) changes(prior,replacement) LOOP
   IF cardinality(string_to_array(definition,edit.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected unified schedule projection';
   END IF;
   definition:=replace(definition,edit.prior,edit.replacement);
 END LOOP;
 EXECUTE definition;
END $change$;

REVOKE ALL ON FUNCTION jobs.unified_schedules(uuid,bigint,bigint,jsonb) FROM PUBLIC,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.unified_schedules(uuid,bigint,bigint,jsonb) TO cf_app;

-- Existing callers still see the stored evidence, with no supplied offers.
CREATE OR REPLACE FUNCTION jobs.unified_schedules(w uuid, month_start bigint, month_end bigint)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.unified_schedules(w,month_start,month_end,'{}'::jsonb)
$$;
