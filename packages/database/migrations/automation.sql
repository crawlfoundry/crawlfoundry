-- Unified schedules, runs, notification rules, and in-app/email delivery for tools.
-- Conventions: UTC Unix milliseconds (bigint), EUR cents (integer), strict RLS & SECURITY DEFINER.

CREATE FUNCTION jobs.valid_automation_scope(kind text, scope jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_typeof(scope) = 'object'
    AND octet_length(scope::text) <= 32768
    AND scope->>'kind' = kind
    AND CASE kind
      WHEN 'audit' THEN
        (scope->>'mode') IN ('standard','render','sitemap','list','sample')
        AND ((scope->>'maxPages') ~ '^[0-9]+$' AND (scope->>'maxPages')::integer BETWEEN 1 AND 5000)
      WHEN 'tracking' THEN
        ((scope->>'depth') ~ '^(10|100)$')
        AND (scope->>'filter') IN ('all','starred','tag','selected')
      ELSE true
    END
$$;

CREATE FUNCTION jobs.valid_automation_rhythm(rhythm jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_typeof(rhythm) = 'object'
    AND octet_length(rhythm::text) <= 4096
    AND (rhythm->>'frequency') IN ('once','daily','weekly','monthly')
    AND (rhythm->>'timeOfDay') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND length(coalesce(rhythm->>'timezone','')) BETWEEN 1 AND 64
    AND (rhythm->>'startDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND (NOT (rhythm ? 'endDate') OR rhythm->'endDate' = 'null'::jsonb OR (rhythm->>'endDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    AND (NOT (rhythm ? 'monthDay') OR rhythm->'monthDay' = 'null'::jsonb OR ((rhythm->>'monthDay') ~ '^[0-9]+$' AND (rhythm->>'monthDay')::integer BETWEEN 1 AND 31))
$$;

CREATE TABLE jobs.automation_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  epoch uuid NOT NULL,
  created_by text NOT NULL,
  access_stamp text NOT NULL,
  modules_stamp text NOT NULL,
  tool_kind text NOT NULL CHECK (tool_kind IN ('audit','tracking','visibility','market','links','competitors','reports')),
  name text NOT NULL CHECK (name = btrim(name) AND name !~ '[[:cntrl:]]' AND length(name) BETWEEN 1 AND 120),
  scope jsonb NOT NULL,
  rhythm jsonb NOT NULL,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused')),
  consent bigint NOT NULL DEFAULT 1,
  next_run_at bigint,
  last_run_at bigint,
  last_result jsonb,
  cap_per_run_cents integer CHECK (cap_per_run_cents IS NULL OR cap_per_run_cents >= 0),
  cap_per_month_cents integer CHECK (cap_per_month_cents IS NULL OR cap_per_month_cents >= 0),
  quota_ref jsonb,
  estimated_run_cents integer NOT NULL DEFAULT 0 CHECK (estimated_run_cents >= 0),
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  CONSTRAINT automation_schedule_caps CHECK (
    cap_per_run_cents IS NULL OR cap_per_month_cents IS NULL OR cap_per_month_cents >= cap_per_run_cents
  ),
  CONSTRAINT automation_schedule_scope CHECK (jobs.valid_automation_scope(tool_kind, scope)),
  CONSTRAINT automation_schedule_rhythm CHECK (jobs.valid_automation_rhythm(rhythm))
);
ALTER TABLE jobs.automation_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.automation_schedule FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.automation_schedule TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE jobs.automation_schedule FROM PUBLIC, cf_app, cf_worker;
CREATE INDEX automation_schedule_workspace ON jobs.automation_schedule(workspace_id, created_at DESC, id);
CREATE INDEX automation_schedule_due ON jobs.automation_schedule(next_run_at, id)
  WHERE state = 'active' AND next_run_at IS NOT NULL;

CREATE TABLE jobs.automation_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES jobs.automation_schedule(id) ON DELETE CASCADE,
  slot_at bigint NOT NULL,
  workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('claimed','started','completed','failed','blocked_quota','blocked_budget','skipped')),
  operation_id uuid REFERENCES jobs.operation(id) ON DELETE SET NULL,
  keyword_order_id uuid REFERENCES jobs.keyword_order(id) ON DELETE SET NULL,
  cost_cents integer CHECK (cost_cents IS NULL OR cost_cents >= 0),
  reason text,
  summary jsonb,
  created_at bigint NOT NULL,
  finished_at bigint,
  CONSTRAINT automation_run_slot UNIQUE (schedule_id, slot_at)
);
ALTER TABLE jobs.automation_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.automation_run FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.automation_run TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE jobs.automation_run FROM PUBLIC, cf_app, cf_worker;
CREATE INDEX automation_run_workspace ON jobs.automation_run(workspace_id, slot_at DESC);
CREATE INDEX automation_run_schedule ON jobs.automation_run(schedule_id, slot_at DESC);
CREATE INDEX automation_run_started ON jobs.automation_run(id) WHERE status = 'started';

