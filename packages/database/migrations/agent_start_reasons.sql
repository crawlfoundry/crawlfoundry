-- The profile remains the final authority. Only disclose reasons to a team member.
ALTER TABLE jobs.agent_start ADD COLUMN start_reason text
 CONSTRAINT agent_start_reason CHECK (start_reason IN ('no_agent','no_match','model_missing','model_blocked','too_expensive','device_never','device_silent','device_signed_out','device_outdated','device_blocked','device_preview','device_error','device_unsuited','paused','agent_budget','nothing_to_do','review','deferred','task_removed','preview_outdated','preview_expired','repository_changed','off','changed','stopped','budget_exhausted','time_limit','module_disabled','start_forbidden','costs_forbidden','archived','operator_not_owner','storage_changed','no_model','connect_balance','wallet_balance','site_cap','organization_limit','spending','approver','installation_disabled','installation_paused','key_missing','key_untested','provider_access','provider_balance','provider_limit','key_limit','operator_only','wallet_in_use','rate_missing','limit_missing','settings_invalid','model_price_changed','service_never','service_silent','service_key','computer_disabled','not_bound','not_paired','pairing_expired','payer','acceptance_unknown','catalog_missing','provider_busy','model_unavailable','service_busy','waiting','device_loading','device_limit','own_computer','cloud_unreleased','connect_unreleased','relay_unavailable','agent_reserved','busy','refused','unavailable'));

CREATE FUNCTION jobs.agent_key_blocks(team uuid, who text) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE p app.provider_setting; i app.installation; blocks text[]; site_id uuid;
BEGIN
 SELECT * INTO i FROM app.installation;
 SELECT * INTO p FROM app.provider_setting WHERE kind='openrouter';
 SELECT x.site INTO site_id FROM app.authority(who) x WHERE x.org=team AND x.writable LIMIT 1;
 blocks:=array_remove(ARRAY[
   CASE WHEN NOT app.ready() OR NOT i.enabled OR i.paused THEN 'installation_paused' END,
   CASE WHEN p.sealed IS NULL THEN 'key_missing'
        WHEN p.test_outcome IS DISTINCT FROM 'ok' THEN CASE p.setup_result
          WHEN 'balance' THEN 'provider_balance' WHEN 'invalid_key' THEN 'provider_access'
          WHEN 'key_limit' THEN 'provider_limit' ELSE 'key_untested' END END,
   CASE WHEN NOT EXISTS(SELECT FROM app.membership m WHERE m.user_id=i.operator_id AND m.organization_id=team
     AND m.active AND m.role='owner' AND m.scope='all') THEN 'operator_not_owner' END,
   CASE WHEN i.operator_id IS DISTINCT FROM who THEN 'operator_only' END,
   CASE WHEN NOT billing.test_profile() AND (NOT EXISTS(SELECT FROM billing.wallet l WHERE l.organization_id=team
     AND l.price_version=1 AND l.price=0 AND l.balance=0 AND l.reserved=0)
     OR EXISTS(SELECT FROM billing.ledger_event WHERE organization_id=team)) THEN 'wallet_in_use' END,
   CASE WHEN p.sealed IS NOT NULL AND coalesce((p.settings->>'eurPerUsd')::numeric,0)<=0 THEN 'rate_missing' END,
   CASE WHEN p.sealed IS NOT NULL AND coalesce((p.settings->>'monthlyLimitCents')::integer,0)<=0 THEN 'limit_missing'
        WHEN p.test_outcome='ok' AND app.agent_provider_ready(p) IS NOT TRUE THEN 'key_limit' END,
   CASE WHEN p.sealed IS NOT NULL AND jsonb_typeof(p.settings->'models') IS DISTINCT FROM 'array' THEN 'settings_invalid' END,
   CASE WHEN site_id IS NULL THEN 'start_forbidden' END,
   CASE WHEN jobs.schedule_allowance(team,who,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)=0 THEN 'spending' END,
   CASE WHEN NOT billing.test_profile() AND NOT EXISTS(SELECT FROM app.agent_model_catalog
     WHERE jsonb_array_length(value->'models')>0) THEN 'catalog_missing' END],NULL);
 IF cardinality(blocks)=0 AND NOT billing.test_profile() AND jobs.platform_environment(team) AND jobs.agent_profile(site_id) IS NULL
 THEN RETURN ARRAY['settings_invalid']; END IF;
 RETURN blocks;
