-- A schedule keeps every keyword it measured. Current targets come first,
-- followed by removed keywords that still exist, most recently checked first.
CREATE FUNCTION jobs.campaign_keywords(c jobs.rank_campaign) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT x.id FROM (
   SELECT (t.i->>'id')::uuid AS id,0 AS past,t.ord AS rank
   FROM jsonb_array_elements(c.plan#>'{quote,items}') WITH ORDINALITY t(i,ord)
   UNION ALL
   SELECT p.id,1,-max(p.at) FROM (
     SELECT (i->>'id')::uuid AS id,j.scheduled_at AS at FROM jobs.keyword_order j
     CROSS JOIN jsonb_array_elements(j.plan#>'{quote,items}') i
     WHERE j.campaign_id=c.id AND j.workspace_id=c.workspace_id AND j.organization_id=c.organization_id
       AND j.customer_id=c.customer_id AND j.epoch=c.epoch AND j.accepted_at IS NOT NULL
   ) p
   WHERE NOT c.plan#>'{quote,items}' @> jsonb_build_array(jsonb_build_object('id',p.id))
     AND EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=c.workspace_id AND k.id=p.id)
   GROUP BY p.id
 ) x ORDER BY x.past,x.rank,x.id LIMIT 300)
$$;
REVOKE ALL ON FUNCTION jobs.campaign_keywords(jobs.rank_campaign) FROM PUBLIC;

-- An admitted or unresolved check still depends on the approved selection.
CREATE FUNCTION jobs.campaign_idle(c jobs.rank_campaign) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM jobs.keyword_order j WHERE j.campaign_id=c.id AND (j.settled_at IS NULL
   OR (j.state='unresolved' AND j.sent_at>floor(extract(epoch FROM statement_timestamp())*1000)-86400000)))
$$;
REVOKE ALL ON FUNCTION jobs.campaign_idle(jobs.rank_campaign) FROM PUBLIC;

CREATE OR REPLACE FUNCTION jobs.rank_summary(c jobs.rank_campaign,card jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',c.id,'version',c.version,'workspaceId',c.workspace_id,
   'title',c.title,'cadence',c.cadence,'firstAt',c.first_at,'nextAt',c.next_at,
   'resumeAt',resume_at,'validUntil',c.plan#>'{rates,validUntil}',
   'state',c.state,'reason',c.reason,'maximumRuns',c.maximum_runs,'admitted',c.admitted,
   'maximumCents',q->'maximumCents','externalUsd',q->'externalUsd','channel',q->>'channel',
   'simulated',q->'simulated','priceVersion',q->'priceVersion','depth',q->'depth','market',c.plan->'market',
   'keywords',(SELECT jsonb_agg(i->'id' ORDER BY ord) FROM jsonb_array_elements(q->'items') WITH ORDINALITY t(i,ord)),
   'canResume',resume_at IS NOT NULL,
   'canEdit',(c.actor=app.config('actor') AND c.state IN ('active','paused','blocked')
     AND coalesce(c.reason,'budget') IN ('budget','overlap','selection') AND c.admitted<c.maximum_runs
     AND c.plan->'rates' IS NOT DISTINCT FROM card AND jobs.campaign_idle(c)) IS TRUE,
   'latest',(SELECT jobs.keyword_summary(j) FROM jobs.keyword_order j WHERE j.campaign_id=c.id
      AND j.workspace_id=c.workspace_id AND j.organization_id=c.organization_id AND j.customer_id=c.customer_id
      AND j.epoch=c.epoch AND j.accepted_at IS NOT NULL ORDER BY j.scheduled_at DESC LIMIT 1))
 FROM (SELECT c.plan->'quote' AS q,jobs.campaign_resume(c,card) AS resume_at) details
$$;