CREATE TABLE app.automation_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES jobs.automation_schedule(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
  event text NOT NULL CHECK (event IN ('finished','failed','threshold_reached','budget_low')),
  enabled boolean NOT NULL DEFAULT true,
  threshold jsonb,
  channels text[] NOT NULL CHECK (channels <@ ARRAY['in_app','email']::text[]),
  recipients text[] NOT NULL DEFAULT ARRAY[]::text[],
  bundling text NOT NULL DEFAULT 'immediate' CHECK (bundling IN ('immediate','daily_08','weekly')),
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
ALTER TABLE app.automation_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.automation_rule FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.automation_rule TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE app.automation_rule FROM PUBLIC, cf_app, cf_worker;
CREATE INDEX automation_rule_schedule ON app.automation_rule(schedule_id, event);

CREATE TABLE app.automation_notification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
  schedule_id uuid NOT NULL REFERENCES jobs.automation_schedule(id) ON DELETE CASCADE,
  rule_id uuid REFERENCES app.automation_rule(id) ON DELETE SET NULL,
  recipient_user_id text NOT NULL,
  event text NOT NULL CHECK (event IN ('finished','failed','threshold_reached','budget_low')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  detail jsonb,
  delivered_in_app boolean NOT NULL DEFAULT true,
  delivered_email boolean NOT NULL DEFAULT false,
  email_digest_status text CHECK (email_digest_status IS NULL OR email_digest_status IN ('pending','sent')),
  email_digest_due_at bigint,
  read_at bigint,
  created_at bigint NOT NULL
);
ALTER TABLE app.automation_notification ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.automation_notification FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.automation_notification TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE app.automation_notification FROM PUBLIC, cf_app, cf_worker;
CREATE INDEX automation_notification_ws ON app.automation_notification(workspace_id, created_at DESC, id);
CREATE INDEX automation_notification_digest ON app.automation_notification(email_digest_due_at, id)
  WHERE email_digest_status = 'pending';

-- Additive, nullable link from jobs to the schedule that started them.
ALTER TABLE jobs.operation
  ADD COLUMN automation_schedule_id uuid REFERENCES jobs.automation_schedule(id) ON DELETE SET NULL,
  ADD COLUMN scheduled_at bigint;
CREATE INDEX operation_automation_schedule
  ON jobs.operation(automation_schedule_id, scheduled_at)
  WHERE automation_schedule_id IS NOT NULL;

ALTER TABLE jobs.keyword_order
  ADD COLUMN automation_schedule_id uuid REFERENCES jobs.automation_schedule(id) ON DELETE SET NULL;
ALTER TABLE jobs.keyword_order DROP CONSTRAINT keyword_consent;
ALTER TABLE jobs.keyword_order ADD CONSTRAINT keyword_consent CHECK (
  ((session_hash IS NULL) = (campaign_id IS NOT NULL OR automation_schedule_id IS NOT NULL))
  AND ((campaign_id IS NULL) = (campaign_consent IS NULL))
  AND (((campaign_id IS NULL) AND (automation_schedule_id IS NULL)) = (scheduled_at IS NULL))
  AND NOT (campaign_id IS NOT NULL AND automation_schedule_id IS NOT NULL)
);
CREATE INDEX keyword_order_automation_schedule
  ON jobs.keyword_order(automation_schedule_id, scheduled_at)
  WHERE automation_schedule_id IS NOT NULL;

-- Pause active automation schedules cleanly if a workspace transfers customer or organization.
CREATE FUNCTION jobs.pause_transferred_automation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE at_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
BEGIN
  UPDATE jobs.automation_schedule
  SET state = 'paused', updated_at = at_ms
  WHERE workspace_id = NEW.id AND state = 'active'
    AND (customer_id IS DISTINCT FROM NEW.customer_id OR organization_id IS DISTINCT FROM NEW.organization_id);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION jobs.pause_transferred_automation() FROM PUBLIC, cf_app, cf_worker;
CREATE TRIGGER workspace_transfer_pauses_automation
  AFTER UPDATE OF customer_id, organization_id ON app.workspace
  FOR EACH ROW EXECUTE FUNCTION jobs.pause_transferred_automation();

-- Extend existing mail_outbox CHECK constraint with purpose='automation' and add SECURITY DEFINER helper.
ALTER TABLE app.mail_outbox DROP CONSTRAINT mail_outbox_bound;
ALTER TABLE app.mail_outbox ADD CONSTRAINT mail_outbox_bound CHECK (
  state IN ('pending','sent','failed')
  AND purpose IN ('test','message','automation')
  AND (state = 'pending') = (finished_at IS NULL)
  AND (state <> 'failed' OR failure IS NOT NULL)
  AND attempts BETWEEN 0 AND 5
  AND failure IN ('connection','timeout','tls','auth','rejected','unavailable','setup')
  AND length(recipient) BETWEEN 3 AND 254 AND recipient !~ '[[:cntrl:]<>"]'
  AND length(subject) BETWEEN 1 AND 200 AND subject !~ '[[:cntrl:]]'
  AND length(idempotency) BETWEEN 1 AND 200 AND length(text_body) <= 100000 AND length(html_body) <= 200000
);

CREATE FUNCTION app.enqueue_automation_mail(idem text, address text, subject_line text, body text, html text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user NOT IN ('cf_app','cf_worker') OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  RETURN app.put_mail('automation', idem, address, subject_line, body, html);
END $$;
REVOKE ALL ON FUNCTION app.enqueue_automation_mail(text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_automation_mail(text,text,text,text,text) TO cf_app, cf_worker;

-- Update jobs.keyword_allowed so automation_schedule keyword orders execute cleanly under cf_worker.
CREATE OR REPLACE FUNCTION jobs.keyword_allowed(j jobs.keyword_order) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE c jobs.rank_campaign; a jobs.automation_schedule;
BEGIN
  IF session_user <> 'cf_worker' OR j.id IS NULL OR j.epoch IS DISTINCT FROM app.config('epoch')::uuid THEN
    RETURN false;
  END IF;
  IF j.campaign_id IS NOT NULL THEN
    SELECT * INTO c FROM jobs.rank_campaign WHERE id = j.campaign_id
      AND ((consent = j.campaign_consent AND state IN ('active','complete'))
        OR (j.sent_at IS NOT NULL AND reason IS DISTINCT FROM 'selection'))
      AND workspace_id = j.workspace_id AND actor = j.actor
      AND organization_id = j.organization_id AND customer_id = j.customer_id AND epoch = j.epoch
      AND access_stamp = j.access_stamp AND modules_stamp = j.modules_stamp
      AND plan->'rates' = j.plan->'rates' AND plan->>'scope' = j.scope_key AND plan->'purchases' = j.plan->'purchases'
      FOR SHARE;
    RETURN FOUND AND jobs.campaign_valid(c) AND jobs.trackable(c.workspace_id, c.plan)
      AND jobs.keyword_selection_valid(j);
  END IF;
  IF j.automation_schedule_id IS NOT NULL THEN
    SELECT * INTO a FROM jobs.automation_schedule WHERE id = j.automation_schedule_id
      AND workspace_id = j.workspace_id AND organization_id = j.organization_id
      AND customer_id = j.customer_id AND epoch = j.epoch
      AND access_stamp = j.access_stamp AND modules_stamp = j.modules_stamp
      AND (state = 'active' OR j.sent_at IS NOT NULL OR j.accepted_at IS NOT NULL)
      FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
    RETURN EXISTS(
      SELECT FROM app.authority(j.actor, j.workspace_id) p
      JOIN app.organization o ON o.id = p.org
      CROSS JOIN app.installation i
      WHERE p.site = j.workspace_id AND p.org = j.organization_id
        AND p.customer = j.customer_id AND p.writable AND p.stamp = j.access_stamp
        AND i.enabled AND j.modules_stamp = app.module_stamp(p.org)
        AND NOT 'keywords' = ANY(i.disabled_modules || o.disabled_modules)
    ) AND jobs.keyword_selection_valid(j);
  END IF;
  PERFORM FROM auth.session s JOIN app.membership m ON m.user_id = s."userId" AND m.organization_id = j.organization_id
    WHERE s."userId" = j.actor AND encode(sha256(convert_to(s.id, 'UTF8')), 'hex') = j.session_hash
      AND s."expiresAt" > clock_timestamp() AND m.active AND (m.role IN ('owner','admin') OR m.level = 'manage')
    FOR SHARE OF s, m;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN EXISTS(
    SELECT FROM app.authority(j.actor, j.workspace_id) p
    JOIN app.organization o ON o.id = p.org
    CROSS JOIN app.installation i
    WHERE p.site = j.workspace_id AND p.org = j.organization_id
      AND p.customer = j.customer_id AND p.writable AND p.stamp = j.access_stamp
      AND i.enabled AND j.modules_stamp = app.module_stamp(p.org)
      AND NOT 'keywords' = ANY(i.disabled_modules || o.disabled_modules)
  ) AND jobs.keyword_selection_valid(j);
END $$;
REVOKE ALL ON FUNCTION jobs.keyword_allowed(jobs.keyword_order) FROM PUBLIC;

-- Project origin='schedule' cleanly in existing jobs listings when started via automation_schedule.
CREATE OR REPLACE FUNCTION jobs.run_entries(w uuid)
RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,origin text,terms text,detail jsonb,grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 WITH target AS MATERIALIZED (
   SELECT a.organization_id AS team,a.customer_id AS customer,app.config('actor') AS subject,
     app.admin_session() AS admin,billing.wallet_summary(a.organization_id) IS NOT NULL AS costs,
     app.module_site('visibility',false)=w AS visibility
   FROM app.workspace a
   WHERE a.id=w AND a.organization_id=app.config('org')::uuid AND session_user='cf_app'
     AND app.config('credential')::jsonb->>'kind'='session'
     AND app.config('action')='read' AND app.permits(w,false)
 )
 SELECT j.id,'audit',j.status,j.created_at,j.actor=t.subject,
   CASE WHEN s.operation_id IS NULL AND j.automation_schedule_id IS NULL THEN 'manual' ELSE 'schedule' END,
   concat_ws(' ','Site Audit Website-Prüfung Website audit',j.grant_client),
   jsonb_build_object('channel','audit','auditId',CASE WHEN j.status='completed' THEN j.result_id END,
     'packageId',j.input->>'packageId','reason',j.reason,'cancelRequested',j.cancel_requested_at IS NOT NULL,
     'startedAt',j.started_at,'finishedAt',coalesce(c.created_at,l.created_at),
     'priceVersion',CASE WHEN t.costs THEN j.price_version END,
     'maximumCents',CASE WHEN t.costs THEN j.price END,
     'chargedCents',CASE WHEN t.costs THEN coalesce(c.amount,CASE WHEN l.amount IS NOT NULL THEN 0 END) END,
     'releasedCents',CASE WHEN t.costs THEN coalesce(l.amount,CASE WHEN c.amount IS NOT NULL THEN 0 END) END),
   j.grant_id,j.grant_client,j.grant_kind
 FROM target t JOIN jobs.operation j ON j.workspace_id=w AND j.organization_id=t.team
   AND (t.admin OR j.customer_id=t.customer)
 LEFT JOIN jobs.public_https_slot s ON s.operation_id=j.id AND s.approval_id=j.public_https_approval_id
 LEFT JOIN billing.journal c ON c.workspace_id=w AND c.operation_id=j.id AND c.entry='capture'
 LEFT JOIN billing.journal l ON l.workspace_id=w AND l.operation_id=j.id AND l.entry='release'
 UNION ALL
 SELECT r.id,'visibility',
   CASE WHEN issue.failure IS NOT NULL THEN 'failed' WHEN r.finished_at IS NULL THEN 'running' ELSE 'completed' END,
   r.started_at,r.actor=t.subject,CASE WHEN r.plan IS NULL THEN 'manual' ELSE 'schedule' END,
   concat_ws(' ','KI-Sichtbarkeit AI visibility KI-Tracking AI tracking',r.model,r.grant_client),
   jsonb_build_object('channel','visibility','promptId',p.id,'model',r.model,'failure',issue.failure,
     'answerId',CASE WHEN r.finished_at IS NOT NULL AND r.failure IS NULL THEN a.id END,
     'finishedAt',r.finished_at,'priceVersion',NULL,'maximumCents',0,'chargedCents',0),
   r.grant_id,r.grant_client,r.grant_kind
 FROM target t JOIN data.visibility_run r ON t.visibility AND r.workspace_id=w
 JOIN data.document p ON p.workspace_id=w AND p.id=r.prompt AND p.kind='prompt'
 LEFT JOIN data.document a ON a.workspace_id=w AND a.id=r.id AND a.kind='answer'
 CROSS JOIN LATERAL (
   SELECT CASE WHEN r.finished_at IS NULL AND r.started_at<=extract(epoch FROM statement_timestamp())*1000-60000
     THEN 'interrupted' ELSE r.failure END AS failure
 ) issue
$$;
REVOKE ALL ON FUNCTION jobs.run_entries(uuid) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.run_entries(uuid) TO cf_app;

CREATE OR REPLACE FUNCTION jobs.purchase_entries(w uuid,selected uuid,lookup boolean)
RETURNS TABLE(operation_id uuid,kind text,status text,created_at bigint,mine boolean,origin text,terms text,detail jsonb,grant_id uuid,grant_client text,grant_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 WITH scope AS MATERIALIZED (
   SELECT a.id,a.organization_id,a.customer_id,app.config('actor') AS actor,app.config('epoch')::uuid AS epoch,
     app.module_site('keywords',false)=w AS keywords,
     app.module_site(data.document_module('domainSnapshot'),false)=w AS domains,
     app.module_site(data.document_module('marketLinks'),false)=w AS links
   FROM app.workspace a
   WHERE a.id=w AND a.organization_id=app.config('org')::uuid
     AND session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
     AND app.preferences(w)->>'canManage'='true'
 )
 SELECT j.id,q->>'kind',j.state,j.accepted_at,j.actor=s.actor,
   CASE WHEN j.campaign_id IS NULL AND j.automation_schedule_id IS NULL THEN 'manual' ELSE 'schedule' END,
   concat_ws(' ','Keywords',CASE q->>'kind'
     WHEN 'metrics' THEN 'Keyword-Kenndaten Keyword metrics Keyword-Daten'
     WHEN 'serp' THEN 'Suchergebnisse Search results SERP'
     WHEN 'tracking' THEN 'Ranking messen Rankings Tracking' END,
     CASE WHEN j.campaign_id IS NOT NULL OR j.automation_schedule_id IS NOT NULL THEN 'Zeitplan Schedule' END,
     coalesce(j.campaign_id,j.automation_schedule_id),targets.phrases,j.grant_client),
   jsonb_build_object(
     'targets',CASE WHEN j.id=selected THEN coalesce(targets.items,'[]'::jsonb) END,
     'channel',q->'channel','simulated',q->'simulated','priceVersion',j.price_version,
     'maximumCents',j.price,'chargedCents',j.charged,'sentAt',j.sent_at,
     'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,
     'depth',q->'depth','requested',jsonb_array_length(q->'items'),
     'cached',(SELECT count(*) FROM jsonb_array_elements(q->'items') i WHERE i->>'unit' IS NULL),
     'delivered',j.delivered,'campaignId',coalesce(j.campaign_id,j.automation_schedule_id),'scheduledAt',j.scheduled_at)
   || coalesce(jobs.keyword_external_charges(j),'{"externalUsd":null,"actualUsd":null}'::jsonb),
   j.grant_id,j.grant_client,j.grant_kind
 FROM scope s JOIN jobs.keyword_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 CROSS JOIN LATERAL (SELECT j.plan->'quote' AS q) proposal
 LEFT JOIN LATERAL (
   SELECT string_agg(k.phrase,' ') AS phrases,
     jsonb_agg(jsonb_build_object('id',k.id,'phrase',k.phrase,'market',k.market,
        'language',k.language,'device',k.device) ORDER BY i.n) FILTER (WHERE j.id=selected) AS items
   FROM jsonb_array_elements(q->'items') WITH ORDINALITY i(item,n)
   JOIN data.keyword k ON k.workspace_id=s.id AND k.id=(i.item->>'id')::uuid
   WHERE lookup OR j.id=selected
 ) targets ON true
 WHERE s.keywords AND (selected IS NULL OR selected=j.id) AND j.accepted_at IS NOT NULL AND j.state<>'quoted' AND q->>'kind' IN ('metrics','serp','tracking')
 UNION ALL
 SELECT j.id,j.kind,CASE WHEN j.state='complete' THEN 'completed' ELSE j.state END,j.accepted_at,j.actor=s.actor,
   CASE WHEN planned THEN 'schedule' ELSE 'manual' END,
   concat_ws(' ',target->>'domain',CASE j.kind
     WHEN 'domainSnapshot' THEN 'Domain-Daten Domain data Domain-Übersicht Domain overview Wettbewerb Competition'
     WHEN 'marketLinks' THEN 'Linkdaten Link data Backlinks' END,
     CASE j.plan#>>'{report,type}'
       WHEN 'totals' THEN 'Kennzahlen Totals' WHEN 'history' THEN 'Verlauf History'
       WHEN 'pages' THEN 'Top-Seiten Top pages' WHEN 'rivals' THEN 'Wettbewerber Competitors'
       WHEN 'gap' THEN 'Keyword-Lücke Keyword gap' WHEN 'paid' THEN 'Bezahlte Keywords Paid keywords'
       WHEN 'linkTotals' THEN 'Linkübersicht Link overview' WHEN 'anchors' THEN 'Ankertexte Anchors'
       WHEN 'referrers' THEN 'Verweisende Domains Referring domains'
       WHEN 'linkPages' THEN 'Verlinkte Seiten Linked pages' WHEN 'linkHistory' THEN 'Linkverlauf Link history' END,
     j.plan#>>'{report,rival}',
     CASE WHEN planned THEN 'Zeitplan Planung Geplant Schedule Scheduled Planning' END,j.series_id,j.grant_client),
   jsonb_build_object(
     'channel','market','simulated',j.plan->'simulated','priceVersion',j.price_version,
     'sentAt',j.sent_at,'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,
     'domain',target->'domain','market',target->'market','from',target->'from','to',target->'to',
     'rows',j.plan->'rows','refresh',j.plan->'refresh','documentId',d.id)
   || jobs.market_charges(j)
   || CASE WHEN j.plan ? 'report' THEN jsonb_build_object('report',j.plan->'report') ELSE '{}'::jsonb END
   || CASE WHEN planned THEN jsonb_build_object('seriesId',j.series_id,'scheduledAt',j.scheduled_at)
        ELSE '{}'::jsonb END,
   j.grant_id,j.grant_client,j.grant_kind
 FROM scope s JOIN jobs.market_order j ON j.workspace_id=s.id AND j.organization_id=s.organization_id
   AND j.customer_id=s.customer_id AND (j.epoch=s.epoch OR j.settled_at IS NOT NULL)
 CROSS JOIN LATERAL (SELECT j.plan->'selection' AS target,
   j.series_id IS NOT NULL AND j.scheduled_at IS NOT NULL AS planned) proposal
 LEFT JOIN data.document d ON d.workspace_id=s.id AND d.id=j.document_id AND d.kind=jobs.market_label(j.plan,j.kind)
 WHERE j.accepted_at IS NOT NULL AND ((s.domains AND j.kind='domainSnapshot') OR (s.links AND j.kind='marketLinks'))
$$;
REVOKE ALL ON FUNCTION jobs.purchase_entries(uuid,uuid,boolean) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.purchase_entries(uuid,uuid,boolean) TO cf_app;

-- Internal quota calculator (5 runs/website/month & 30 runs/cloud account/month, org-scoped).
CREATE FUNCTION jobs._audit_quota_counts(w uuid, org uuid, month_start bigint, month_end bigint, exclude_run_id uuid DEFAULT NULL, OUT site_used integer, OUT account_used integer)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT
    coalesce((
      SELECT count(*)::integer FROM (
        SELECT j.id FROM jobs.operation j
        WHERE j.workspace_id = w AND j.organization_id = org
          AND j.created_at >= month_start AND j.created_at < month_end
          AND j.status IN ('queued','running','completed','acceptance_unknown')
        UNION
        SELECT r.id FROM jobs.automation_run r
        JOIN jobs.automation_schedule s ON s.id = r.schedule_id
        WHERE r.workspace_id = w AND r.organization_id = org
          AND (exclude_run_id IS NULL OR r.id <> exclude_run_id)
          AND s.tool_kind = 'audit' AND r.operation_id IS NULL
          AND r.slot_at >= month_start AND r.slot_at < month_end
          AND r.status IN ('claimed','started')
      ) site_ops
    ), 0),
    coalesce((
      SELECT count(*)::integer FROM (
        SELECT j.id FROM jobs.operation j
        WHERE j.organization_id = org
          AND j.created_at >= month_start AND j.created_at < month_end
          AND j.status IN ('queued','running','completed','acceptance_unknown')
        UNION
        SELECT r.id FROM jobs.automation_run r
        JOIN jobs.automation_schedule s ON s.id = r.schedule_id
        WHERE r.organization_id = org
          AND (exclude_run_id IS NULL OR r.id <> exclude_run_id)
          AND s.tool_kind = 'audit' AND r.operation_id IS NULL
          AND r.slot_at >= month_start AND r.slot_at < month_end
          AND r.status IN ('claimed','started')
      ) org_ops
    ), 0)
$$;
REVOKE ALL ON FUNCTION jobs._audit_quota_counts(uuid,uuid,bigint,bigint,uuid) FROM PUBLIC, cf_app, cf_worker;

-- Build full JSON payload for one automation_schedule row.
CREATE FUNCTION jobs._automation_schedule_json(s jobs.automation_schedule, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', s.id,
    'workspaceId', s.workspace_id,
    'organizationId', s.organization_id,
    'domain', w.domain,
    'siteLabel', w.display_name,
    'toolKind', s.tool_kind,
    'name', s.name,
    'scope', s.scope,
    'rhythm', s.rhythm,
    'state', s.state,
    'nextRunAt', s.next_run_at,
    'lastRunAt', s.last_run_at,
    'lastResult', s.last_result,
    'capPerRunCents', s.cap_per_run_cents,
    'capPerMonthCents', s.cap_per_month_cents,
    'monthSpentCents', coalesce((
      SELECT sum(coalesce(r.cost_cents, 0))::integer
      FROM jobs.automation_run r
      WHERE r.schedule_id = s.id AND r.slot_at >= month_start AND r.slot_at < month_end
        AND r.status IN ('started','completed')
    ), 0),
    'quotaRef', s.quota_ref,
    'estimatedRunCents', s.estimated_run_cents,
    'runCount', (SELECT count(*)::integer FROM jobs.automation_run r WHERE r.schedule_id = s.id),
    'recentRuns', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', r.id,
        'scheduleId', r.schedule_id,
        'slotAt', r.slot_at,
        'workspaceId', r.workspace_id,
        'status', r.status,
        'operationId', r.operation_id,
        'keywordOrderId', r.keyword_order_id,
        'costCents', r.cost_cents,
        'reason', r.reason,
        'summary', r.summary,
        'createdAt', r.created_at,
        'finishedAt', r.finished_at
      ) ORDER BY r.slot_at DESC)
      FROM (SELECT * FROM jobs.automation_run x WHERE x.schedule_id = s.id ORDER BY x.slot_at DESC LIMIT 15) r
    ), '[]'::jsonb),
    'rules', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', rl.id,
        'scheduleId', rl.schedule_id,
        'workspaceId', rl.workspace_id,
        'event', rl.event,
        'enabled', rl.enabled,
        'threshold', rl.threshold,
        'channels', to_jsonb(rl.channels),
        'recipients', to_jsonb(rl.recipients),
        'bundling', rl.bundling,
        'createdAt', rl.created_at,
        'updatedAt', rl.updated_at
      ) ORDER BY rl.created_at ASC, rl.id ASC)
      FROM app.automation_rule rl WHERE rl.schedule_id = s.id
    ), '[]'::jsonb),
    'createdBy', s.created_by,
    'createdByName', u.name,
    'createdAt', s.created_at,
    'updatedAt', s.updated_at
  )
  FROM app.workspace w
  LEFT JOIN auth."user" u ON u.id = s.created_by
  WHERE w.id = s.workspace_id
