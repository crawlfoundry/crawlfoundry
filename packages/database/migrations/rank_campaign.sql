-- A renewable job must not be a long-lived browser session. Its authority
-- covers only the specific selection, organization, price and number of slots.
ALTER TABLE jobs.rank_campaign FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.rank_campaign TO cf_migrate USING (true) WITH CHECK(true);

-- Always step from the original UTC date, including for a 29th, 30th or 31st.
CREATE FUNCTION jobs.campaign_after(first_ms bigint,cadence text,at_ms bigint) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
DECLARE step_ms bigint; base timestamp; today timestamp; candidate timestamp; n int;
BEGIN
 IF first_ms>at_ms THEN RETURN first_ms; END IF;
 IF cadence IN ('daily','weekly') THEN
   step_ms:=CASE cadence WHEN 'daily' THEN 86400000 ELSE 604800000 END;
   RETURN first_ms+((at_ms-first_ms)/step_ms+1)*step_ms;
 END IF;
 IF cadence<>'monthly' THEN RAISE invalid_parameter_value; END IF;
 base:=to_timestamp(first_ms/1000.0) AT TIME ZONE 'UTC';
 today:=to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC';
 n:=(extract(year FROM today)-extract(year FROM base))*12+
    extract(month FROM today)-extract(month FROM base);
 candidate:=base+make_interval(months=>n);
 IF candidate<=today THEN candidate:=base+make_interval(months=>n+1); END IF;
 RETURN (extract(epoch FROM candidate)*1000)::bigint;
END $$;

CREATE FUNCTION jobs.campaign_valid(c jobs.rank_campaign) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.epoch=app.config('epoch')::uuid AND EXISTS(
   SELECT FROM app.authority(c.actor,c.workspace_id) p JOIN app.organization o ON o.id=p.org
   JOIN app.membership m ON m.user_id=c.actor AND m.organization_id=p.org CROSS JOIN app.installation i
   WHERE p.site=c.workspace_id AND p.org=c.organization_id AND m.active AND p.writable
     AND (m.role IN ('owner','admin') OR m.level='manage') AND p.customer=c.customer_id
     AND p.stamp=c.access_stamp AND i.enabled AND c.modules_stamp=app.module_stamp(p.org)
     AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))
$$;