CREATE OR REPLACE FUNCTION jobs.rank_history(w uuid,cid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',c.id,'workspaceId',w,'keywords',to_jsonb(s.ids),
   'phrases',(SELECT jsonb_agg(k.phrase ORDER BY t.ord) FROM unnest(s.ids) WITH ORDINALITY t(id,ord)
     LEFT JOIN data.keyword k ON k.workspace_id=w AND k.id=t.id),
   'versions',(SELECT jsonb_agg(k.version ORDER BY t.ord) FROM unnest(s.ids) WITH ORDINALITY t(id,ord)
     LEFT JOIN data.keyword k ON k.workspace_id=w AND k.id=t.id),
   'runs',coalesce((SELECT jsonb_agg(jsonb_build_object('scheduledAt',j.scheduled_at,'order',jobs.keyword_summary(j))
    ORDER BY j.scheduled_at DESC) FROM jobs.keyword_order j WHERE j.campaign_id=c.id AND j.workspace_id=w
    AND j.organization_id=c.organization_id AND j.customer_id=c.customer_id AND j.epoch=c.epoch
    AND j.accepted_at IS NOT NULL),'[]'))
 FROM jobs.visible_campaigns(w) c CROSS JOIN LATERAL (SELECT jobs.campaign_keywords(c) AS ids) s WHERE c.id=cid
$$;

CREATE OR REPLACE FUNCTION jobs.campaign_selection(w uuid,cid uuid,orders uuid[]) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.campaign_keywords(c)
 FROM jobs.visible_campaigns(w) c
 WHERE c.id=cid AND cardinality(orders) BETWEEN 1 AND 12 AND cardinality(orders)=(
   SELECT count(*) FROM jobs.keyword_order j WHERE j.campaign_id=c.id AND j.workspace_id=w
    AND j.organization_id=c.organization_id AND j.customer_id=c.customer_id AND j.epoch=c.epoch
    AND j.accepted_at IS NOT NULL AND j.id=ANY(orders))
$$;

