-- Only the server can advance a schedule. The full frozen card (including
-- account, grant and tariff) must still match at activation, resume and dispatch.
-- A timer for a different workspace must leave unrelated approvals alone.
CREATE FUNCTION jobs.ranking_profile(card jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (NOT (card ? 'connectTest') AND CASE card->'simulated'
   WHEN 'true'::jsonb THEN NOT (card ? 'direct')
   WHEN 'false'::jsonb THEN card->>'channel'='selfhost'
     AND pg_input_is_valid(card#>>'{direct,grantId}','uuid')
     AND pg_input_is_valid(card#>>'{direct,organizationId}','uuid')
     AND pg_input_is_valid(card#>>'{direct,workspaceId}','uuid')
     AND pg_input_is_valid(card#>>'{direct,customerId}','uuid')
   ELSE false END) IS TRUE
$$;
REVOKE ALL ON FUNCTION jobs.ranking_profile(jsonb) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION jobs.schedule_rankings(w uuid,cmd jsonb,card jsonb,cid uuid) RETURNS jsonb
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
   OR j.plan->'rates' IS DISTINCT FROM card OR NOT jobs.ranking_profile(card)
   OR NOT jobs.keyword_direct_allowed(w,team,j.customer_id,j.plan)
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

CREATE OR REPLACE FUNCTION jobs.campaign_resume(c jobs.rank_campaign,card jsonb) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN c.state IN ('paused','blocked') AND coalesce(c.reason,'budget') IN ('budget','overlap')
   AND c.actor=app.config('actor') AND c.admitted<c.maximum_runs AND c.plan->'rates'=card
   AND jobs.ranking_profile(card) AND jobs.keyword_direct_allowed(c.workspace_id,c.organization_id,c.customer_id,c.plan)
   AND due.next_ms<(card->>'validUntil')::bigint AND jobs.campaign_valid(c)
   AND jobs.trackable(c.workspace_id,c.plan) THEN due.next_ms END
 FROM (SELECT jobs.campaign_after(c.first_at,c.cadence,floor(extract(epoch FROM statement_timestamp())*1000)::bigint) AS next_ms) due
$$;

CREATE OR REPLACE FUNCTION jobs.next_campaign(card jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jobs.rank_campaign; at_ms bigint; result jsonb; failure text;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE
   OR NOT jobs.ranking_profile(card) THEN RAISE insufficient_privilege; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.rank.timer')) THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 -- A status poll can still complete after a restart. Never revoke an
 -- accepted order to make room for a later slot of the same campaign.
 SELECT * INTO c FROM jobs.rank_campaign r WHERE r.next_at<=at_ms AND r.epoch=app.config('epoch')::uuid
   AND r.plan#>'{rates,simulated}'=card->'simulated'
   AND (card->'simulated'='true'::jsonb OR (
     r.workspace_id::text=card#>>'{direct,workspaceId}' AND r.organization_id::text=card#>>'{direct,organizationId}'
     AND r.customer_id::text=card#>>'{direct,customerId}'))
   AND NOT EXISTS(SELECT FROM jobs.keyword_order j WHERE j.campaign_id=r.id AND j.settled_at IS NULL)
   ORDER BY r.next_at,r.id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(c.organization_id::text));
 PERFORM pg_advisory_xact_lock(hashtext('cf.keyword.purchase'),hashtext(c.plan->>'scope'));
 PERFORM billing.lock_parents(c.workspace_id,c.organization_id,c.customer_id,c.actor);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT r.* INTO c FROM jobs.rank_campaign r WHERE r.id=c.id AND r.state='active' AND r.next_at<=at_ms
   AND r.epoch=app.config('epoch')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF jobs.campaign_valid(c) IS NOT TRUE THEN failure:='permission';
 ELSIF c.plan->'rates' IS DISTINCT FROM card
    OR NOT jobs.keyword_direct_allowed(c.workspace_id,c.organization_id,c.customer_id,c.plan)
    OR at_ms>=(card->>'validUntil')::bigint THEN failure:='rates';
 ELSIF NOT jobs.trackable(c.workspace_id,c.plan) THEN failure:='selection';
 ELSE
   -- Five minutes of scheduling tolerance. Skip expired slots outright.
   -- If the current slot is still open, record that date, not the oldest
   -- overdue timestamp. A restart cannot create two adjacent purchases.
   c.next_at:=greatest(c.next_at,jobs.campaign_after(c.first_at,c.cadence,at_ms-300001));
   IF c.next_at>at_ms THEN
     UPDATE jobs.rank_campaign SET next_at=c.next_at,version=version+1 WHERE id=c.id;
     UPDATE app.workspace SET revision=revision+1 WHERE id=c.workspace_id;
     PERFORM pg_notify('cf_changes','');
     RETURN 'false'::jsonb;
   END IF;
   result:=jobs.queue_campaign(c,at_ms);
   IF jsonb_typeof(result)='string' THEN failure:=result#>>'{}'; END IF;
 END IF;
 IF failure IS NOT NULL THEN
   UPDATE jobs.rank_campaign SET state='blocked',reason=failure,next_at=NULL,
     consent=gen_random_uuid(),version=version+1 WHERE id=c.id;
   result:='false'::jsonb;
 ELSE
   UPDATE jobs.rank_campaign SET admitted=admitted+1,version=version+1,
     state=CASE WHEN admitted+1=maximum_runs THEN 'complete' ELSE 'active' END,
     next_at=CASE WHEN admitted+1<maximum_runs THEN jobs.campaign_after(first_at,cadence,at_ms) END
     WHERE id=c.id;
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=c.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN result;
END $$;