CREATE FUNCTION jobs.trackable(w uuid,plan jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM jsonb_array_elements(plan#>'{quote,items}') i
  WHERE i->>'unit' IS DISTINCT FROM i->>'id' OR NOT EXISTS(
   SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.id=(i->>'id')::uuid AND k.tracked
     AND k.location='' AND k.engine=plan#>>'{market,engine}' AND k.device=plan#>>'{market,device}'
     AND k.market=plan#>>'{market,market}' AND k.language=plan#>>'{market,language}'))
$$;

-- A removed target cannot silently come back by toggling tracking off and on.
CREATE FUNCTION jobs.stop_affected_campaigns() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.phrase,OLD.normalized,OLD.tracked,OLD.market,OLD.language,OLD.device,OLD.engine,OLD.location)
    IS NOT DISTINCT FROM (NEW.phrase,NEW.normalized,NEW.tracked,NEW.market,NEW.language,NEW.device,NEW.engine,NEW.location)
    THEN RETURN NEW; END IF;
 UPDATE jobs.rank_campaign c SET state='blocked',reason='selection',next_at=NULL,
   consent=gen_random_uuid(),version=version+1
 WHERE c.workspace_id=OLD.workspace_id AND c.state<>'ended' AND c.reason IS DISTINCT FROM 'selection'
   AND (c.state<>'complete' OR EXISTS(SELECT FROM jobs.keyword_order j WHERE j.campaign_id=c.id AND j.settled_at IS NULL))
   AND c.plan#>'{quote,items}' @> jsonb_build_array(jsonb_build_object('id',OLD.id));
 RETURN NULL;
END $$;
CREATE TRIGGER stop_affected_campaigns AFTER DELETE OR UPDATE OF tracked,phrase,normalized,device,market,language,engine,location
 ON data.keyword FOR EACH ROW EXECUTE FUNCTION jobs.stop_affected_campaigns();

CREATE FUNCTION jobs.stop_customer_campaigns() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.rank_campaign SET state='ended',reason=NULL,next_at=NULL,
   consent=gen_random_uuid(),version=version+1
   WHERE workspace_id=OLD.id AND customer_id=OLD.customer_id AND state<>'ended';
 RETURN NEW;
END $$;
CREATE TRIGGER stop_customer_campaigns AFTER UPDATE OF customer_id ON app.workspace
 FOR EACH ROW WHEN(NEW.customer_id IS DISTINCT FROM OLD.customer_id)
 EXECUTE FUNCTION jobs.stop_customer_campaigns();

CREATE FUNCTION jobs.campaign_resume(c jobs.rank_campaign,card jsonb) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN c.state IN ('paused','blocked') AND coalesce(c.reason,'budget') IN ('budget','overlap')
   AND c.actor=app.config('actor') AND c.admitted<c.maximum_runs AND c.plan->'rates'=card
   AND due.next_ms<(card->>'validUntil')::bigint AND jobs.campaign_valid(c)
   AND jobs.trackable(c.workspace_id,c.plan) THEN due.next_ms END
 FROM (SELECT jobs.campaign_after(c.first_at,c.cadence,floor(extract(epoch FROM statement_timestamp())*1000)::bigint) AS next_ms) due
$$;

CREATE FUNCTION jobs.rank_summary(c jobs.rank_campaign,card jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',c.id,'version',c.version,'workspaceId',c.workspace_id,
   'title',c.title,'cadence',c.cadence,'firstAt',c.first_at,'nextAt',c.next_at,
   'resumeAt',resume_at,'validUntil',c.plan#>'{rates,validUntil}',
   'state',c.state,'reason',c.reason,'maximumRuns',c.maximum_runs,'admitted',c.admitted,
   'maximumCents',q->'maximumCents','externalUsd',q->'externalUsd','channel',q->>'channel',
   'simulated',q->'simulated','priceVersion',q->'priceVersion','depth',q->'depth','market',c.plan->'market',
   'keywords',(SELECT jsonb_agg(i->'id' ORDER BY ord) FROM jsonb_array_elements(q->'items') WITH ORDINALITY t(i,ord)),
   'canResume',resume_at IS NOT NULL,
   'latest',(SELECT jobs.keyword_summary(j) FROM jobs.keyword_order j WHERE j.campaign_id=c.id
      AND j.workspace_id=c.workspace_id AND j.organization_id=c.organization_id AND j.customer_id=c.customer_id
      AND j.epoch=c.epoch AND j.accepted_at IS NOT NULL ORDER BY j.scheduled_at DESC LIMIT 1))
 FROM (SELECT c.plan->'quote' AS q,jobs.campaign_resume(c,card) AS resume_at) details
$$;

CREATE FUNCTION jobs.visible_campaigns(w uuid) RETURNS SETOF jobs.rank_campaign
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.* FROM jobs.rank_campaign c JOIN app.workspace a ON a.id=w
   WHERE c.workspace_id=w AND w=app.module_site('keywords',false) AND a.organization_id=c.organization_id
   AND c.organization_id=app.config('org')::uuid AND c.customer_id=a.customer_id
   AND c.epoch=app.config('epoch')::uuid AND app.preferences(w)->>'canManage'='true'
$$;

CREATE FUNCTION jobs.has_rank_campaign(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.visible_campaigns(w))
$$;

CREATE FUNCTION jobs.rank_campaigns(w uuid,p int,card jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('workspaceId',w,'total',(SELECT count(*) FROM jobs.visible_campaigns(w)),
  'items',coalesce((SELECT jsonb_agg(jobs.rank_summary(c,card) ORDER BY c.created_at DESC,c.id)
    FROM (SELECT * FROM jobs.visible_campaigns(w) ORDER BY created_at DESC,id
      OFFSET 30*(greatest(1,least(p,9999))-1) LIMIT 30) c),'[]'))
 WHERE p BETWEEN 1 AND 9999 AND w=app.module_site('keywords',false) AND app.preferences(w)->>'canManage'='true'
$$;

CREATE FUNCTION jobs.rank_history(w uuid,cid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',c.id,'workspaceId',w,
   'phrases',(SELECT jsonb_agg(k.phrase ORDER BY t.ord) FROM jsonb_array_elements(c.plan#>'{quote,items}')
     WITH ORDINALITY t(i,ord) LEFT JOIN data.keyword k ON k.workspace_id=w AND k.id=(t.i->>'id')::uuid),
   'runs',coalesce((SELECT jsonb_agg(jsonb_build_object('scheduledAt',j.scheduled_at,'order',jobs.keyword_summary(j))
    ORDER BY j.scheduled_at DESC) FROM jobs.keyword_order j WHERE j.campaign_id=c.id AND j.workspace_id=w
    AND j.organization_id=c.organization_id AND j.customer_id=c.customer_id AND j.epoch=c.epoch
    AND j.accepted_at IS NOT NULL),'[]'))
 FROM jobs.visible_campaigns(w) c WHERE c.id=cid
$$;
GRANT EXECUTE ON FUNCTION jobs.has_rank_campaign(uuid),jobs.rank_campaigns(uuid,int,jsonb),jobs.rank_history(uuid,uuid) TO cf_app;

-- Confirmation is exact, both per attempt and for the entire schedule.
-- A scheduled check must not also be purchasable as a one-off order.
CREATE FUNCTION jobs.campaign_confirmed(cmd jsonb,q jsonb,runs int) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT runs BETWEEN 1 AND 366 AND runs=(cmd->>'maximumRuns')::integer
  AND cmd->'confirmed'='true'::jsonb AND cmd->'offer'=jsonb_build_object('id',q->'id',
     'confirmed',true,'priceVersion',q->'priceVersion','maximumCents',q->'maximumCents','externalUsd',q->'externalUsd')
  AND (cmd->>'totalCents')::bigint=(q->>'maximumCents')::bigint*runs
  AND cmd ? 'totalExternalUsd'
  AND (cmd->>'totalExternalUsd')::numeric IS NOT DISTINCT FROM (q->>'externalUsd')::numeric*runs
$$;

CREATE FUNCTION jobs.schedule_rankings(w uuid,cmd jsonb,card jsonb,cid uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=app.config('org')::uuid; who text:=app.config('actor'); c jobs.rank_campaign; j jobs.keyword_order;
 approval text:=encode(sha256(convert_to(cmd::text,'UTF8')),'hex');
 at_ms bigint; start_ms bigint; runs int:=(cmd->>'maximumRuns')::int; q jsonb; template jsonb;
BEGIN
 SELECT * INTO c FROM jobs.visible_campaigns(w) WHERE id=cid;
 IF FOUND THEN
   IF c.actor=who AND c.approval_hash=approval THEN RETURN jobs.rank_summary(c,card); END IF;
   RETURN NULL;
 END IF;
 SELECT * INTO j FROM jobs.keyword_order WHERE id=cid AND workspace_id=w AND organization_id=team
   AND actor=who AND state='quoted' AND epoch=app.config('epoch')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 start_ms:=coalesce((cmd->>'firstAt')::bigint,at_ms);
 q:=j.plan->'quote';
 IF start_ms NOT BETWEEN at_ms AND at_ms+7776000000 OR start_ms>=(card->>'validUntil')::bigint
   THEN RETURN to_jsonb('invalid_start'::text); END IF;
 IF j.session_hash IS DISTINCT FROM app.session_digest() OR j.expires_at<=at_ms
   OR j.access_stamp IS DISTINCT FROM app.config('stamp') OR j.modules_stamp IS DISTINCT FROM app.module_stamp(team)
   OR j.plan->'rates' IS DISTINCT FROM card OR card->'simulated' IS DISTINCT FROM 'true'::jsonb
   OR q->>'kind' IS DISTINCT FROM 'tracking' OR q->'fresh' IS DISTINCT FROM 'true'::jsonb
   OR j.scope_key IS DISTINCT FROM app.config('keyword_scope')
   OR q->>'channel' IS DISTINCT FROM app.config('keyword_channel')
   OR jobs.campaign_confirmed(cmd,q,runs) IS NOT TRUE OR NOT jobs.keyword_selection_valid(j)
   OR cmd->'targets' IS DISTINCT FROM (SELECT jsonb_agg(jsonb_build_object('id',i->'id','version',i->'version') ORDER BY ord)
       FROM jsonb_array_elements(q->'items') WITH ORDINALITY t(i,ord))
   THEN RETURN NULL; END IF;
 SELECT j.plan||jsonb_build_object('market',jsonb_build_object(
   'market',k.market,'language',k.language,'engine',k.engine,'device',k.device,'location',NULL))
 INTO template FROM data.keyword k WHERE k.workspace_id=w AND k.id=(q#>>'{items,0,id}')::uuid;
 IF NOT FOUND OR NOT jobs.trackable(w,template) OR EXISTS(
   SELECT FROM jobs.visible_campaigns(w) other
   WHERE other.state IN ('active','paused','blocked') AND other.plan->>'scope'=j.scope_key
   AND other.plan->'purchases' ?| ARRAY(SELECT jsonb_array_elements_text(j.plan->'purchases'))
 ) THEN RETURN NULL; END IF;
 INSERT INTO jobs.rank_campaign(id,workspace_id,organization_id,customer_id,epoch,actor,
   access_stamp,modules_stamp,title,plan,approval_hash,cadence,first_at,next_at,created_at,maximum_runs)
 VALUES(cid,w,team,j.customer_id,j.epoch,who,j.access_stamp,j.modules_stamp,cmd->>'title',
        template,approval,cmd->>'cadence',start_ms,start_ms,at_ms,runs) RETURNING * INTO c;
 DELETE FROM jobs.keyword_order WHERE id=j.id AND state='quoted';
 PERFORM app.changed(w);
 RETURN jobs.rank_summary(c,card);
END $$;

CREATE FUNCTION jobs.change_campaign(w uuid,cmd jsonb,card jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE action_name text:=cmd->>'action'; c jobs.rank_campaign; next_ms bigint; status text;
BEGIN
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_management(w,false);
 IF action_name='schedule' THEN
   RETURN jobs.schedule_rankings(w,cmd,card,(cmd#>>'{offer,id}')::uuid);
 ELSE
   SELECT * INTO c FROM jobs.visible_campaigns(w) WHERE id=(cmd->>'id')::uuid
     AND version=(cmd->>'version')::int AND state<>'ended';
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF action_name='pause' AND c.state='active' THEN status:='paused';
   ELSIF action_name='end' THEN status:='ended';
   ELSIF action_name='resume' AND jobs.campaign_confirmed(cmd,c.plan->'quote',c.maximum_runs) IS TRUE THEN
     next_ms:=jobs.campaign_resume(c,card);
     IF next_ms IS NULL OR next_ms IS DISTINCT FROM (cmd->>'resumeAt')::bigint OR next_ms<=floor(extract(epoch FROM clock_timestamp())*1000) THEN RETURN NULL; END IF;
     status:='active';
   ELSE RETURN NULL; END IF;
   UPDATE jobs.rank_campaign SET state=status,next_at=next_ms,reason=NULL,version=version+1,consent=gen_random_uuid()
     WHERE id=c.id AND version=c.version AND workspace_id=w RETURNING * INTO c;
   IF NOT FOUND THEN RETURN NULL; END IF;
   PERFORM app.changed(w);
 END IF;
 IF c.id IS NULL THEN RETURN NULL; END IF;
 RETURN jobs.rank_summary(c,card);
END $$;
GRANT EXECUTE ON FUNCTION jobs.change_campaign(uuid,jsonb,jsonb) TO cf_app;

-- Authorize a small window of actual orders before resolving any reading.
-- This cannot join unrelated one-off purchases made on the same UTC date.
CREATE FUNCTION jobs.campaign_selection(w uuid,cid uuid,orders uuid[]) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT (i->>'id')::uuid FROM jsonb_array_elements(c.plan#>'{quote,items}') i)
 FROM jobs.visible_campaigns(w) c
 WHERE c.id=cid AND cardinality(orders) BETWEEN 1 AND 12 AND cardinality(orders)=(
   SELECT count(*) FROM jobs.keyword_order j WHERE j.campaign_id=c.id AND j.workspace_id=w
    AND j.organization_id=c.organization_id AND j.customer_id=c.customer_id AND j.epoch=c.epoch
    AND j.accepted_at IS NOT NULL AND j.id=ANY(orders))
$$;
GRANT EXECUTE ON FUNCTION jobs.campaign_selection(uuid,uuid,uuid[]) TO cf_app;
