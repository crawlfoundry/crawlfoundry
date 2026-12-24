-- 1. Shared schedules after a restore. The new epoch used to leave them active and never due,
-- and no command could renew them. Now they wait paused, so nothing is bought on its own.
CREATE FUNCTION jobs.pause_restored_schedules() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.automation_schedule SET state='paused',next_run_at=NULL,
   updated_at=floor(extract(epoch FROM clock_timestamp())*1000)
 WHERE epoch<>NEW.epoch AND (state='active' OR next_run_at IS NOT NULL);
 RETURN NEW;
END $$;
CREATE TRIGGER pause_restored_schedules AFTER UPDATE OF epoch ON app.installation
 FOR EACH ROW WHEN (OLD.epoch<>NEW.epoch) EXECUTE FUNCTION jobs.pause_restored_schedules();

-- Installations restored earlier, or from a backup taken before this trigger existed.
UPDATE jobs.automation_schedule s SET state='paused',next_run_at=NULL,
  updated_at=floor(extract(epoch FROM clock_timestamp())*1000)
FROM app.installation i WHERE s.epoch<>i.epoch AND (s.state='active' OR s.next_run_at IS NOT NULL);

-- Saving as active or resuming is the new consent. Whoever gives it becomes the author, because
-- the former one may have no access to the restored installation. The commands raise "consent".
CREATE FUNCTION jobs.renew_restored_schedule() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.epoch=app.config('epoch')::uuid THEN RETURN NEW; END IF;
 IF session_user<>'cf_app' THEN RAISE insufficient_privilege; END IF;
 SELECT p.stamp INTO NEW.access_stamp FROM app.authority(app.config('actor'),NEW.workspace_id) p
 WHERE p.writable AND (p.org,p.customer)=(NEW.organization_id,NEW.customer_id);
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 NEW.created_by:=app.config('actor');
 NEW.modules_stamp:=app.module_stamp(NEW.organization_id);
 NEW.epoch:=app.config('epoch')::uuid;
 RETURN NEW;
END $$;
CREATE TRIGGER renew_restored_schedule BEFORE UPDATE OF state ON jobs.automation_schedule
 FOR EACH ROW WHEN (NEW.state='active' AND NEW.consent<>OLD.consent)
 EXECUTE FUNCTION jobs.renew_restored_schedule();

-- 2. backlink_schedules.sql text. A pause, a lower limit, a withdrawn allowance, another author
-- or a deletion stops an order only until it is sent. Afterwards the paid list is stored while
-- its buyer keeps the same access and the module is on.
CREATE OR REPLACE FUNCTION jobs.link_schedule_allows(j jobs.market_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF j.sent_at IS NULL THEN
   PERFORM FROM jobs.automation_run r JOIN jobs.automation_schedule s ON s.id=r.schedule_id
   WHERE r.market_order_id=j.id AND r.status='started'
     AND (r.workspace_id,r.organization_id)=(j.workspace_id,j.organization_id)
     AND (s.workspace_id,s.organization_id,s.customer_id,s.epoch)=(j.workspace_id,j.organization_id,j.customer_id,j.epoch)
     AND (s.created_by,s.access_stamp,s.modules_stamp)=(j.actor,j.access_stamp,j.modules_stamp)
     AND s.tool_kind='links' AND s.state='active' AND j.price<=s.cap_per_run_cents
   FOR SHARE OF s;
   IF NOT FOUND OR jobs.automation_buyer(j.actor,j.workspace_id) IS NOT TRUE
     OR EXISTS(SELECT FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) b
       WHERE b.unit='cents' AND b.maximum<j.price)
   THEN RETURN false; END IF;
 END IF;
 RETURN EXISTS(
   SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
     AND p.customer=j.customer_id AND p.writable AND p.stamp=j.access_stamp AND i.enabled
     AND j.modules_stamp=app.module_stamp(p.org) AND NOT 'backlinks'=ANY(i.disabled_modules||o.disabled_modules));
END $$;

-- 3. An unclear order counts in full. Once a person has reviewed it, its run and the month of
-- its schedule count what was charged, as review_tracking_cost does for rankings.
CREATE FUNCTION jobs.review_link_cost() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE cents integer:=billing.market_cost(NEW);
BEGIN
 UPDATE jobs.automation_run SET cost_cents=cents,summary=jsonb_set(summary,'{priceCents}',to_jsonb(cents))
 WHERE market_order_id=NEW.id AND status='failed' AND cost_cents<>cents;
 RETURN NEW;
END $$;
CREATE TRIGGER review_link_cost AFTER UPDATE OF state,receipt ON jobs.market_order
 FOR EACH ROW WHEN (OLD.state='unresolved') EXECUTE FUNCTION jobs.review_link_cost();
REVOKE ALL ON FUNCTION jobs.pause_restored_schedules(),jobs.renew_restored_schedule(),
 jobs.review_link_cost() FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- 4. A digest closed without mail settings was never mailed. The default keeps older code working.
DROP FUNCTION app.mark_automation_digest_sent(uuid[]);
CREATE FUNCTION app.mark_automation_digest_sent(ids uuid[],mailed boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE app.automation_notification SET email_digest_status='sent',delivered_email=mailed
 WHERE id=ANY(ids) AND email_digest_status='pending';
END $$;
REVOKE ALL ON FUNCTION app.mark_automation_digest_sent(uuid[],boolean) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION app.mark_automation_digest_sent(uuid[],boolean) TO cf_worker;
