-- Reuse the private scope of team files. A session can cover more sites than its grant.
CREATE FUNCTION app.organization_export_access(team uuid,area text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN area IN ('team.spending','team.activity') THEN app.team_export_access(team,area)
 ELSE jsonb_build_object('member',app.org_stamp(m),'modules',app.report_modules(team),
   'rights',ARRAY(SELECT DISTINCT r.area||':'||r.need FROM app.grant_opening r
     WHERE i.granted_site IS NULL OR EXISTS(SELECT FROM app.grant_right g
       WHERE g.grant_id=app.bound_grant(i.binding) AND g.area=r.area AND g.need=r.need) ORDER BY 1),
   'sites',coalesce((SELECT jsonb_object_agg(s.site,jsonb_build_object('stamp',s.stamp,
       'modules',app.report_modules(team,s.site),'closure',app.closure_state(s.site)))
     FROM app.authority(i.actor,NULL) s WHERE s.org=team AND (i.granted_site IS NULL OR
       (s.site,s.customer) IN (SELECT t.workspace_id,t.customer_id FROM app.connection_scope(app.bound_grant(i.binding)) t
         WHERE t.organization_id=team))), '{}')) END
 FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor AND m.organization_id=team
 WHERE m.active AND (i.granted_site IS NULL OR i.granted_org=team)
   AND coalesce(app.organization_closure(team),'archived')='archived'
$$;
REVOKE ALL ON FUNCTION app.organization_export_access(uuid,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Same rolling supplier limit as admission. The payer is never supplied by the caller.
CREATE FUNCTION jobs.analysis_fits(w uuid,supplier_cents integer) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.service_mode() IS DISTINCT FROM 'cloud' OR w IS NULL
   OR app.module_site('knowledge',false) IS DISTINCT FROM w OR app.preferences(w)->>'canBuy' IS DISTINCT FROM 'true'
   THEN RAISE insufficient_privilege; END IF;
 RETURN billing.cloud_text_fits(app.config('org')::uuid,billing.now_ms(),supplier_cents) IS TRUE;
END $$;
REVOKE ALL ON FUNCTION jobs.analysis_fits(uuid,integer) FROM PUBLIC,cf_app,cf_worker,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.analysis_fits(uuid,integer) TO cf_app;

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  -- Credit sales store zero USD. Only their uncollected answers join the shared count.
  ('billing.connect_losses_ok(uuid,bigint,text)',
   $a$WHERE p.cost_usd>0 AND ($a$,
   $b$WHERE (p.cost_usd>0 OR (s.supplier='seranking' AND p.state='answered' AND p.used_credits>0)) AND ($b$),
  ('billing.connect_losses_ok(uuid,bigint,text)',
   $a$AND (s.product IN ('text','agent','visibility','visibility_app')$a$,
   $b$AND (s.supplier='seranking' OR s.product IN ('text','agent','visibility','visibility_app')$b$),
  ('billing.connect_losses_ok(uuid,bigint,text)',
   $a$wanted IN ('text','agent','visibility','visibility_app','marketLinks')$a$,
   $b$wanted IN ('text','agent','visibility','visibility_app','marketLinks','seranking')$b$),
  -- Both suppliers sell keywordMetrics. Keep the existing rules for USD orders.
  ('billing.connect_link_status(uuid,uuid,text,jsonb)',
   $a$billing.connect_losses_ok(gid,at_ms,o->>'product')$a$,
   $b$billing.connect_losses_ok(gid,at_ms,CASE WHEN o->>'supplier'='seranking' THEN 'seranking' ELSE o->>'product' END)$b$),
  ('billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer)',
   $a$billing.connect_losses_ok(gid,at_ms,p_product)$a$,
   $b$billing.connect_losses_ok(gid,at_ms,CASE WHEN p_supplier='seranking' THEN 'seranking' ELSE p_product END)$b$),
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
   $a$billing.connect_losses_ok(gid,billing.now_ms(),s.product)$a$,
   $b$billing.connect_losses_ok(gid,billing.now_ms(),CASE WHEN s.supplier='seranking' THEN 'seranking' ELSE s.product END)$b$),
  ('billing.connect_sale_ready(uuid)',
   $a$billing.connect_losses_ok(g.id,billing.now_ms(),s.product)$a$,
   $b$billing.connect_losses_ok(g.id,billing.now_ms(),CASE WHEN s.supplier='seranking' THEN 'seranking' ELSE s.product END)$b$),
  -- Old organization files without a scope fail closed. export_content calls export_find for every part.
  ('app.export_open(uuid,uuid,text,text,text)',
   $a$CASE WHEN kind_name IN ('team.spending','team.activity') THEN app.team_export_access(team,kind_name) END$a$,
   $b$CASE WHEN team IS NOT NULL THEN app.organization_export_access(team,kind_name) END$b$),
  ('app.export_close(uuid,integer)',
   $a$x.kind NOT IN ('team.spending','team.activity')
     OR x.team_access=app.team_export_access(x.organization_id,x.kind)$a$,
   $b$x.organization_id IS NULL OR x.team_access=app.organization_export_access(x.organization_id,x.kind)$b$),
  ('app.export_find(uuid,uuid,uuid)',
   $a$f.kind NOT IN ('team.spending','team.activity')
     OR app.team_export_access(team,f.kind) @> f.team_access$a$,
   $b$f.organization_id IS NULL OR app.organization_export_access(team,f.kind) @> f.team_access$b$),
  -- Reserve one extra step and instruction only for the current unanswered question.
  ('data.task_instruct(uuid,uuid,text,uuid,integer)',
   $a$IF jsonb_array_length(coalesce(b.body->'userInstructions','[]'::jsonb))>=50
    OR (SELECT count(*) FROM data.task_step WHERE workspace_id=w AND package_id=task)>=200
 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;$a$,
   $b$IF jsonb_array_length(coalesce(b.body->'userInstructions','[]'::jsonb))>=50
    OR (SELECT max(seq) FROM data.task_step WHERE workspace_id=w AND package_id=task)>=200 THEN
   IF reply IS NULL OR jsonb_array_length(b.body->'userInstructions')>=51
      OR EXISTS(SELECT FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=task AND t.seq>reply
        AND (t.seq>200 OR t.kind='asked' OR (t.actor LIKE 'user:%'
          AND t.kind NOT IN ('claimed','noted','submitted','withdrawn','linked'))))
     THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 END IF;$b$),
  ('data.task_instruct(uuid,uuid,text,uuid,integer)',
   $a$v:=data.write_brief(w,task,'instruction',body,v,actor_ref,at_ms);$a$,
   $b$IF octet_length(body::text)>65536 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 v:=data.write_brief(w,task,'instruction',body,v,actor_ref,at_ms);$b$),
  ('data.write_step(uuid,uuid,text,text,text,text,text,uuid,text,text,integer,bigint,integer,jsonb)',
   $a$IF n>200 THEN RETURN NULL; END IF;$a$,
   $b$IF n>200 AND (n=201 AND step_kind='answered' AND actor_ref LIKE 'user:%' AND reply IS NOT NULL) IS NOT TRUE
   THEN RETURN NULL; END IF;
 IF step_kind='asked' AND (SELECT jsonb_array_length(b.body->'userInstructions') FROM data.work_brief b
   WHERE b.workspace_id=w AND b.package_id=task ORDER BY b.version DESC LIMIT 1)>50 THEN RETURN NULL; END IF;$b$),
  ('app.signup_requests()',
   $a$'createdAt',r.created_at,$a$,
   $b$'createdAt',r.created_at,'expiresAt',r.expires_at,$b$)
 ) changes(fn,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.fn::regprocedure),E'\r\n',E'\n');
   edit.marker:=replace(edit.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.fn;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;

-- Only the current budget view and initial counters use client_month.
-- Keep the captured amount. Split a batch by receipt date only when receipts cover it exactly.
CREATE FUNCTION billing.client_spent(team uuid,orders uuid[],kind text,start_ms bigint,local_ms bigint,amount bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN count(*)>0 AND count(*)=count(c.settled_at) AND sum(c.charged)=amount
   THEN coalesce(sum(c.charged) FILTER(WHERE c.settled_at>=start_ms),0)::bigint
   WHEN local_ms>=start_ms THEN amount ELSE 0 END
 FROM billing.connect_order c WHERE c.organization_id=team AND c.id=ANY(orders)
   AND (c.source=kind OR (kind='visibility' AND c.source='visibility_app'))
$$;
REVOKE ALL ON FUNCTION billing.client_spent(uuid,uuid[],text,bigint,bigint,bigint) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE FUNCTION billing.client_discovery_orders(team uuid,task uuid,kind text,plan jsonb) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN kind='fanout' THEN ARRAY(
   SELECT c.id FROM generate_series(0,coalesce(jsonb_array_length(plan->'prompts'),60)-1) i
   JOIN billing.connect_order c ON c.id=data.discovery_meter(task,i)
   WHERE c.organization_id=team AND c.source='discovery' AND c.text_intent->>'task'=task::text)
 WHEN kind='target_check' AND plan IS NOT NULL THEN array_append(ARRAY(
   SELECT r.operation FROM data.relay_orders(plan) r),task)
 ELSE ARRAY[task] END
$$;
REVOKE ALL ON FUNCTION billing.client_discovery_orders(uuid,uuid,text,jsonb) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE OR REPLACE FUNCTION billing.client_month(team uuid,cap uuid,start_ms bigint)
RETURNS TABLE(site uuid,client uuid,held bigint,spent bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.workspace_id,o.customer_id,0::bigint,j.amount::bigint FROM billing.journal j JOIN jobs.operation o
   ON o.id=j.operation_id AND o.workspace_id=j.workspace_id
 WHERE o.organization_id=team AND j.entry='capture' AND j.created_at>=start_ms
 UNION ALL
 SELECT o.workspace_id,o.customer_id,j.amount,0 FROM billing.journal j JOIN jobs.operation o
   ON o.id=j.operation_id AND o.workspace_id=j.workspace_id
 WHERE o.organization_id=team AND j.entry='reserve' AND j.amount>0
   AND NOT EXISTS(SELECT FROM billing.journal r WHERE r.operation_id=o.id AND r.entry<>'reserve')
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN CASE WHEN o.plan#>>'{quote,channel}'='selfhost' AND o.sent_at IS NOT NULL
     THEN coalesce((o.receipt->>'costCents')::integer,o.exposure) ELSE o.charged END ELSE 0 END
 FROM billing.keyword_hold h JOIN jobs.keyword_order o ON o.id=h.order_id
 LEFT JOIN billing.connect_order c ON c.id=o.id AND c.organization_id=team AND c.source='keyword'
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR coalesce(c.settled_at,o.settled_at)>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN billing.market_cost(o) ELSE 0 END
 FROM billing.market_hold h JOIN jobs.market_order o ON o.id=h.order_id
 LEFT JOIN billing.connect_order c ON c.id=o.id AND c.organization_id=team AND c.source='market'
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR coalesce(c.settled_at,o.settled_at)>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN billing.check_cost(o) ELSE 0 END
 FROM billing.check_hold h JOIN jobs.check_order o ON o.id=h.order_id
 LEFT JOIN billing.connect_order c ON c.id=o.id AND c.organization_id=team AND c.source='check'
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR coalesce(c.settled_at,o.settled_at)>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN billing.local_volume_cost(o) ELSE 0 END
 FROM billing.local_volume_hold h JOIN jobs.local_volume_order o ON o.id=h.order_id
 LEFT JOIN billing.connect_order c ON c.id=o.id AND c.organization_id=team AND c.source='local_volume'
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR coalesce(c.settled_at,o.settled_at)>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN billing.client_spent(team,
     billing.client_discovery_orders(team,o.id,o.kind,o.plan),
     'discovery',start_ms,h.settled_at,h.captured) ELSE 0 END
 FROM billing.discovery_hold h JOIN data.discovery_task o ON o.id=h.task_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN coalesce(o.charged_cents,h.amount) ELSE 0 END
 FROM billing.agent_hold h JOIN jobs.agent_run o ON o.id=h.run_id
 LEFT JOIN billing.connect_order c ON c.id=o.id AND c.organization_id=team AND c.source='agent'
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR coalesce(c.settled_at,o.settled_at)>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN billing.client_spent(team,
     ARRAY(SELECT data.exploration_reference(o.id,p->>'provider') FROM jsonb_array_elements(o.providers) p),
     'visibility',start_ms,coalesce(h.settled_at,o.finished_at),coalesce(h.captured,o.charged_cents,h.amount)) ELSE 0 END
 FROM billing.visibility_exploration_hold h JOIN data.visibility_exploration o ON o.id=h.exploration_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN coalesce(h.captured,o.charged_cents,h.amount) ELSE 0 END
 FROM billing.visibility_hold h JOIN data.visibility_run o ON o.id=h.run_id
 LEFT JOIN billing.connect_order c ON c.id=o.id AND c.organization_id=team AND c.source='visibility'
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0 AND (NOT h.settled OR coalesce(c.settled_at,h.settled_at,o.finished_at)>=start_ms)
 UNION ALL
 SELECT o.workspace_id,o.customer_id,CASE WHEN NOT h.settled THEN h.amount ELSE 0 END,
   CASE WHEN h.settled THEN billing.client_spent(team,
     ARRAY(SELECT v.order_id FROM billing.connect_visibility v WHERE v.batch_id=o.id),
     'visibility',start_ms,h.settled_at,h.captured) ELSE 0 END
 FROM billing.visibility_batch_hold h JOIN jobs.visibility_batch o ON o.id=h.batch_id
 WHERE h.budget=cap AND h."window"='monthly' AND h.amount>0
 UNION ALL
 SELECT d.workspace_id,d.customer_id,0,billing.client_spent(team,
   billing.client_discovery_orders(team,d.id,d.kind,NULL),'discovery',start_ms,d.finished_at,d.charged_cents)
 FROM billing.discovery_archive d WHERE d.organization_id=team
 UNION ALL
 SELECT a.workspace_id,a.customer_id,CASE WHEN a.settled_at IS NULL THEN a.maximum_cents ELSE 0 END,
   CASE WHEN a.settled_at IS NOT NULL THEN coalesce(a.cost_cents,a.maximum_cents) ELSE 0 END
 FROM jobs.area_run a LEFT JOIN billing.connect_order c ON c.id=a.id AND c.organization_id=team AND c.source='area'
 WHERE a.organization_id=team AND (a.settled_at IS NULL OR coalesce(c.settled_at,a.settled_at)>=start_ms)
   AND a.holds @> jsonb_build_array(jsonb_build_object('id',cap))
 UNION ALL
 SELECT j.workspace_id,j.customer_id,CASE WHEN j.settled_at IS NULL THEN j.maximum_cents ELSE 0 END,
   CASE WHEN j.settled_at IS NOT NULL THEN coalesce(j.charged_cents,j.maximum_cents) ELSE 0 END
 FROM jobs.company_brief j LEFT JOIN billing.connect_order c ON c.id=j.id AND c.organization_id=team AND c.source='text'
 WHERE j.organization_id=team AND (j.settled_at IS NULL OR coalesce(c.settled_at,j.settled_at)>=start_ms)
   AND j.holds @> jsonb_build_array(jsonb_build_object('budget',cap))
$$;