-- Only the approver can change the selection, and only while no check is
-- admitted. The fresh offer prices the complete selection for the remaining
-- checks. A new paid lookup needs consent. A smaller selection cannot cost more.
CREATE FUNCTION jobs.edit_campaign(w uuid,cmd jsonb,card jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 team uuid:=app.config('org')::uuid; who text:=app.config('actor'); c jobs.rank_campaign; j jobs.keyword_order;
 q jsonb; template jsonb; runs int; adds boolean; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM FROM jobs.visible_campaigns(w) v WHERE v.id=(cmd->>'id')::uuid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO c FROM jobs.rank_campaign WHERE id=(cmd->>'id')::uuid AND workspace_id=w AND organization_id=team
   AND version=(cmd->>'version')::int AND actor=who AND state IN ('active','paused','blocked')
   AND coalesce(reason,'budget') IN ('budget','overlap','selection') AND admitted<maximum_runs FOR UPDATE;
 IF NOT FOUND OR NOT jobs.campaign_idle(c) THEN RETURN NULL; END IF;
 SELECT * INTO j FROM jobs.keyword_order WHERE id=(cmd#>>'{offer,id}')::uuid AND workspace_id=w
   AND organization_id=team AND actor=who AND state='quoted' AND campaign_id IS NULL
   AND epoch=app.config('epoch')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 q:=j.plan->'quote';
 runs:=c.maximum_runs-c.admitted;
 adds:=EXISTS(SELECT FROM jsonb_array_elements_text(j.plan->'purchases') p WHERE NOT (c.plan->'purchases') ? p.value);
 IF j.session_hash IS DISTINCT FROM app.session_digest() OR j.expires_at<=at_ms
   OR j.access_stamp IS DISTINCT FROM app.config('stamp') OR j.access_stamp IS DISTINCT FROM c.access_stamp
   OR j.modules_stamp IS DISTINCT FROM app.module_stamp(team) OR j.modules_stamp IS DISTINCT FROM c.modules_stamp
   OR j.customer_id IS DISTINCT FROM c.customer_id OR j.epoch IS DISTINCT FROM c.epoch
   OR j.plan->'rates' IS DISTINCT FROM card OR c.plan->'rates' IS DISTINCT FROM card OR NOT jobs.ranking_profile(card)
   OR NOT jobs.keyword_direct_allowed(w,team,j.customer_id,j.plan)
   OR q->>'kind' IS DISTINCT FROM 'tracking' OR q->'fresh' IS DISTINCT FROM 'true'::jsonb
   OR q->'depth' IS DISTINCT FROM c.plan#>'{quote,depth}'
   OR j.scope_key IS DISTINCT FROM app.config('keyword_scope') OR j.scope_key IS DISTINCT FROM c.plan->>'scope'
   OR q->>'channel' IS DISTINCT FROM app.config('keyword_channel')
   OR jobs.campaign_valid(c) IS NOT TRUE OR NOT jobs.keyword_selection_valid(j)
   OR cmd->'targets' IS DISTINCT FROM (SELECT jsonb_agg(jsonb_build_object('id',i->'id','version',i->'version') ORDER BY ord)
       FROM jsonb_array_elements(q->'items') WITH ORDINALITY t(i,ord))
   OR cmd->'offer' IS DISTINCT FROM jsonb_build_object('id',q->'id','priceVersion',q->'priceVersion',
       'maximumCents',q->'maximumCents','externalUsd',q->'externalUsd')
   OR (cmd->>'maximumRuns')::int IS DISTINCT FROM runs
   OR (cmd->>'totalCents')::bigint IS DISTINCT FROM (q->>'maximumCents')::bigint*runs
   OR NOT cmd ? 'totalExternalUsd'
   OR (cmd->>'totalExternalUsd')::numeric IS DISTINCT FROM (q->>'externalUsd')::numeric*runs
   OR (adds AND cmd->'confirmed' IS DISTINCT FROM 'true'::jsonb)
   OR (NOT adds AND ((q->>'maximumCents')::bigint>(c.plan#>>'{quote,maximumCents}')::bigint
     OR coalesce((q->>'externalUsd')::numeric>(c.plan#>>'{quote,externalUsd}')::numeric,false)))
 THEN RETURN NULL; END IF;
 template:=j.plan||jsonb_build_object('market',c.plan->'market');
 IF NOT jobs.trackable(w,template) OR EXISTS(
   SELECT FROM jobs.visible_campaigns(w) other
   WHERE other.id<>c.id AND other.state IN ('active','paused','blocked') AND other.plan->>'scope'=j.scope_key
   AND other.plan->'purchases' ?| ARRAY(SELECT jsonb_array_elements_text(j.plan->'purchases'))
 ) THEN RETURN NULL; END IF;
 -- The original approval hash stays, so a repeated schedule response still
 -- resolves. Removing an invalid keyword leaves the schedule paused.
 UPDATE jobs.rank_campaign SET plan=template,consent=gen_random_uuid(),version=version+1,
   state=CASE WHEN reason='selection' THEN 'paused' ELSE state END,
   reason=CASE WHEN reason='selection' THEN NULL ELSE reason END
   WHERE id=c.id AND version=c.version RETURNING * INTO c;
 IF NOT FOUND THEN RETURN NULL; END IF;
 DELETE FROM jobs.keyword_order WHERE id=j.id AND state='quoted';
 PERFORM app.changed(w);
 RETURN jobs.rank_summary(c,card);
END $$;
REVOKE ALL ON FUNCTION jobs.edit_campaign(uuid,jsonb,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION jobs.change_campaign(w uuid,cmd jsonb,card jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE action_name text:=cmd->>'action'; c jobs.rank_campaign; next_ms bigint; status text;
BEGIN
 PERFORM app.lock_module(w,'keywords');
 PERFORM app.lock_management(w,false);
 IF action_name='schedule' THEN
   RETURN jobs.schedule_rankings(w,cmd,card,(cmd#>>'{offer,id}')::uuid);
 ELSIF action_name='edit' THEN
   RETURN jobs.edit_campaign(w,cmd,card);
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
