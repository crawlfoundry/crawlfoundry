-- How a purchase ends. An order that was settled without an answer holds no money, so the same can be
-- bought again with a new preview. Its receipt is still looked for and never charged a second time.
-- While an answer may still arrive (queued, checking) the order blocks as before. A preview from before
-- the settlement stays refused (settled_at>=created_at). Schedules, campaigns and second measurements
-- of rankings have no new preview, so for them an unresolved order still blocks.
CREATE OR REPLACE FUNCTION jobs.market_blocks(o jobs.market_order,at_ms bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT o.state IN ('queued','checking') $$;
DROP INDEX jobs.market_active;
CREATE UNIQUE INDEX market_active ON jobs.market_order(workspace_id,customer_id,purchase_key) WHERE state IN ('queued','checking');

-- Why a run of a schedule was refused, for the one who has to act. paid: what the balance pays.
CREATE FUNCTION jobs.denied_reason(s jobs.automation_schedule,needed bigint,paid bigint,at_ms bigint) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
  WHEN EXISTS(SELECT FROM billing.applies(s.workspace_id,s.organization_id,s.customer_id,s.created_by) b
    WHERE b.unit='cents' AND b.kind IN ('purchase','grant') AND billing.used(b,at_ms)+needed>b.maximum) THEN 'agent_budget'
  WHEN paid>0 AND paid>(billing.reconciliation(s.organization_id,at_ms)->>'availableCents')::bigint THEN 'insufficient_balance'
  ELSE 'denied' END $$;
REVOKE ALL ON FUNCTION jobs.denied_reason(jobs.automation_schedule,bigint,bigint,bigint) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('jobs.keyword_pending(uuid,text,boolean,text[])','(j.settled_at IS NULL OR j.state=''unresolved'')','j.settled_at IS NULL'),
  ('jobs.reserve_keyword_wallet(jobs.keyword_order,uuid,boolean,bigint)','other.settled_at IS NULL OR other.state=''unresolved'' OR',
   'other.settled_at IS NULL OR (other.state=''unresolved'' AND (j.automation_schedule_id IS NOT NULL OR j.campaign_id IS NOT NULL OR j.verifies IS NOT NULL)) OR'),
  ('jobs.reserve_keyword_wallet(jobs.keyword_order,uuid,boolean,bigint)','An in-flight or unresolved effect cannot be purchased under another key.',
   'An effect in flight cannot be purchased under another key. What repeats by itself also waits for the unresolved ones.'),
  ('jobs.keyword_base_availability(uuid,uuid[])','o.settled_at IS NULL OR o.state=''unresolved'' OR','o.settled_at IS NULL OR'),
  ('jobs.keyword_base_availability(uuid,uuid[])','including unsettled and unresolved work','including unsettled work'),
  -- The price of a crawl is the one of its computing.
  ('jobs.run_entries(uuid)','''maximumCents'',CASE WHEN t.costs THEN j.price END','''maximumCents'',CASE WHEN t.costs THEN j.price+coalesce(j.compute_maximum,0) END'),
  ('jobs.admit_automation_tracking(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)','ELSE ''failed'' END,k_decision)',
   'ELSE ''failed'' END,
     CASE WHEN k_decision=''denied'' THEN jobs.denied_reason(s,eff_cents,(SELECT sum((p.v#>>''{quote,maximumCents}'')::integer)::bigint
       FROM jsonb_array_elements(tracking_plans) p(v)),at_ms) ELSE k_decision END)'),
  ('jobs.admit_automation_links(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb)','''blocked_budget'',''denied'')',
   '''blocked_budget'',jobs.denied_reason(s,cents,CASE WHEN terms ? ''pricing'' THEN 0 ELSE cents END,at_ms))'),
  ('jobs.admit_automation_visibility(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint)','''blocked_budget'',''denied'')',
   '''blocked_budget'',jobs.denied_reason(s,maximum,CASE WHEN agreed->>''payer''=''wallet'' THEN maximum ELSE 0 END,at_ms))'),
  -- The balance pays for answers that were delivered. An own key keeps what its supplier charged.
  ('jobs.record_visibility_answer()','WHEN NOT billed OR NEW.provider=''local'' THEN 0','WHEN NOT billed OR NEW.provider=''local'' OR (NEW.failure IS NOT NULL AND b.payer=''wallet'') THEN 0')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;