$$;
REVOKE ALL ON FUNCTION jobs._automation_schedule_json(jobs.automation_schedule,bigint,bigint) FROM PUBLIC, cf_app, cf_worker;

-- Read RPCs (cf_app, permits(w, false) allows reader role and read/start actions).
CREATE FUNCTION jobs.automation_schedules(w uuid, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
    OR NOT EXISTS(SELECT FROM app.workspace a WHERE a.id = w AND a.organization_id = app.config('org')::uuid)
  THEN RAISE insufficient_privilege; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jobs._automation_schedule_json(s, month_start, month_end) ORDER BY s.created_at DESC, s.id)
    FROM jobs.automation_schedule s
    WHERE s.workspace_id = w AND s.organization_id = app.config('org')::uuid
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.automation_schedules(uuid,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.automation_schedules(uuid,bigint,bigint) TO cf_app;

CREATE FUNCTION jobs.automation_schedule_get(w uuid, sid uuid, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE row_rec jobs.automation_schedule;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
    OR NOT EXISTS(SELECT FROM app.workspace a WHERE a.id = w AND a.organization_id = app.config('org')::uuid)
  THEN RAISE insufficient_privilege; END IF;
  SELECT s.* INTO row_rec FROM jobs.automation_schedule s
  WHERE s.id = sid AND s.workspace_id = w AND s.organization_id = app.config('org')::uuid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jobs._automation_schedule_json(row_rec, month_start, month_end);
END $$;
REVOKE ALL ON FUNCTION jobs.automation_schedule_get(uuid,uuid,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.automation_schedule_get(uuid,uuid,bigint,bigint) TO cf_app;

CREATE FUNCTION jobs.audit_quota_snapshot(w uuid, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE org uuid; payer text; q record;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  SELECT a.organization_id, o.name INTO org, payer
  FROM app.workspace a JOIN app.organization o ON o.id = a.organization_id
  WHERE a.id = w AND a.organization_id = app.config('org')::uuid;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO q FROM jobs._audit_quota_counts(w, org, month_start, month_end);
  RETURN jsonb_build_object(
    'siteUsedThisMonth', q.site_used,
    'accountUsedThisMonth', q.account_used,
    'siteLimit', 5,
    'accountLimit', 30,
    'payerName', payer
  );
END $$;
REVOKE ALL ON FUNCTION jobs.audit_quota_snapshot(uuid,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.audit_quota_snapshot(uuid,bigint,bigint) TO cf_app;

-- Unified read model combining new automation_schedule rows + all legacy schedule tables.
CREATE FUNCTION jobs.unified_schedules(w uuid, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE team uuid;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  SELECT a.organization_id INTO team FROM app.workspace a
  WHERE a.id = w AND a.organization_id = app.config('org')::uuid;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;

  RETURN coalesce((
    SELECT jsonb_agg(item ORDER BY (item->>'isLegacy')::boolean ASC, (item->>'nextRunAt')::bigint ASC NULLS LAST, item->>'name' ASC)
    FROM (
      -- 1. New unified automation schedules
      SELECT jsonb_build_object(
        'id', s.id::text,
        'source', 'automation',
        'isLegacy', false,
        'workspaceId', s.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', s.tool_kind,
        'name', s.name,
        'scopeSummary', coalesce(s.scope->>'mode', s.scope->>'filter', s.scope->>'label', s.tool_kind),
        'rhythmSummary', coalesce(s.rhythm->>'frequency', 'daily'),
        'timeOfDay', s.rhythm->>'timeOfDay',
        'timezone', s.rhythm->>'timezone',
        'state', s.state,
        'nextRunAt', s.next_run_at,
        'lastRunAt', s.last_run_at,
        'lastStatus', s.last_result->>'status',
        'estimatedRunCents', s.estimated_run_cents,
        'capPerMonthCents', s.cap_per_month_cents,
        'monthSpentCents', coalesce((
          SELECT sum(coalesce(r.cost_cents, 0))::integer FROM jobs.automation_run r
          WHERE r.schedule_id = s.id AND r.slot_at >= month_start AND r.slot_at < month_end
            AND r.status IN ('started','completed')
        ), 0),
        'runCount', (SELECT count(*)::integer FROM jobs.automation_run r WHERE r.schedule_id = s.id),
        'automationSchedule', jobs._automation_schedule_json(s, month_start, month_end)
      ) AS item
      FROM jobs.automation_schedule s
      JOIN app.workspace aw ON aw.id = s.workspace_id
      WHERE s.workspace_id = w AND s.organization_id = team

      UNION ALL
      -- 2. Legacy rank_campaign
      SELECT jsonb_build_object(
        'id', rc.id::text,
        'source', 'legacy_rank_campaign',
        'isLegacy', true,
        'workspaceId', rc.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', 'tracking',
        'name', rc.title,
        'scopeSummary', concat(coalesce(jsonb_array_length(rc.plan#>'{quote,items}'), 0), ' Keywords'),
        'rhythmSummary', rc.cadence,
        'timeOfDay', NULL,
        'timezone', 'UTC',
        'state', CASE WHEN rc.state = 'active' THEN 'active' ELSE 'paused' END,
        'nextRunAt', rc.next_at,
        'lastRunAt', (SELECT max(ko.accepted_at) FROM jobs.keyword_order ko WHERE ko.campaign_id = rc.id),
        'lastStatus', rc.state,
        'estimatedRunCents', coalesce((rc.plan#>>'{quote,maximumCents}')::integer, 0),
        'capPerMonthCents', NULL,
        'monthSpentCents', coalesce((
          SELECT sum(coalesce(ko.charged, ko.price, 0))::integer FROM jobs.keyword_order ko
          WHERE ko.campaign_id = rc.id AND ko.accepted_at >= month_start AND ko.accepted_at < month_end
        ), 0),
        'runCount', rc.admitted,
        'automationSchedule', NULL
      ) AS item
      FROM jobs.rank_campaign rc
      JOIN app.workspace aw ON aw.id = rc.workspace_id
      WHERE rc.workspace_id = w AND rc.organization_id = team AND rc.epoch = app.config('epoch')::uuid
        AND rc.state IN ('active','paused')

      UNION ALL
      -- 3. Legacy area_schedule
      SELECT jsonb_build_object(
        'id', ar.id::text,
        'source', 'legacy_area_schedule',
        'isLegacy', true,
        'workspaceId', ar.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', 'competitors',
        'name', 'Wettbewerbsraster (' || coalesce(ar.config->>'phrase', ar.cadence) || ')',
        'scopeSummary', concat(ar.points_count, ' Rasterpunkte'),
        'rhythmSummary', ar.cadence,
        'timeOfDay', NULL,
        'timezone', 'UTC',
        'state', CASE WHEN ar.state = 'active' THEN 'active' ELSE 'paused' END,
        'nextRunAt', ar.next_at,
        'lastRunAt', NULL,
        'lastStatus', ar.state,
        'estimatedRunCents', coalesce(ar.quoted_per_run_cents, 0),
        'capPerMonthCents', ar.cap_total_cents,
        'monthSpentCents', 0,
        'runCount', ar.admitted,
        'automationSchedule', NULL
      ) AS item
      FROM jobs.area_schedule ar
      JOIN app.workspace aw ON aw.id = ar.workspace_id
      WHERE ar.workspace_id = w AND ar.organization_id = team AND ar.epoch = app.config('epoch')::uuid
        AND ar.state IN ('active','paused')

      UNION ALL
      -- 4. Legacy market_series
      SELECT jsonb_build_object(
        'id', ms.id::text,
        'source', 'legacy_market_series',
        'isLegacy', true,
        'workspaceId', ms.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', CASE WHEN ms.plan#>>'{selection,kind}' = 'marketLinks' THEN 'links' ELSE 'market' END,
        'name', coalesce(ms.plan#>>'{selection,domain}', aw.domain),
        'scopeSummary', coalesce(ms.plan#>>'{report,type}', ms.plan#>>'{selection,kind}', 'market'),
        'rhythmSummary', ms.cadence,
        'timeOfDay', NULL,
        'timezone', 'UTC',
        'state', CASE WHEN ms.state = 'active' THEN 'active' ELSE 'paused' END,
        'nextRunAt', ms.next_at,
        'lastRunAt', NULL,
        'lastStatus', ms.state,
        'estimatedRunCents', coalesce((ms.plan->>'maximumCents')::integer, 0),
        'capPerMonthCents', NULL,
        'monthSpentCents', 0,
        'runCount', coalesce(array_length(ms.slots, 1), 0),
        'automationSchedule', NULL
      ) AS item
      FROM jobs.market_series ms
      JOIN app.workspace aw ON aw.id = ms.workspace_id
      WHERE ms.workspace_id = w AND ms.organization_id = team AND ms.epoch = app.config('epoch')::uuid
        AND ms.state IN ('active','paused')

      UNION ALL
      -- 5. Legacy report_schedule
      SELECT jsonb_build_object(
        'id', rs.id::text,
        'source', 'legacy_report_schedule',
        'isLegacy', true,
        'workspaceId', rs.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', 'reports',
        'name', coalesce(d.title, 'Berichtszeitplan'),
        'scopeSummary', coalesce(rs.cadence, 'weekly'),
        'rhythmSummary', rs.cadence,
        'timeOfDay', NULL,
        'timezone', 'UTC',
        'state', CASE WHEN rs.state = 'active' THEN 'active' ELSE 'paused' END,
        'nextRunAt', rs.next_at,
        'lastRunAt', NULL,
        'lastStatus', rs.state,
        'estimatedRunCents', 0,
        'capPerMonthCents', NULL,
        'monthSpentCents', 0,
        'runCount', 0,
        'automationSchedule', NULL
      ) AS item
      FROM app.report_schedule rs
      JOIN app.workspace aw ON aw.id = rs.workspace_id
      LEFT JOIN data.document d ON d.workspace_id = rs.workspace_id AND d.id = rs.document_id
      WHERE rs.workspace_id = w AND rs.organization_id = team AND rs.epoch = app.config('epoch')::uuid
        AND rs.state IN ('active','paused')

      UNION ALL
      -- 6. Legacy public_https_schedule
      SELECT jsonb_build_object(
        'id', ps.approval_id::text,
        'source', 'legacy_public_https',
        'isLegacy', true,
        'workspaceId', g.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', 'audit',
        'name', 'HTTPS-Crawl (' || aw.domain || ')',
        'scopeSummary', concat(ps.page_limit, ' Seiten · HTTPS'),
        'rhythmSummary', 'weekly',
        'timeOfDay', NULL,
        'timezone', ps.zone,
        'state', CASE WHEN g.revoked_at IS NULL THEN 'active' ELSE 'paused' END,
        'nextRunAt', (SELECT min(sl.planned_at) FROM jobs.public_https_slot sl WHERE sl.approval_id = ps.approval_id AND sl.state = 'planned'),
        'lastRunAt', (SELECT max(sl.planned_at) FROM jobs.public_https_slot sl WHERE sl.approval_id = ps.approval_id AND sl.state <> 'planned'),
        'lastStatus', NULL,
        'estimatedRunCents', 0,
        'capPerMonthCents', NULL,
        'monthSpentCents', 0,
        'runCount', (SELECT count(*)::integer FROM jobs.public_https_slot sl WHERE sl.approval_id = ps.approval_id AND sl.state <> 'planned'),
        'automationSchedule', NULL
      ) AS item
      FROM app.public_https_schedule ps
      JOIN app.public_https_approval g ON g.id = ps.approval_id
      JOIN app.workspace aw ON aw.id = g.workspace_id
      WHERE g.workspace_id = w AND g.organization_id = team

      UNION ALL
      -- 7. Legacy visibility_plan
      SELECT jsonb_build_object(
        'id', md5(vp.workspace_id::text || ':' || vp.prompt::text),
        'source', 'legacy_visibility_plan',
        'isLegacy', true,
        'workspaceId', vp.workspace_id,
        'domain', aw.domain,
        'siteLabel', aw.display_name,
        'toolKind', 'visibility',
        'name', coalesce(d.title, vp.model),
        'scopeSummary', vp.model,
        'rhythmSummary', CASE WHEN vp.interval_days = 1 THEN 'daily' ELSE 'weekly' END,
        'timeOfDay', NULL,
        'timezone', 'UTC',
        'state', CASE WHEN vp.remaining > 0 AND vp.next_at IS NOT NULL THEN 'active' ELSE 'paused' END,
        'nextRunAt', vp.next_at,
        'lastRunAt', NULL,
        'lastStatus', NULL,
        'estimatedRunCents', 0,
        'capPerMonthCents', NULL,
        'monthSpentCents', 0,
        'runCount', 0,
        'automationSchedule', NULL
      ) AS item
      FROM data.visibility_plan vp
      JOIN app.workspace aw ON aw.id = vp.workspace_id
      LEFT JOIN data.document d ON d.workspace_id = vp.workspace_id AND d.id = vp.prompt
      WHERE vp.workspace_id = w AND aw.organization_id = team AND vp.remaining > 0
    ) combined
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.unified_schedules(uuid,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.unified_schedules(uuid,bigint,bigint) TO cf_app;

CREATE FUNCTION jobs.automation_runs_in_window(w uuid, from_ms bigint, to_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
    OR NOT EXISTS(SELECT FROM app.workspace a WHERE a.id = w AND a.organization_id = app.config('org')::uuid)
  THEN RAISE insufficient_privilege; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', r.id,
      'scheduleId', r.schedule_id,
      'slotAt', r.slot_at,
      'workspaceId', r.workspace_id,
      'status', r.status,
      'operationId', r.operation_id,
      'keywordOrderId', r.keyword_order_id,
      'costCents', r.cost_cents,
      'reason', r.reason,
      'summary', r.summary,
      'createdAt', r.created_at,
      'finishedAt', r.finished_at
    ) ORDER BY r.slot_at ASC)
    FROM jobs.automation_run r
    WHERE r.workspace_id = w AND r.organization_id = app.config('org')::uuid
      AND r.slot_at >= from_ms AND r.slot_at <= to_ms
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.automation_runs_in_window(uuid,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.automation_runs_in_window(uuid,bigint,bigint) TO cf_app;

CREATE FUNCTION jobs.automation_job_backref(w uuid, jid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  sid uuid; jkind text; slot bigint; srow jobs.automation_schedule;
  run_num integer; total_runs integer;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;

  SELECT o.automation_schedule_id, 'audit', coalesce(o.scheduled_at, o.created_at)
  INTO sid, jkind, slot
  FROM jobs.operation o
  WHERE o.id = jid AND o.workspace_id = w AND o.organization_id = app.config('org')::uuid;

  IF sid IS NULL THEN
    SELECT k.automation_schedule_id, 'keyword', coalesce(k.scheduled_at, k.created_at)
    INTO sid, jkind, slot
    FROM jobs.keyword_order k
    WHERE k.id = jid AND k.workspace_id = w AND k.organization_id = app.config('org')::uuid;
  END IF;

  IF sid IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO srow FROM jobs.automation_schedule s
  WHERE s.id = sid AND s.workspace_id = w AND s.organization_id = app.config('org')::uuid;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT count(*)::integer,
    coalesce(count(*) FILTER (WHERE r.slot_at <= slot)::integer, 1)
  INTO total_runs, run_num
  FROM jobs.automation_run r WHERE r.schedule_id = sid;

  IF total_runs = 0 THEN
    total_runs := 1;
    run_num := 1;
  END IF;

  RETURN jsonb_build_object(
    'jobId', jid,
    'jobKind', jkind,
    'scheduleId', srow.id,
    'scheduleName', srow.name,
    'toolKind', srow.tool_kind,
    'rhythm', srow.rhythm,
    'state', srow.state,
    'runNumber', run_num,
    'totalScheduledRuns', total_runs,
    'nextRunAt', srow.next_run_at,
    'recentRuns', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'runId', r.id,
        'slotAt', r.slot_at,
        'status', r.status,
        'costCents', r.cost_cents,
        'finishedAt', r.finished_at
      ) ORDER BY r.slot_at ASC)
      FROM (
        SELECT x.* FROM jobs.automation_run x WHERE x.schedule_id = sid
        ORDER BY x.slot_at DESC LIMIT 10
      ) r
    ), '[]'::jsonb)
  );
END $$;
REVOKE ALL ON FUNCTION jobs.automation_job_backref(uuid,uuid) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.automation_job_backref(uuid,uuid) TO cf_app;

CREATE FUNCTION jobs.automation_job_links(w uuid, jids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(link_row) FROM (
      SELECT jsonb_build_object(
        'jobId', o.id,
        'scheduleId', s.id,
        'scheduleName', s.name,
        'toolKind', s.tool_kind
      ) AS link_row
      FROM jobs.operation o
      JOIN jobs.automation_schedule s ON s.id = o.automation_schedule_id
      WHERE o.workspace_id = w AND o.organization_id = app.config('org')::uuid
        AND o.id = ANY(jids) AND o.automation_schedule_id IS NOT NULL
      UNION ALL
      SELECT jsonb_build_object(
        'jobId', k.id,
        'scheduleId', s.id,
        'scheduleName', s.name,
        'toolKind', s.tool_kind
      ) AS link_row
      FROM jobs.keyword_order k
      JOIN jobs.automation_schedule s ON s.id = k.automation_schedule_id
      WHERE k.workspace_id = w AND k.organization_id = app.config('org')::uuid
        AND k.id = ANY(jids) AND k.automation_schedule_id IS NOT NULL
    ) rows
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.automation_job_links(uuid,uuid[]) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.automation_job_links(uuid,uuid[]) TO cf_app;

CREATE FUNCTION app.automation_notifications(w uuid, include_read boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE unread_cnt integer; items_json jsonb;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
    OR NOT EXISTS(SELECT FROM app.workspace a WHERE a.id = w AND a.organization_id = app.config('org')::uuid)
  THEN RAISE insufficient_privilege; END IF;
  SELECT count(*)::integer INTO unread_cnt
  FROM app.automation_notification n
  WHERE n.workspace_id = w AND n.organization_id = app.config('org')::uuid AND n.read_at IS NULL;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', n.id,
    'workspaceId', n.workspace_id,
    'organizationId', n.organization_id,
    'domain', aw.domain,
    'scheduleId', n.schedule_id,
    'scheduleName', s.name,
    'toolKind', s.tool_kind,
    'ruleId', n.rule_id,
    'event', n.event,
    'title', n.title,
    'message', n.message,
    'detail', n.detail,
    'deliveredInApp', n.delivered_in_app,
    'deliveredEmail', n.delivered_email,
    'readAt', n.read_at,
    'createdAt', n.created_at
  ) ORDER BY n.created_at DESC, n.id DESC), '[]'::jsonb) INTO items_json
  FROM (
    SELECT x.* FROM app.automation_notification x
    WHERE x.workspace_id = w AND x.organization_id = app.config('org')::uuid
      AND (include_read OR x.read_at IS NULL)
    ORDER BY x.created_at DESC, x.id DESC
    LIMIT 100
  ) n
  JOIN jobs.automation_schedule s ON s.id = n.schedule_id
  JOIN app.workspace aw ON aw.id = n.workspace_id;

  RETURN jsonb_build_object('items', items_json, 'unreadCount', unread_cnt);
END $$;
REVOKE ALL ON FUNCTION app.automation_notifications(uuid,boolean) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION app.automation_notifications(uuid,boolean) TO cf_app;

CREATE FUNCTION app.automation_members(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE team uuid;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  SELECT a.organization_id INTO team FROM app.workspace a
  WHERE a.id = w AND a.organization_id = app.config('org')::uuid;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'userId', u.id,
      'name', u.name,
      'email', u.email,
      'role', m.role
    ) ORDER BY m.role = 'owner' DESC, u.name ASC, u.id ASC)
    FROM app.membership m
    JOIN auth."user" u ON u.id = m.user_id
    WHERE m.organization_id = team AND m.active
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION app.automation_members(uuid) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION app.automation_members(uuid) TO cf_app;

-- Write RPCs (cf_app, permits(w, true) strictly enforces writable role — readers are rejected).
CREATE FUNCTION jobs._upsert_automation_rules(sid uuid, w uuid, rules jsonb, at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE r jsonb;
BEGIN
  DELETE FROM app.automation_rule WHERE schedule_id = sid AND workspace_id = w;
  IF rules IS NULL OR jsonb_typeof(rules) <> 'array' THEN RETURN; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(rules) LOOP
    INSERT INTO app.automation_rule(
      id, schedule_id, workspace_id, event, enabled, threshold, channels, recipients, bundling, created_at, updated_at
    ) VALUES (
      coalesce(nullif(r->>'id','')::uuid, gen_random_uuid()),
      sid, w, r->>'event', coalesce((r->>'enabled')::boolean, true),
      nullif(r->'threshold', 'null'::jsonb),
      coalesce(ARRAY(SELECT jsonb_array_elements_text(r->'channels')), ARRAY[]::text[]),
      coalesce(ARRAY(SELECT jsonb_array_elements_text(r->'recipients')), ARRAY[]::text[]),
      coalesce(r->>'bundling', 'immediate'),
      at_ms, at_ms
    );
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION jobs._upsert_automation_rules(uuid,uuid,jsonb,bigint) FROM PUBLIC, cf_app, cf_worker;

CREATE FUNCTION jobs.create_automation_schedule(
  w uuid, payload jsonb, next_run bigint, est_cents integer, rules jsonb, month_start bigint, month_end bigint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  a app.workspace; auth_rec record; at_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
  s jobs.automation_schedule; mstamp text; qref jsonb;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') <> 'start' OR app.permits(w, true) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM app.workspace aw WHERE aw.id = w AND aw.organization_id = app.config('org')::uuid FOR KEY SHARE;
  SELECT * INTO a FROM app.workspace WHERE id = w AND organization_id = app.config('org')::uuid;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO auth_rec FROM app.authority(app.config('actor'), w);
  IF NOT FOUND OR NOT auth_rec.writable OR auth_rec.org <> a.organization_id THEN RAISE insufficient_privilege; END IF;
  mstamp := app.module_stamp(a.organization_id);
  qref := CASE WHEN (payload->>'toolKind') = 'audit'
    THEN jsonb_build_object('model','site_audit_monthly','siteLimit',5,'accountLimit',30)
    ELSE NULL END;

  INSERT INTO jobs.automation_schedule(
    workspace_id, organization_id, customer_id, epoch, created_by, access_stamp, modules_stamp,
    tool_kind, name, scope, rhythm, state, consent, next_run_at, cap_per_run_cents, cap_per_month_cents,
    quota_ref, estimated_run_cents, created_at, updated_at
  ) VALUES (
    w, a.organization_id, a.customer_id, app.config('epoch')::uuid, app.config('actor'), auth_rec.stamp, mstamp,
    payload->>'toolKind', payload->>'name', payload->'scope', payload->'rhythm',
    coalesce(payload->>'state', 'active'), 1, next_run,
    (payload->>'capPerRunCents')::integer, (payload->>'capPerMonthCents')::integer,
    qref, greatest(0, coalesce(est_cents, 0)), at_ms, at_ms
  ) RETURNING * INTO s;

  PERFORM jobs._upsert_automation_rules(s.id, w, rules, at_ms);
  PERFORM app.changed(w);
  RETURN jobs._automation_schedule_json(s, month_start, month_end);
END $$;
REVOKE ALL ON FUNCTION jobs.create_automation_schedule(uuid,jsonb,bigint,integer,jsonb,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.create_automation_schedule(uuid,jsonb,bigint,integer,jsonb,bigint,bigint) TO cf_app;

CREATE FUNCTION jobs.update_automation_schedule(
  w uuid, sid uuid, payload jsonb, next_run bigint, est_cents integer, has_rules boolean, rules jsonb, month_start bigint, month_end bigint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s jobs.automation_schedule; auth_rec record; at_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') <> 'start' OR app.permits(w, true) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM app.workspace aw WHERE aw.id = w AND aw.organization_id = app.config('org')::uuid FOR KEY SHARE;
  SELECT * INTO s FROM jobs.automation_schedule
  WHERE id = sid AND workspace_id = w AND organization_id = app.config('org')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO auth_rec FROM app.authority(app.config('actor'), w);
  IF NOT FOUND OR NOT auth_rec.writable THEN RAISE insufficient_privilege; END IF;

  UPDATE jobs.automation_schedule SET
    name = coalesce(payload->>'name', s.name),
    scope = coalesce(payload->'scope', s.scope),
    rhythm = coalesce(payload->'rhythm', s.rhythm),
    state = coalesce(payload->>'state', s.state),
    next_run_at = CASE WHEN coalesce(payload->>'state', s.state) = 'active' THEN next_run ELSE s.next_run_at END,
    cap_per_run_cents = CASE WHEN payload ? 'capPerRunCents' THEN (payload->>'capPerRunCents')::integer ELSE s.cap_per_run_cents END,
    cap_per_month_cents = CASE WHEN payload ? 'capPerMonthCents' THEN (payload->>'capPerMonthCents')::integer ELSE s.cap_per_month_cents END,
    estimated_run_cents = greatest(0, coalesce(est_cents, s.estimated_run_cents)),
    access_stamp = auth_rec.stamp,
    modules_stamp = app.module_stamp(s.organization_id),
    consent = s.consent + 1,
    updated_at = at_ms
  WHERE id = sid AND workspace_id = w
  RETURNING * INTO s;

  IF has_rules THEN PERFORM jobs._upsert_automation_rules(s.id, w, rules, at_ms); END IF;
  PERFORM app.changed(w);
  RETURN jobs._automation_schedule_json(s, month_start, month_end);
END $$;
REVOKE ALL ON FUNCTION jobs.update_automation_schedule(uuid,uuid,jsonb,bigint,integer,boolean,jsonb,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.update_automation_schedule(uuid,uuid,jsonb,bigint,integer,boolean,jsonb,bigint,bigint) TO cf_app;

CREATE FUNCTION jobs.set_automation_state(w uuid, sid uuid, new_state text, next_run bigint, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s jobs.automation_schedule; at_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') <> 'start' OR app.permits(w, true) IS NOT TRUE
    OR new_state NOT IN ('active','paused')
  THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM app.workspace aw WHERE aw.id = w AND aw.organization_id = app.config('org')::uuid FOR KEY SHARE;
  UPDATE jobs.automation_schedule SET
    state = new_state,
    next_run_at = CASE WHEN new_state = 'active' THEN next_run ELSE next_run_at END,
    consent = consent + 1,
    updated_at = at_ms
  WHERE id = sid AND workspace_id = w AND organization_id = app.config('org')::uuid
  RETURNING * INTO s;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM app.changed(w);
  RETURN jobs._automation_schedule_json(s, month_start, month_end);
END $$;
REVOKE ALL ON FUNCTION jobs.set_automation_state(uuid,uuid,text,bigint,bigint,bigint) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.set_automation_state(uuid,uuid,text,bigint,bigint,bigint) TO cf_app;

CREATE FUNCTION jobs.delete_automation_schedule(w uuid, sid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') <> 'start' OR app.permits(w, true) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM app.workspace aw WHERE aw.id = w AND aw.organization_id = app.config('org')::uuid FOR KEY SHARE;
  DELETE FROM jobs.automation_schedule
  WHERE id = sid AND workspace_id = w AND organization_id = app.config('org')::uuid;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM app.changed(w);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION jobs.delete_automation_schedule(uuid,uuid) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION jobs.delete_automation_schedule(uuid,uuid) TO cf_app;

CREATE FUNCTION app.save_automation_rules(w uuid, sid uuid, rules jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s jobs.automation_schedule; at_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') <> 'start' OR app.permits(w, true) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM app.workspace aw WHERE aw.id = w AND aw.organization_id = app.config('org')::uuid FOR KEY SHARE;
  SELECT * INTO s FROM jobs.automation_schedule
  WHERE id = sid AND workspace_id = w AND organization_id = app.config('org')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM jobs._upsert_automation_rules(s.id, w, rules, at_ms);
  UPDATE jobs.automation_schedule SET updated_at = at_ms WHERE id = sid;
  PERFORM app.changed(w);
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', rl.id,
      'scheduleId', rl.schedule_id,
      'workspaceId', rl.workspace_id,
      'event', rl.event,
      'enabled', rl.enabled,
      'threshold', rl.threshold,
      'channels', to_jsonb(rl.channels),
      'recipients', to_jsonb(rl.recipients),
      'bundling', rl.bundling,
      'createdAt', rl.created_at,
      'updatedAt', rl.updated_at
    ) ORDER BY rl.created_at ASC, rl.id ASC)
    FROM app.automation_rule rl WHERE rl.schedule_id = sid
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION app.save_automation_rules(uuid,uuid,jsonb) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION app.save_automation_rules(uuid,uuid,jsonb) TO cf_app;

CREATE FUNCTION app.mark_automation_notifications_read(w uuid, ids uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE at_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000); cnt integer;
BEGIN
  IF session_user <> 'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.config('action') <> 'start' OR app.permits(w, true) IS NOT TRUE
  THEN RAISE insufficient_privilege; END IF;
  UPDATE app.automation_notification
  SET read_at = at_ms
  WHERE workspace_id = w AND organization_id = app.config('org')::uuid
    AND read_at IS NULL
    AND (coalesce(array_length(ids, 1), 0) = 0 OR id = ANY(ids));
  GET DIAGNOSTICS cnt = ROW_COUNT;
  PERFORM app.changed(w);
  RETURN cnt;
END $$;
REVOKE ALL ON FUNCTION app.mark_automation_notifications_read(uuid,uuid[]) FROM PUBLIC, cf_worker;
GRANT EXECUTE ON FUNCTION app.mark_automation_notifications_read(uuid,uuid[]) TO cf_app;

-- Planner & Slot Execution RPCs (worker + authorized app run-now)
CREATE FUNCTION jobs.due_automation_schedules(at_ms bigint, max_count integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user <> 'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', s.id,
      'workspaceId', s.workspace_id,
      'organizationId', s.organization_id,
      'toolKind', s.tool_kind,
      'name', s.name,
      'scope', s.scope,
      'rhythm', s.rhythm,
      'nextRunAt', s.next_run_at,
      'capPerRunCents', s.cap_per_run_cents,
      'capPerMonthCents', s.cap_per_month_cents,
      'estimatedRunCents', s.estimated_run_cents
    ) ORDER BY s.next_run_at ASC, s.id ASC)
    FROM (
      SELECT * FROM jobs.automation_schedule
      WHERE state = 'active' AND next_run_at IS NOT NULL AND next_run_at <= at_ms
        AND epoch = app.config('epoch')::uuid
      ORDER BY next_run_at ASC, id ASC
      LIMIT greatest(1, least(50, max_count))
    ) s
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.due_automation_schedules(bigint,integer) FROM PUBLIC, cf_app;
GRANT EXECUTE ON FUNCTION jobs.due_automation_schedules(bigint,integer) TO cf_worker;

-- Claim idempotent (schedule_id, slot_at), enforce quota/budget, and enqueue Audit or Keyword Tracking job.
CREATE FUNCTION jobs.claim_automation_slot(
  sid uuid, slot_ms bigint, month_start bigint, month_end bigint, est_cents integer, tracking_plan jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s jobs.automation_schedule;
  w app.workspace;
  auth_rec record;
  b billing.wallet;
  bud billing.budget;
  run_rec jobs.automation_run;
  at_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
  q record;
  month_spent integer;
  actual_cost integer := greatest(0, coalesce(est_cents, 0));
  op_id uuid;
  res_id uuid;
  crawl_mode text;
  page_lim integer;
  op_price integer;
  op_input jsonb;
  time_key text;
  unit_amt integer;
  oid uuid;
  kj jobs.keyword_order;
  k_decision text;
  k_quote jsonb;
  k_items jsonb;
  k_plan jsonb;
  eff_cents integer;
BEGIN
  IF session_user = 'cf_worker' THEN
    IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
    SELECT * INTO s FROM jobs.automation_schedule WHERE id = sid;
  ELSIF session_user = 'cf_app' THEN
    IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.config('action') <> 'start' THEN
      RAISE insufficient_privilege;
    END IF;
    SELECT * INTO s FROM jobs.automation_schedule WHERE id = sid AND organization_id = app.config('org')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF app.permits(s.workspace_id, true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  ELSE
    RAISE insufficient_privilege;
  END IF;

  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO w FROM app.workspace WHERE id = s.workspace_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  PERFORM billing.lock_parents(w.id, w.organization_id, w.customer_id, s.created_by);
  SELECT * INTO s FROM jobs.automation_schedule WHERE id = sid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF s.organization_id <> w.organization_id OR s.customer_id <> w.customer_id THEN
    UPDATE jobs.automation_schedule SET state = 'paused', updated_at = at_ms WHERE id = s.id;
    RETURN jsonb_build_object('decision', 'paused');
  END IF;

  -- Idempotency barrier: (schedule_id, slot_at) can only ever be claimed once.
  INSERT INTO jobs.automation_run(
    schedule_id, slot_at, workspace_id, organization_id, status, cost_cents, created_at
  ) VALUES (
    s.id, slot_ms, s.workspace_id, s.organization_id, 'claimed', actual_cost, at_ms
  )
  ON CONFLICT (schedule_id, slot_at) DO NOTHING
  RETURNING * INTO run_rec;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('decision', 'duplicate');
  END IF;

  -- Verify creator still holds writable authority on the workspace.
  SELECT * INTO auth_rec FROM app.authority(s.created_by, s.workspace_id);
  IF NOT FOUND OR NOT auth_rec.writable OR auth_rec.org <> s.organization_id OR auth_rec.customer <> s.customer_id THEN
    UPDATE jobs.automation_run SET status = 'failed', reason = 'permission', finished_at = at_ms WHERE id = run_rec.id;
    RETURN jsonb_build_object('decision', 'failed', 'runId', run_rec.id, 'reason', 'permission');
  END IF;

  -- Enforce quota for Site Audit (5 per website per month, 30 per cloud account per month).
  IF s.tool_kind = 'audit' THEN
    SELECT * INTO q FROM jobs._audit_quota_counts(s.workspace_id, s.organization_id, month_start, month_end, run_rec.id);
    IF q.site_used >= 5 THEN
      UPDATE jobs.automation_run SET status = 'blocked_quota', reason = 'site_quota_exceeded', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
      RETURN jsonb_build_object('decision', 'blocked_quota', 'runId', run_rec.id, 'reason', 'site_quota_exceeded', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
    END IF;
    IF q.account_used >= 30 THEN
      UPDATE jobs.automation_run SET status = 'blocked_quota', reason = 'account_quota_exceeded', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
      RETURN jsonb_build_object('decision', 'blocked_quota', 'runId', run_rec.id, 'reason', 'account_quota_exceeded', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
    END IF;

    IF w.offline THEN
      UPDATE jobs.automation_run SET status = 'failed', reason = 'offline_workspace', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
      RETURN jsonb_build_object('decision', 'failed', 'runId', run_rec.id, 'reason', 'offline_workspace', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
    END IF;

    SELECT * INTO b FROM billing.wallet WHERE organization_id = s.organization_id FOR UPDATE;
    crawl_mode := CASE WHEN w.origin IS NULL THEN 'sample' ELSE 'http' END;
    page_lim := least(100, greatest(1, coalesce((s.scope->>'maxPages')::integer, 25)));
    op_price := CASE WHEN w.origin LIKE 'https://%' THEN 0 ELSE b.price END;
    op_input := jsonb_build_object('mode', crawl_mode, 'pageLimit', page_lim);

    IF b.balance - b.reserved < op_price THEN
      UPDATE jobs.automation_run SET status = 'blocked_budget', reason = 'insufficient_balance', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
      RETURN jsonb_build_object('decision', 'blocked_budget', 'runId', run_rec.id, 'reason', 'insufficient_balance', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
    END IF;

    op_id := gen_random_uuid();
    res_id := gen_random_uuid();

    PERFORM set_config('cf.actor', s.created_by, true),
            set_config('cf.org', s.organization_id::text, true),
            set_config('cf.site', s.workspace_id::text, true);

    BEGIN
      INSERT INTO jobs.operation(
        id, organization_id, workspace_id, customer_id, actor, input, created_at, status,
        result_id, price, price_version, access_revision, automation_schedule_id, scheduled_at
      ) VALUES (
        op_id, s.organization_id, s.workspace_id, s.customer_id, s.created_by, op_input, at_ms, 'queued',
        res_id, op_price, b.price_version, auth_rec.stamp, s.id, slot_ms
      );

      INSERT INTO jobs.request(organization_id, actor, command, key, hash, operation_id, rejected)
      VALUES (
        s.organization_id, 'user:' || s.created_by, 'audit.start', op_id,
        encode(sha256(convert_to(jsonb_build_array(s.id, slot_ms, op_id)::text, 'UTF8')), 'hex'),
        op_id, false
      );

      FOR bud IN SELECT * FROM billing.applies(s.workspace_id, s.organization_id, s.customer_id, s.created_by) LOOP
        time_key := CASE bud.period WHEN 'daily' THEN (at_ms / 86400000)::text ELSE bud.period END;
        unit_amt := CASE bud.unit WHEN 'cents' THEN op_price WHEN 'pages' THEN page_lim ELSE 1 END;
        INSERT INTO billing.counter(budget, "window") VALUES (bud.id, time_key) ON CONFLICT DO NOTHING;
        UPDATE billing.counter SET reserved = reserved + unit_amt
        WHERE budget = bud.id AND "window" = time_key AND bud.maximum - consumed - reserved >= unit_amt;
        IF NOT FOUND THEN RAISE serialization_failure; END IF;
        INSERT INTO billing.hold(workspace_id, operation_id, budget, "window", amount)
        VALUES (s.workspace_id, op_id, bud.id, time_key, unit_amt);
      END LOOP;

      IF op_price > 0 THEN
        IF NOT billing.wallet_reserve(s.organization_id, 'audit', op_id, s.created_by, op_price, op_price, b.price_version, at_ms) THEN
          RAISE check_violation;
        END IF;
      END IF;

      INSERT INTO billing.journal(workspace_id, operation_id, entry, amount, created_at)
      VALUES (s.workspace_id, op_id, 'reserve', op_price, at_ms);
    EXCEPTION
      WHEN serialization_failure THEN
        UPDATE jobs.automation_run SET status = 'blocked_quota', reason = 'budget_counter_exceeded', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
        RETURN jsonb_build_object('decision', 'blocked_quota', 'runId', run_rec.id, 'reason', 'budget_counter_exceeded', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
      WHEN check_violation THEN
        UPDATE jobs.automation_run SET status = 'blocked_budget', reason = 'insufficient_balance', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
        RETURN jsonb_build_object('decision', 'blocked_budget', 'runId', run_rec.id, 'reason', 'insufficient_balance', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
    END;

    UPDATE jobs.automation_run
    SET status = 'started', operation_id = op_id, cost_cents = op_price
    WHERE id = run_rec.id;

    RETURN jsonb_build_object(
      'decision', 'admit_audit',
      'runId', run_rec.id,
      'operationId', op_id,
      'workspaceId', s.workspace_id,
      'organizationId', s.organization_id,
      'scheduleName', s.name,
      'accepted', jsonb_build_object(
        'operationId', op_id,
        'statusPath', '/api/v1/workspaces/' || s.workspace_id || '/operations/' || op_id
      )
    );
  END IF;

  -- Paid tools (tracking / etc.): enforce per-run cap, monthly cap, and wallet balance BEFORE admitting.
  SELECT coalesce(sum(coalesce(r.cost_cents, 0))::integer, 0) INTO month_spent
  FROM jobs.automation_run r
  WHERE r.schedule_id = s.id AND r.id <> run_rec.id
    AND r.slot_at >= month_start AND r.slot_at < month_end
    AND r.status IN ('started','completed');

  IF s.cap_per_run_cents IS NOT NULL AND actual_cost > s.cap_per_run_cents THEN
    UPDATE jobs.automation_run SET status = 'blocked_budget', reason = 'run_cap_exceeded', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
    RETURN jsonb_build_object('decision', 'blocked_budget', 'runId', run_rec.id, 'reason', 'run_cap_exceeded', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
  END IF;

  IF s.cap_per_month_cents IS NOT NULL AND month_spent + actual_cost > s.cap_per_month_cents THEN
    UPDATE jobs.automation_run SET status = 'blocked_budget', reason = 'month_cap_exceeded', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
    RETURN jsonb_build_object('decision', 'blocked_budget', 'runId', run_rec.id, 'reason', 'month_cap_exceeded', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
  END IF;

  IF s.tool_kind = 'tracking' AND tracking_plan IS NOT NULL THEN
    k_quote := tracking_plan->'quote';
    oid := (k_quote->>'id')::uuid;
    eff_cents := greatest(0, coalesce((k_quote->>'maximumCents')::integer, actual_cost));

    IF s.cap_per_run_cents IS NOT NULL AND eff_cents > s.cap_per_run_cents THEN
      UPDATE jobs.automation_run SET status = 'blocked_budget', reason = 'run_cap_exceeded', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
      RETURN jsonb_build_object('decision', 'blocked_budget', 'runId', run_rec.id, 'reason', 'run_cap_exceeded', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
    END IF;
    IF s.cap_per_month_cents IS NOT NULL AND month_spent + eff_cents > s.cap_per_month_cents THEN
      UPDATE jobs.automation_run SET status = 'blocked_budget', reason = 'month_cap_exceeded', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
      RETURN jsonb_build_object('decision', 'blocked_budget', 'runId', run_rec.id, 'reason', 'month_cap_exceeded', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
    END IF;

    SELECT * INTO b FROM billing.wallet WHERE organization_id = s.organization_id FOR UPDATE;
    IF b.balance - b.reserved < eff_cents THEN
      UPDATE jobs.automation_run SET status = 'blocked_budget', reason = 'insufficient_balance', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
      RETURN jsonb_build_object('decision', 'blocked_budget', 'runId', run_rec.id, 'reason', 'insufficient_balance', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
    END IF;

    PERFORM set_config('cf.actor', s.created_by, true),
            set_config('cf.org', s.organization_id::text, true),
            set_config('cf.site', s.workspace_id::text, true);

    INSERT INTO jobs.keyword_order(
      id, workspace_id, organization_id, customer_id, epoch, actor,
      access_stamp, modules_stamp, scope_key, plan, state, price, price_version, exposure,
      created_at, expires_at, automation_schedule_id, scheduled_at
    ) VALUES (
      oid, s.workspace_id, s.organization_id, s.customer_id, s.epoch, s.created_by,
      auth_rec.stamp, app.module_stamp(s.organization_id), tracking_plan->>'scope',
      tracking_plan, 'quoted', eff_cents, (k_quote->>'priceVersion')::integer,
      (tracking_plan->>'exposureCents')::integer,
      at_ms, (k_quote->>'expiresAt')::bigint, s.id, slot_ms
    ) RETURNING * INTO kj;

    INSERT INTO jobs.request(organization_id, actor, command, key, hash)
    VALUES (
      s.organization_id, 'user:' || s.created_by, 'keyword.order', oid,
      encode(sha256(convert_to(jsonb_build_array(s.id, slot_ms, oid)::text, 'UTF8')), 'hex')
    );

    k_decision := jobs.reserve_keywords(kj, oid, true, at_ms);
    IF k_decision <> 'queued' THEN
      DELETE FROM jobs.request WHERE organization_id = s.organization_id
        AND actor = 'user:' || s.created_by AND command = 'keyword.order' AND key = oid AND operation_id IS NULL;
      DELETE FROM jobs.keyword_order WHERE id = oid AND state = 'quoted';
      UPDATE jobs.automation_run SET
        status = CASE WHEN k_decision = 'denied' THEN 'blocked_budget' ELSE 'failed' END,
        reason = k_decision, cost_cents = 0, finished_at = at_ms
      WHERE id = run_rec.id;
      RETURN jsonb_build_object(
        'decision', CASE WHEN k_decision = 'denied' THEN 'blocked_budget' ELSE 'failed' END,
        'runId', run_rec.id, 'reason', k_decision, 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name
      );
    END IF;

    UPDATE jobs.automation_run
    SET status = 'started', keyword_order_id = oid, cost_cents = eff_cents
    WHERE id = run_rec.id;

    RETURN jsonb_build_object(
      'decision', 'admit_tracking',
      'runId', run_rec.id,
      'delivery', jsonb_build_object('v', 1, 'id', oid, 'workspaceId', s.workspace_id, 'organizationId', s.organization_id),
      'workspaceId', s.workspace_id,
      'organizationId', s.organization_id,
      'scheduleName', s.name
    );
  END IF;

  -- Remaining tools without live background runner mark started cleanly so UI reflects execution.
  SELECT * INTO b FROM billing.wallet WHERE organization_id = s.organization_id FOR UPDATE;
  IF b.balance - b.reserved < actual_cost THEN
    UPDATE jobs.automation_run SET status = 'blocked_budget', reason = 'insufficient_balance', cost_cents = 0, finished_at = at_ms WHERE id = run_rec.id;
    RETURN jsonb_build_object('decision', 'blocked_budget', 'runId', run_rec.id, 'reason', 'insufficient_balance', 'workspaceId', s.workspace_id, 'organizationId', s.organization_id, 'scheduleName', s.name);
  END IF;

  UPDATE jobs.automation_run SET status = 'completed', cost_cents = actual_cost, finished_at = at_ms WHERE id = run_rec.id;
  RETURN jsonb_build_object(
    'decision', 'completed',
    'runId', run_rec.id,
    'workspaceId', s.workspace_id,
    'organizationId', s.organization_id,
    'scheduleName', s.name,
    'costCents', actual_cost
  );
END $$;
REVOKE ALL ON FUNCTION jobs.claim_automation_slot(uuid,bigint,bigint,bigint,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.claim_automation_slot(uuid,bigint,bigint,bigint,integer,jsonb) TO cf_worker, cf_app;

CREATE FUNCTION jobs.advance_automation_schedule(sid uuid, next_run bigint, last_run bigint, last_res jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE at_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000); w uuid;
BEGIN
  IF session_user = 'cf_worker' THEN
    IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  ELSIF session_user = 'cf_app' THEN
    IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.config('action') <> 'start' THEN
      RAISE insufficient_privilege;
    END IF;
    SELECT workspace_id INTO w FROM jobs.automation_schedule WHERE id = sid AND organization_id = app.config('org')::uuid;
    IF NOT FOUND OR app.permits(w, true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  ELSE
    RAISE insufficient_privilege;
  END IF;

  UPDATE jobs.automation_schedule SET
    next_run_at = next_run,
    last_run_at = coalesce(last_run, last_run_at),
    last_result = coalesce(last_res, last_result),
    updated_at = at_ms
  WHERE id = sid
  RETURNING workspace_id INTO w;

  IF w IS NOT NULL THEN
    UPDATE app.workspace SET revision = revision + 1 WHERE id = w;
    PERFORM pg_notify('cf_changes', '');
  END IF;
END $$;
REVOKE ALL ON FUNCTION jobs.advance_automation_schedule(uuid,bigint,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.advance_automation_schedule(uuid,bigint,bigint,jsonb) TO cf_worker, cf_app;

CREATE FUNCTION jobs.complete_automation_runs(at_ms bigint, month_start bigint, month_end bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  r jobs.automation_run;
  s jobs.automation_schedule;
  o jobs.operation;
  k jobs.keyword_order;
  next_status text;
  fin_at bigint;
  final_cost integer;
  fail_reason text;
  res_summary jsonb;
  month_spent integer;
  avail_cents integer;
  out_items jsonb := '[]'::jsonb;
  rules_json jsonb;
BEGIN
  IF session_user <> 'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;

  FOR r IN
    SELECT * FROM jobs.automation_run WHERE status = 'started'
    ORDER BY created_at ASC LIMIT 50 FOR UPDATE SKIP LOCKED
  LOOP
    SELECT * INTO s FROM jobs.automation_schedule WHERE id = r.schedule_id;
    IF NOT FOUND THEN CONTINUE; END IF;

    next_status := NULL;
    fin_at := at_ms;
    final_cost := r.cost_cents;
    fail_reason := NULL;
    res_summary := NULL;

    IF r.operation_id IS NOT NULL THEN
      SELECT * INTO o FROM jobs.operation WHERE id = r.operation_id;
      IF FOUND AND o.status IN ('completed','failed','blocked','unresolved','cancelled') THEN
        next_status := CASE WHEN o.status = 'completed' THEN 'completed' ELSE 'failed' END;
        fin_at := coalesce(
          (SELECT max(jnl.created_at) FROM billing.journal jnl WHERE jnl.operation_id = o.id AND jnl.entry IN ('capture','release')),
          at_ms
        );
        final_cost := coalesce((SELECT c.amount FROM billing.journal c WHERE c.operation_id = o.id AND c.entry = 'capture' LIMIT 1), 0);
        fail_reason := o.reason;
        res_summary := coalesce((
          SELECT jsonb_build_object(
            'auditId', a.id,
            'pagesChecked', a.pages_checked,
            'findingCount', a.finding_count,
            'warningCount', a.warning_count
          ) FROM data.audit a WHERE a.operation_id = o.id AND a.workspace_id = r.workspace_id LIMIT 1
        ), '{}'::jsonb);
      END IF;
    ELSIF r.keyword_order_id IS NOT NULL THEN
      SELECT * INTO k FROM jobs.keyword_order WHERE id = r.keyword_order_id;
      IF FOUND AND k.state IN ('completed','partial','blocked','failed','unresolved') THEN
        next_status := CASE WHEN k.state IN ('completed','partial') THEN 'completed' ELSE 'failed' END;
        fin_at := coalesce(k.settled_at, at_ms);
        final_cost := coalesce(k.charged, k.price, 0);
        fail_reason := CASE WHEN k.state NOT IN ('completed','partial') THEN k.state ELSE NULL END;
        res_summary := jsonb_build_object('delivered', k.delivered, 'priceCents', final_cost);
      END IF;
    END IF;

    IF next_status IS NOT NULL THEN
      UPDATE jobs.automation_run SET
        status = next_status,
        cost_cents = coalesce(final_cost, cost_cents),
        reason = fail_reason,
        summary = res_summary,
        finished_at = fin_at
      WHERE id = r.id;

      UPDATE jobs.automation_schedule SET
        last_run_at = coalesce(last_run_at, fin_at),
        last_result = jsonb_build_object(
          'runId', r.id,
          'status', next_status,
          'operationId', r.operation_id,
          'keywordOrderId', r.keyword_order_id,
          'costCents', final_cost,
          'reason', fail_reason
        ),
        updated_at = at_ms
      WHERE id = s.id;

      SELECT coalesce(sum(coalesce(x.cost_cents, 0))::integer, 0) INTO month_spent
      FROM jobs.automation_run x WHERE x.schedule_id = s.id
        AND x.slot_at >= month_start AND x.slot_at < month_end
        AND x.status IN ('started','completed');

      SELECT (w.balance - w.reserved)::integer INTO avail_cents
      FROM billing.wallet w WHERE w.organization_id = s.organization_id;

      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', rl.id, 'event', rl.event, 'enabled', rl.enabled, 'threshold', rl.threshold,
        'channels', to_jsonb(rl.channels), 'recipients', to_jsonb(rl.recipients), 'bundling', rl.bundling
      )), '[]'::jsonb) INTO rules_json
      FROM app.automation_rule rl WHERE rl.schedule_id = s.id AND rl.enabled;

      out_items := out_items || jsonb_build_array(jsonb_build_object(
        'runId', r.id,
        'scheduleId', s.id,
        'scheduleName', s.name,
        'workspaceId', s.workspace_id,
        'organizationId', s.organization_id,
        'toolKind', s.tool_kind,
        'createdBy', s.created_by,
        'status', next_status,
        'costCents', final_cost,
        'reason', fail_reason,
        'summary', res_summary,
        'monthSpentCents', month_spent,
        'capPerMonthCents', s.cap_per_month_cents,
        'availableCents', avail_cents,
        'rules', rules_json
      ));
      UPDATE app.workspace SET revision = revision + 1 WHERE id = s.workspace_id;
      PERFORM pg_notify('cf_changes', '');
    END IF;
  END LOOP;

  RETURN out_items;
END $$;
REVOKE ALL ON FUNCTION jobs.complete_automation_runs(bigint,bigint,bigint) FROM PUBLIC, cf_app;
GRANT EXECUTE ON FUNCTION jobs.complete_automation_runs(bigint,bigint,bigint) TO cf_worker;

-- Worker schedule notification lookup & delivery persistence
CREATE FUNCTION app.schedule_notification_context(sid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE w uuid;
BEGIN
  IF session_user = 'cf_worker' THEN
    IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  ELSIF session_user = 'cf_app' THEN
    IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.config('action') NOT IN ('read','start') THEN
      RAISE insufficient_privilege;
    END IF;
    SELECT workspace_id INTO w FROM jobs.automation_schedule WHERE id = sid AND organization_id = app.config('org')::uuid;
    IF NOT FOUND OR app.permits(w, false) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  ELSE
    RAISE insufficient_privilege;
  END IF;
  RETURN (
    SELECT jsonb_build_object(
      'scheduleId', s.id,
      'scheduleName', s.name,
      'workspaceId', s.workspace_id,
      'organizationId', s.organization_id,
      'domain', aw.domain,
      'toolKind', s.tool_kind,
      'createdBy', s.created_by,
      'rules', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id', rl.id, 'event', rl.event, 'enabled', rl.enabled, 'threshold', rl.threshold,
          'channels', to_jsonb(rl.channels), 'recipients', to_jsonb(rl.recipients), 'bundling', rl.bundling
        )) FROM app.automation_rule rl WHERE rl.schedule_id = s.id AND rl.enabled
      ), '[]'::jsonb),
      'memberEmails', coalesce((
        SELECT jsonb_object_agg(u.id, u.email)
        FROM app.membership m JOIN auth."user" u ON u.id = m.user_id
        WHERE m.organization_id = s.organization_id AND m.active
      ), '{}'::jsonb)
    )
    FROM jobs.automation_schedule s
    JOIN app.workspace aw ON aw.id = s.workspace_id
    WHERE s.id = sid
  );
END $$;
REVOKE ALL ON FUNCTION app.schedule_notification_context(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.schedule_notification_context(uuid) TO cf_worker, cf_app;

CREATE FUNCTION app.record_automation_notification(
  w uuid, org uuid, sid uuid, rid uuid, recipient text, ev text, title_text text, msg_text text,
  detail_json jsonb, in_app boolean, email_sent boolean, digest_status text, digest_due bigint
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE nid uuid; at_ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
BEGIN
  IF session_user = 'cf_worker' THEN
    IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  ELSIF session_user = 'cf_app' THEN
    IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
      OR app.config('action') <> 'start' OR app.permits(w, true) IS NOT TRUE
    THEN RAISE insufficient_privilege; END IF;
  ELSE
    RAISE insufficient_privilege;
  END IF;

  INSERT INTO app.automation_notification(
    workspace_id, organization_id, schedule_id, rule_id, recipient_user_id, event,
    title, message, detail, delivered_in_app, delivered_email, email_digest_status, email_digest_due_at, created_at
  ) VALUES (
    w, org, sid, rid, recipient, ev,
    left(title_text, 200), left(msg_text, 2000), detail_json, in_app, email_sent, digest_status, digest_due, at_ms
  ) RETURNING id INTO nid;
  UPDATE app.workspace SET revision = revision + 1 WHERE id = w;
  PERFORM pg_notify('cf_changes', '');
  RETURN nid;
END $$;
REVOKE ALL ON FUNCTION app.record_automation_notification(uuid,uuid,uuid,uuid,text,text,text,text,jsonb,boolean,boolean,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_automation_notification(uuid,uuid,uuid,uuid,text,text,text,text,jsonb,boolean,boolean,text,bigint) TO cf_worker, cf_app;

CREATE FUNCTION app.pending_automation_digests(at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user <> 'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', n.id,
      'workspaceId', n.workspace_id,
      'organizationId', n.organization_id,
      'domain', w.domain,
      'recipientUserId', n.recipient_user_id,
      'recipientEmail', u.email,
      'scheduleId', n.schedule_id,
      'scheduleName', s.name,
      'event', n.event,
      'title', n.title,
      'message', n.message,
      'createdAt', n.created_at
    ) ORDER BY n.created_at ASC, n.id ASC)
    FROM app.automation_notification n
    JOIN jobs.automation_schedule s ON s.id = n.schedule_id
    JOIN app.workspace w ON w.id = n.workspace_id
    JOIN auth."user" u ON u.id = n.recipient_user_id
    WHERE n.email_digest_status = 'pending' AND n.email_digest_due_at <= at_ms
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION app.pending_automation_digests(bigint) FROM PUBLIC, cf_app;
GRANT EXECUTE ON FUNCTION app.pending_automation_digests(bigint) TO cf_worker;

CREATE FUNCTION app.mark_automation_digest_sent(ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user <> 'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  UPDATE app.automation_notification
  SET email_digest_status = 'sent', delivered_email = true
  WHERE id = ANY(ids) AND email_digest_status = 'pending';
END $$;
REVOKE ALL ON FUNCTION app.mark_automation_digest_sent(uuid[]) FROM PUBLIC, cf_app;
GRANT EXECUTE ON FUNCTION app.mark_automation_digest_sent(uuid[]) TO cf_worker;

CREATE FUNCTION jobs.automation_tracking_keywords(w uuid, filter_kind text, tag_name text, keyword_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF session_user = 'cf_worker' THEN
    IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  ELSIF session_user = 'cf_app' THEN
    IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
      OR app.config('action') NOT IN ('read','start') OR app.permits(w, false) IS NOT TRUE
    THEN RAISE insufficient_privilege; END IF;
  ELSE
    RAISE insufficient_privilege;
  END IF;

  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', k.id,
      'phrase', k.phrase,
      'market', k.market,
      'language', k.language,
      'device', k.device,
      'engine', k.engine,
      'location', nullif(k.location, ''),
      'topic', k.topic,
      'targetPage', k.target_page,
      'priority', k.priority,
      'lists', coalesce(to_jsonb(k.lists), '[]'::jsonb),
      'source', k.source,
      'adoptedAt', k.adopted_at,
      'tracked', k.tracked,
      'createdAt', k.created_at,
      'updatedAt', k.updated_at,
      'version', k.version
    ) ORDER BY k.created_at ASC, k.id ASC)
    FROM (
      SELECT * FROM data.keyword
      WHERE workspace_id = w AND tracked AND location = ''
        AND (filter_kind <> 'starred' OR priority = 'high' OR 'important' = ANY(lists))
        AND (filter_kind <> 'tag' OR (coalesce(tag_name, '') <> '' AND (tag_name = ANY(lists) OR topic = tag_name)))
        AND (filter_kind <> 'selected' OR id = ANY(coalesce(keyword_ids, ARRAY[]::uuid[])))
      ORDER BY created_at ASC, id ASC
      LIMIT 100
    ) k
  ), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION jobs.automation_tracking_keywords(uuid,text,text,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.automation_tracking_keywords(uuid,text,text,uuid[]) TO cf_worker, cf_app;