END $$;

CREATE FUNCTION jobs.agent_access_reason(team uuid,w uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN NOT app.ready() OR NOT i.enabled OR i.paused THEN 'installation_paused'
   WHEN NOT 'agents'=ANY(app.features()) OR 'agents'=ANY(i.disabled_modules) THEN 'installation_disabled'
   WHEN NOT app.agents_enabled(team) THEN 'module_disabled'
   WHEN w IS NOT NULL AND app.closure_state(w)='archived' THEN 'archived'
   WHEN NOT app.agent_costs(team,x.actor) THEN 'costs_forbidden'
   WHEN NOT EXISTS(SELECT FROM app.authority(x.actor,w) a WHERE a.org=team AND a.writable) THEN 'start_forbidden'
 END FROM app.identity() x CROSS JOIN app.installation i WHERE x.granted_site IS NULL
$$;

-- Never diagnose a foreign website. No team data is read through a disabled module.
CREATE FUNCTION app.agent_access_reason(team uuid,w uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.org_info(team) IS NULL OR (w IS NOT NULL AND NOT EXISTS(SELECT FROM app.sites(w) WHERE org=team))
 THEN RAISE insufficient_privilege; END IF;
 RETURN jobs.agent_access_reason(team,w);
END $$;
REVOKE ALL ON FUNCTION jobs.agent_key_blocks(uuid,text),jobs.agent_access_reason(uuid,uuid),
 app.agent_access_reason(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION app.agent_access_reason(uuid,uuid) TO cf_app;

-- Same module and cost guards as the offer. Keep the two budgets separate.
CREATE FUNCTION data.agent_start_room(w uuid, target uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=data.agent_team(w,false); stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR NOT app.agent_costs(team,app.config('actor')) THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object(
   'site',CASE WHEN c.monthly_cents IS NOT NULL THEN greatest(0,c.monthly_cents-jobs.site_used(w,stamp)) END,
   'reserved',EXISTS(SELECT FROM jobs.agent_run r WHERE r.agent_id=a.id AND r.organization_id=team
     AND r.created_at>=app.utc_month_start(stamp) AND r.charged_cents IS NULL AND r.maximum_cents>0))
   FROM app.agent a LEFT JOIN app.agent_site_cap c ON c.workspace_id=w AND c.organization_id=team
   WHERE a.id=target AND a.organization_id=team AND (a.workspace_id IS NULL OR a.workspace_id=w));
END $$;
REVOKE ALL ON FUNCTION data.agent_start_room(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION data.agent_start_room(uuid,uuid) TO cf_app;

-- Read the original target even after admission. Cancelled requests need a new quote.
CREATE FUNCTION data.task_start_replay(w uuid,task uuid,cap integer,idem uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid:=data.agent_team(w,false); prior jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
   OR jobs.agent_access_reason(team,w) IS NOT NULL THEN RAISE insufficient_privilege; END IF;
 prior:=jobs.replay(team,'user:'||app.config('actor'),'task.start',idem,jsonb_build_array(w,task,cap));
 IF prior->>'state'<>'same' THEN RETURN NULL; END IF;
 RETURN (SELECT jsonb_build_object('agentId',k.target_agent,'wakeId',k.id,'waiting',k.state='open')
   FROM jobs.task_wake k WHERE k.id=(prior->>'operation')::uuid AND k.organization_id=team
     AND k.workspace_id=w AND k.package_id=task AND k.target_agent IS NOT NULL
     AND (k.state<>'cancelled' OR k.run_id IS NOT NULL));
END $$;
REVOKE ALL ON FUNCTION data.task_start_replay(uuid,uuid,integer,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.task_start_replay(uuid,uuid,integer,uuid) TO cf_app;

-- Only an unclaimed request can be closed. The admission path locks this same row.
CREATE FUNCTION jobs.agent_expiry(k jobs.task_wake) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT (terms->>'expiresAt')::bigint FROM billing.agent_direct WHERE wake_id=k.id),
   (SELECT (terms->>'expiresAt')::bigint FROM billing.agent_connect WHERE wake_id=k.id),
   (SELECT expires_at FROM billing.agent_instruction WHERE wake_id=k.id),
   CASE WHEN k.reason='user_start_now' THEN k.requested_at+300000 END)
$$;
-- Stops, changed approvals and source changes also cancel requests outside the worker.
CREATE FUNCTION jobs.cancelled_start_reason() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.start_reason:=CASE
   WHEN jobs.agent_expiry(OLD)<=NEW.finished_at THEN 'preview_expired'
   WHEN EXISTS(SELECT FROM app.agent a WHERE a.id=OLD.target_agent AND a.organization_id=OLD.organization_id
     AND a.state='paused' AND a.paused_by='budget') THEN 'agent_budget'
   WHEN EXISTS(SELECT FROM app.agent a WHERE a.id=OLD.target_agent AND a.organization_id=OLD.organization_id
     AND a.state='paused') THEN 'paused'
   ELSE 'stopped' END;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jobs.cancelled_start_reason() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER cancelled_start_reason BEFORE UPDATE OF state ON jobs.task_wake FOR EACH ROW
 WHEN (OLD.state='open' AND OLD.reason='user_start_now' AND NEW.state='cancelled'
   AND NEW.run_id IS NULL AND NEW.start_reason IS NULL) EXECUTE FUNCTION jobs.cancelled_start_reason();

CREATE FUNCTION jobs.end_agent_start(wake uuid,result text,why text,at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE k jobs.task_wake; stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.worker_only();
 SELECT * INTO k FROM jobs.task_wake WHERE id=wake AND state='open' AND run_id IS NULL
   AND reason IN ('schedule','user_start_now') FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 IF jobs.agent_expiry(k)<=stamp THEN why:='preview_expired';
 ELSIF why='preview_expired' THEN RETURN;
 ELSIF why='organization_limit' AND jobs.schedule_allowance(k.organization_id,substr(k.by_actor,6),stamp)<k.maximum_cents
 THEN why:='spending';
 ELSIF why='wallet_balance' AND EXISTS(SELECT FROM billing.agent_connect WHERE wake_id=k.id) THEN why:='connect_balance';
 ELSIF why='paused' AND EXISTS(SELECT FROM app.agent WHERE id=k.target_agent AND paused_by='budget') THEN why:='agent_budget';
 ELSIF why='agent_budget' AND EXISTS(SELECT FROM jobs.agent_run r WHERE r.agent_id=k.target_agent
      AND r.organization_id=k.organization_id AND r.created_at>=app.utc_month_start(stamp)
      AND r.charged_cents IS NULL AND r.maximum_cents>0) THEN why:='agent_reserved';
 ELSIF why IN ('payer','no_model') AND app.agent_source()='own_key' AND NOT billing.test_profile() THEN
   why:=coalesce((jobs.agent_key_blocks(k.organization_id,substr(k.by_actor,6)))[1],CASE WHEN why='payer' THEN 'preview_outdated' ELSE why END);
 END IF;
 UPDATE jobs.task_wake SET state='cancelled',finished_at=at_ms,start_reason=why
   WHERE id=k.id AND organization_id=k.organization_id AND state='open' AND run_id IS NULL;
 IF FOUND THEN
   UPDATE jobs.agent_start SET outcome=result,checked_at=at_ms,start_reason=why
     WHERE wake_id=k.id AND agent_id=k.target_agent AND workspace_id=k.workspace_id;
   PERFORM data.agent_touch(k.workspace_id);
 END IF;
END $$;

-- Runs even when all slots are occupied or no agent service is online.
CREATE FUNCTION jobs.expire_agent_starts() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000); wake uuid;
BEGIN
 PERFORM data.worker_only();
 FOR wake IN SELECT k.id FROM jobs.task_wake k WHERE k.state='open' AND k.run_id IS NULL
   AND k.reason IN ('user_start_now','schedule') AND jobs.agent_expiry(k)<=stamp
   ORDER BY k.requested_at,k.id LIMIT 200 FOR UPDATE SKIP LOCKED LOOP
   PERFORM jobs.end_agent_start(wake,'refused','preview_expired',stamp);
 END LOOP;
END $$;

CREATE FUNCTION jobs.note_agent_reason(target uuid,w uuid,due bigint,result text,at_ms bigint,why text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 IF result='payer' AND app.agent_source()='own_key' THEN
   SELECT (jobs.agent_key_blocks(a.organization_id,s.approved_by))[1] INTO why
     FROM app.agent a JOIN app.agent_schedule s ON s.organization_id=a.organization_id WHERE a.id=target;
 ELSIF result='busy' AND EXISTS(SELECT FROM jobs.agent_run r WHERE r.agent_id=target AND r.workspace_id=w
   AND r.failure='acceptance_unknown' AND r.settled_at IS NULL) THEN why:='acceptance_unknown';
 END IF;
 PERFORM jobs.note_start(target,w,due,result,NULL,at_ms);
 UPDATE jobs.agent_start SET start_reason=why
   WHERE agent_id=target AND workspace_id=w AND slot=due AND checked_at=at_ms AND outcome=result;
END $$;
REVOKE ALL ON FUNCTION jobs.agent_expiry(jobs.task_wake),jobs.end_agent_start(uuid,text,text,bigint),
 jobs.expire_agent_starts(),jobs.note_agent_reason(uuid,uuid,bigint,text,bigint,text) FROM PUBLIC,cf_app,cf_worker;
GRANT EXECUTE ON FUNCTION jobs.expire_agent_starts() TO cf_worker;
DO $$ DECLARE runner text; BEGIN
 FOREACH runner IN ARRAY ARRAY['cf_worker','cf_agent'] LOOP
   IF to_regrole(runner) IS NOT NULL THEN EXECUTE format('GRANT EXECUTE ON FUNCTION
     jobs.end_agent_start(uuid,text,text,bigint),jobs.note_agent_reason(uuid,uuid,bigint,text,bigint,text) TO %I',runner);
   END IF;
 END LOOP;
END $$;

-- Only existing agents can have runs from before notices were enabled.
INSERT INTO app.system_event(at,event)
 SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint,'agent_notices_enabled'
 WHERE EXISTS(SELECT FROM app.agent);

CREATE FUNCTION jobs.agent_notices() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000); answer jsonb;
BEGIN
 PERFORM data.worker_only();
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('agent_notices'));
 WITH due AS (
   SELECT r.id,r.organization_id,r.actor,n.reason FROM jobs.agent_run r
   CROSS JOIN LATERAL (SELECT CASE r.failure WHEN 'provider_limit' THEN 'key_limit'
     WHEN 'provider_quota' THEN 'provider_limit' ELSE r.failure END AS reason) n
   WHERE r.runner='platform' AND coalesce(r.finished_at,r.created_at)>=coalesce(
     (SELECT at FROM app.system_event WHERE event='agent_notices_enabled'),
     (SELECT a.created_at FROM app.agent a WHERE a.id=r.agent_id AND a.organization_id=r.organization_id)) AND
     ((r.failure='acceptance_unknown' AND r.settled_at IS NULL)
       OR (r.state='failed' AND r.failure IN ('provider_access','provider_balance','provider_limit','provider_quota','key_limit')))
     AND NOT EXISTS(SELECT FROM app.organization_event e WHERE e.organization_id=r.organization_id
       AND e.action='operatorIssue' AND e.after='agent' AND e.target=n.reason
       AND (e.subject=r.id::text OR (n.reason<>'acceptance_unknown' AND e.at/86400000>=r.finished_at/86400000)))
   ORDER BY r.created_at,r.id LIMIT 50 FOR UPDATE OF r SKIP LOCKED
 ), notices AS (
   SELECT DISTINCT ON (organization_id,reason,CASE WHEN reason='acceptance_unknown' THEN id END)
     organization_id,actor,id,reason FROM due
   ORDER BY organization_id,reason,CASE WHEN reason='acceptance_unknown' THEN id END,id
 ), recorded AS (
   INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target,after)
   SELECT organization_id,stamp,'operatorIssue',actor,id::text,reason,'agent' FROM notices
   RETURNING subject,target
 ), batch AS (
   SELECT min(subject) AS run_id,target AS reason FROM recorded
   GROUP BY target,CASE WHEN target='acceptance_unknown' THEN subject END
 )
 SELECT jsonb_build_object('day',to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD'),
   'items',coalesce(jsonb_agg(jsonb_build_object('runId',run_id,'reason',reason)),'[]'),
   'operator',(SELECT u.email FROM app.installation i JOIN auth."user" u ON u.id=i.operator_id))
 INTO answer FROM batch;
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION jobs.agent_notices() FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION jobs.agent_notices() TO cf_worker;

-- A connection never inherits the operator's or approver's personal view.
CREATE FUNCTION jobs.visible_agent_reason(why text) RETURNS text
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN why='spending' AND app.channel() IS DISTINCT FROM 'app' THEN 'payer'
   WHEN why IN ('provider_access','provider_balance','provider_limit','provider_quota','rate_missing','limit_missing')
     AND (app.channel() IS DISTINCT FROM 'app' OR app.mail_operator() IS NULL) THEN 'payer'
   ELSE why END
$$;
REVOKE ALL ON FUNCTION jobs.visible_agent_reason(text) FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION jobs.agent_run_reason(r jobs.agent_run) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
   WHEN r.failure='provider_limit' THEN 'key_limit'
   WHEN r.failure='provider_quota' THEN 'provider_limit'
   WHEN r.failure='connect_denied' THEN 'connect_balance'
   WHEN r.failure='round_limit' THEN 'time_limit'
   WHEN r.failure='device_lost' THEN 'device_silent'
   WHEN r.failure IN ('provider_access','provider_balance','provider_busy','model_unavailable',
     'model_missing','model_price_changed','model_blocked','key_limit','no_model','acceptance_unknown',
     'device_signed_out','device_limit','device_outdated','device_blocked','device_preview','device_error',
     'stopped','time_limit') THEN r.failure
   WHEN r.state='budget_exhausted' THEN 'budget_exhausted'
   WHEN r.state='timed_out' THEN 'time_limit'
   WHEN r.state='queued' AND EXISTS(SELECT FROM app.agent_service WHERE stopped_at IS NULL
     AND seen_at>extract(epoch FROM statement_timestamp())*1000-90000 HAVING sum(busy)=sum(slots)) THEN 'service_busy'
 END
$$;

CREATE FUNCTION jobs.task_start_status(w uuid,task uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT jsonb_strip_nulls(jsonb_build_object('startReason',jobs.visible_agent_reason(CASE
     WHEN k.state='open' THEN 'waiting'
     WHEN k.run_id IS NOT NULL THEN jobs.agent_run_reason(r)
     ELSE k.start_reason END)))
   FROM jobs.task_wake k LEFT JOIN jobs.agent_run r ON r.id=k.run_id AND r.workspace_id=w AND r.package_id=task
   WHERE k.workspace_id=w AND k.package_id=task AND k.reason IN ('user_start_now','schedule')
   ORDER BY k.requested_at DESC,k.id DESC LIMIT 1),'{}'::jsonb)
$$;
REVOKE ALL ON FUNCTION jobs.agent_run_reason(jobs.agent_run),jobs.task_start_status(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

-- A soft pause lets a new request wait behind the old run in jobs.open_wakes.
CREATE FUNCTION jobs.blocking_agent_run(w uuid,task uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.id FROM jobs.agent_run r
 WHERE r.workspace_id=w AND r.package_id=task AND r.settled_at IS NULL
   AND (r.state<>'claimed' OR r.lease_until>extract(epoch FROM statement_timestamp())*1000)
   AND (r.failure='acceptance_unknown' OR NOT EXISTS(
     SELECT FROM jobs.agent_stop z WHERE z.run_id=r.id AND z.mode='pause'))
 ORDER BY r.created_at DESC,r.id LIMIT 1
$$;
REVOKE ALL ON FUNCTION jobs.blocking_agent_run(uuid,uuid) FROM PUBLIC,cf_app,cf_worker;

-- Keep all previous access, visibility and price checks in place.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('app.agent_readiness(uuid)',
    $a$SELECT * INTO p FROM app.provider_setting WHERE kind='openrouter';
   key_blocks:=array_remove(ARRAY[
     CASE WHEN p.sealed IS NULL THEN 'key_missing'
       WHEN p.test_outcome IS DISTINCT FROM 'ok' THEN 'key_untested'
       WHEN NOT app.agent_provider_ready(p) THEN 'key_limit' END,
     CASE WHEN NOT operator THEN 'operator_only' END],NULL);$a$,
    $b$SELECT coalesce(array_agg(reason ORDER BY pos),'{}') INTO key_blocks FROM (
     SELECT jobs.visible_agent_reason(block) AS reason,min(n) AS pos FROM unnest(
       jobs.agent_key_blocks(team,(SELECT actor FROM app.identity() WHERE granted_site IS NULL))
     ) WITH ORDINALITY AS b(block,n) GROUP BY 1
   ) visible;$b$),
   ('app.agent_readiness(uuid)',
    $a$'checkedAt',at_ms,$a$,
    $b$'checkedAt',at_ms,
      'modelRate',CASE WHEN source='own_key' AND operator THEN
        (SELECT settings->>'eurPerUsd' FROM app.provider_setting WHERE kind='openrouter') END,
      'checks',coalesce((SELECT jsonb_agg(jsonb_build_object('agentId',a.id,'reason',CASE
        WHEN a.state='paused' THEN CASE WHEN a.paused_by='budget' THEN 'agent_budget' ELSE 'paused' END
        WHEN NOT EXISTS(SELECT FROM app.sites(a.workspace_id) x WHERE x.org=team AND x.writable) THEN 'start_forbidden'
        WHEN env->>'kind'='own_computer' AND EXISTS(SELECT FROM app.agent_computer pc
          WHERE pc.organization_id=team AND pc.epoch=app.config('epoch') AND NOT app.computer_fits(pc,a))
          THEN 'device_unsuited'
        WHEN env->>'kind'<>'crawlfoundry' THEN NULL
        WHEN jobs.agent_used(a.id,at_ms)>=a.budget_cents THEN CASE WHEN EXISTS(
          SELECT FROM jobs.agent_run r WHERE r.agent_id=a.id AND r.organization_id=team AND r.charged_cents IS NULL
          AND r.created_at>=app.utc_month_start(at_ms) AND r.maximum_cents>0) THEN 'agent_reserved' ELSE 'agent_budget' END
        WHEN NOT EXISTS(SELECT FROM app.sites(a.workspace_id) x LEFT JOIN app.agent_site_cap c ON c.workspace_id=x.site
          WHERE x.org=team AND x.writable AND (c.monthly_cents IS NULL OR c.monthly_cents>jobs.site_used(x.site,at_ms)))
          THEN 'site_cap' END) ORDER BY a.created_at,a.id)
        FROM app.agent a WHERE a.organization_id=team AND a.state<>'removed'
          AND (a.workspace_id IS NULL OR EXISTS(SELECT FROM app.sites(a.workspace_id) x WHERE x.org=team))),'[]'::jsonb),
      'reason',coalesce(jobs.agent_access_reason(team,NULL),
      CASE WHEN NOT EXISTS(SELECT FROM app.agent a WHERE a.organization_id=team AND a.state<>'removed'
        AND (a.workspace_id IS NULL OR EXISTS(SELECT FROM app.sites(a.workspace_id) x WHERE x.org=team)))
      THEN 'no_agent' END),$b$),
   ('app.agent_readiness(uuid)',
    $a$'keyReady',opened,$a$,
    $b$'keyReady',opened,
     'slots',coalesce((SELECT sum(slots) FROM app.agent_service WHERE env->>'kind'='crawlfoundry'
       AND stopped_at IS NULL AND seen_at>at_ms-90000),0),
     'busy',coalesce((SELECT sum(busy) FROM app.agent_service WHERE env->>'kind'='crawlfoundry'
       AND stopped_at IS NULL AND seen_at>at_ms-90000),0),$b$),
   ('jobs.open_wakes(integer)',
    $a$'workspaceId',k.workspace_id,$a$,
    $b$'workspaceId',k.workspace_id,'expiresAt',jobs.agent_expiry(k),$b$),
   ('jobs.note_start(uuid,uuid,bigint,text,uuid,bigint)',
    $a$WHERE x.slot<=excluded.slot;$a$,
    $b$WHERE x.slot<excluded.slot OR (x.slot=excluded.slot AND x.outcome NOT IN ('started','waiting','stopped','nothing_to_do'));$b$),
   ('jobs.note_start(uuid,uuid,bigint,text,uuid,bigint)',
    $a$SET slot=excluded.slot,$a$,
    $b$SET start_reason=NULL,slot=excluded.slot,$b$),
   ('jobs.run_card(jobs.agent_run,boolean)',
    $a$SELECT jsonb_build_object('runId',r.id,$a$,
    $b$SELECT jsonb_strip_nulls(jsonb_build_object('reason',jobs.visible_agent_reason(jobs.agent_run_reason(r))))||jsonb_build_object('runId',r.id,$b$),
   ('jobs.run_card(jobs.agent_run,boolean)',
    $a$'failure',r.failure,$a$,
    $b$'failure',jobs.visible_agent_reason(r.failure),$b$),
   ('jobs.agent_runs(uuid,integer)',
    $a$'cents',x.cents,'runs',x.runs$a$,
    $b$'cents',x.cents,'chargedCents',x.paid,'reservedCents',x.cents-x.paid,'runs',x.runs$b$),
   ('jobs.agent_runs(uuid,integer)',
    $a$AS cents,count(*)::integer AS runs$a$,
    $b$AS cents,coalesce(sum(r.charged_cents),0) AS paid,count(*)::integer AS runs$b$),
   ('data.task_record(uuid,uuid)',
    $a$jsonb_build_object('packageId',p.id,$a$,
    $b$jobs.task_start_status(w,p.id)||jsonb_build_object('packageId',p.id,'busyRunId',jobs.blocking_agent_run(w,p.id),$b$),
   ('data.task_overlay(uuid)',
    $a$jsonb_build_object('packageId',p.id,$a$,
    $b$jobs.task_start_status(w,p.id)||jsonb_build_object('packageId',p.id,$b$),
   ('app.agent_schedule_view(uuid)',
    $a$THEN 'spending' END,$a$,
    $b$THEN jobs.visible_agent_reason('spending') END,$b$),
   ('app.agent_schedule_view(uuid)',
    $a$'blockedBy',jobs.schedule_block(a,w.id),$a$,
    $b$'blockedBy',jobs.visible_agent_reason(jobs.schedule_block(a,w.id)),$b$),
   ('app.agent_schedule_view(uuid)',
    $a$ELSE x.outcome END,$a$,
    $b$ELSE jobs.visible_agent_reason(x.outcome) END,$b$),
   ('app.agent_schedule_view(uuid)',
    $a$'slot',x.slot,'outcome',$a$,
    $b$'reason',CASE WHEN a.state='paused' THEN CASE WHEN a.paused_by='budget' THEN 'agent_budget' ELSE 'paused' END
       WHEN s.active IS NOT TRUE THEN 'off'
       WHEN app.closure_state(w.id)='archived' THEN 'archived'
       WHEN jobs.schedule_block(a,w.id)='payer' AND app.agent_source()='own_key'
         THEN jobs.visible_agent_reason((jobs.agent_key_blocks(team,s.approved_by))[1])
       WHEN EXISTS(SELECT FROM jobs.agent_run held WHERE held.agent_id=a.id AND held.workspace_id=w.id
         AND held.failure='acceptance_unknown' AND held.settled_at IS NULL) THEN 'acceptance_unknown' END,
      'lastReason',jobs.visible_agent_reason(coalesce(jobs.agent_run_reason(r),x.start_reason,k.start_reason)),
      'slot',x.slot,'outcome',$b$),
   ('app.agent_schedule_view(uuid)',
    $a$a.state='active' AND s.active$a$,
    $b$a.state<>'removed'$b$),
   ('data.task_start(uuid,uuid,integer,uuid)',
    $a$IF prior->>'state'<>'new' THEN$a$,
    $b$IF prior->>'state'='same' AND EXISTS(SELECT FROM jobs.task_wake k WHERE k.id=(prior->>'operation')::uuid
      AND k.workspace_id=w AND k.package_id=task AND k.state='cancelled' AND k.run_id IS NULL)
    THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF prior->>'state'<>'new' THEN$b$),
   ('data.task_start(uuid,uuid,integer,uuid)',
    $a$IF p.decision IS NOT NULL THEN$a$,
    $b$IF jobs.blocking_agent_run(w,task) IS NOT NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF p.decision IS NOT NULL THEN$b$)
 ) changes(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- Keep the existing function and clone its current visibility predicate for a page.
DO $$
DECLARE source text:=pg_get_functiondef('data.free_work(uuid,uuid)'::regprocedure);
BEGIN
 IF cardinality(string_to_array(source,'data.free_work(w uuid, task uuid)'))<>2
   OR cardinality(string_to_array(source,'ORDER BY p.created_at DESC,p.id)'))<>2
   OR cardinality(string_to_array(source,'ORDER BY x.decision IS NULL DESC,x.created_at DESC,x.id'))<>2
   OR cardinality(string_to_array(source,'AND data.free_task(w,x.id)'))<>2
   OR cardinality(string_to_array(source,'LIMIT 300) p'))<>2 THEN RAISE EXCEPTION 'Unexpected free work'; END IF;
 source:=replace(source,'data.free_work(w uuid, task uuid)','data.free_work_page(w uuid, task uuid, page_offset integer)');
 source:=replace(source,'ORDER BY x.decision IS NULL DESC,x.created_at DESC,x.id','ORDER BY x.created_at DESC,x.id');
 source:=replace(source,'AND data.free_task(w,x.id)','AND data.free_task(w,x.id) AND EXISTS(
   SELECT FROM data.work_brief wb WHERE wb.workspace_id=w AND wb.package_id=x.id)');
 EXECUTE replace(source,'LIMIT 300) p','LIMIT 301 OFFSET greatest(page_offset,0)) p');
END $$;
REVOKE ALL ON FUNCTION data.free_work_page(uuid,uuid,integer) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.free_work_page(uuid,uuid,integer) TO cf_app;
