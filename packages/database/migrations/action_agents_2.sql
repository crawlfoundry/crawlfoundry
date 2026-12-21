-- Action Center agents, second step (ADR 0012). Organization time zone, the
-- run record and team in the agenda, lease-bound evidence reads, tasks created
-- by strategists and watchers, Search Console measurement, MCP proposers on
-- app.work_proposer and replays that return their result. Purely additive:
-- new functions, CREATE OR REPLACE of earlier ones and one recreated table
-- function (jobs.agent_schedule) with more columns.

-- Organization time zone ------------------------------------------------------------

CREATE FUNCTION app.set_time_zone(team uuid,zone text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb; old text;
BEGIN
 IF session_user<>'cf_app' OR team IS NULL OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
 THEN RAISE insufficient_privilege; END IF;
 card:=app.org_info(team);
 IF card IS NULL OR card->>'role' NOT IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 SELECT time_zone INTO STRICT old FROM app.organization WHERE id=team FOR UPDATE;
 IF zone IS NULL OR zone !~ '^[A-Za-z0-9_+/-]{1,64}$' OR NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=zone)
 THEN RETURN jsonb_build_object('status','invalid','timeZone',old); END IF;
 IF old=zone THEN RETURN jsonb_build_object('status','same','timeZone',old); END IF;
 UPDATE app.organization SET time_zone=zone,revision=revision+1 WHERE id=team;
 PERFORM pg_notify('cf_changes','');
 RETURN jsonb_build_object('status','changed','timeZone',zone);
END $$;

CREATE OR REPLACE FUNCTION app.agent_overview(team uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE card jsonb; who text; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); costs boolean;
BEGIN
 IF session_user<>'cf_app' THEN RAISE insufficient_privilege; END IF;
 card:=app.org_info(team);
 SELECT p.actor INTO who FROM app.identity() p WHERE p.granted_site IS NULL;
 IF card IS NULL OR who IS NULL OR NOT app.agents_enabled(team) THEN RAISE insufficient_privilege; END IF;
 costs:=app.agent_costs(team,who);
 RETURN jsonb_build_object('organizationId',team,
   'canManage',card->>'role' IN ('owner','admin') OR card->>'level'='manage',
   'costs',costs,
   'timeZone',(SELECT o.time_zone FROM app.organization o WHERE o.id=team),
   'environment',app.environment_card(team),
   'agents',coalesce((SELECT jsonb_agg(app.agent_card(a)||jsonb_build_object(
       'monthUsedCents',CASE WHEN costs THEN jobs.agent_used(a.id,at_ms) END,
       'lastRunAt',(SELECT max(r.created_at) FROM jobs.agent_run r WHERE r.agent_id=a.id)) ORDER BY a.created_at,a.id)
     FROM app.agent a WHERE a.organization_id=team AND a.state<>'removed'
       AND (a.workspace_id IS NULL OR EXISTS(SELECT FROM app.authority(who,a.workspace_id) s WHERE s.org=team))),'[]'::jsonb),
   'siteCaps',coalesce((SELECT jsonb_agg(jsonb_build_object('workspaceId',c.workspace_id,'monthlyCents',c.monthly_cents)
       ORDER BY c.workspace_id)
     FROM app.agent_site_cap c WHERE costs AND c.organization_id=team
       AND EXISTS(SELECT FROM app.authority(who,c.workspace_id) s WHERE s.org=team)),'[]'::jsonb));
END $$;

-- Task origin: packages of agents name the agent as requester ------------------------

CREATE OR REPLACE FUNCTION data.task_origin(w uuid,task uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH k AS (
   SELECT p.creator,CASE
     WHEN EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=w AND e.package_id=task) THEN 'site_audit'
     WHEN EXISTS(SELECT FROM data.search_evidence e WHERE e.workspace_id=w AND e.package_id=task) THEN 'search_console'
     WHEN p.creator ~ '^agent:' THEN coalesce((SELECT b.body#>>'{origin,kind}' FROM data.work_brief b
       WHERE b.workspace_id=w AND b.package_id=task ORDER BY b.version LIMIT 1),'agent')
     ELSE (SELECT CASE d.source WHEN 'ranking' THEN 'rankings' WHEN 'gap' THEN 'competitors' WHEN 'market' THEN 'market'
        ELSE 'backlinks' END FROM data.data_evidence d WHERE d.workspace_id=w AND d.package_id=task ORDER BY d.baseline DESC LIMIT 1)
   END AS kind
   FROM data.work_package p WHERE p.workspace_id=w AND p.id=task
 )
 SELECT jsonb_build_object('kind',coalesce(kind,'user'),
   'requester',CASE WHEN creator ~ '^agent:[0-9a-f-]{36}$' THEN creator WHEN kind IS NULL THEN 'user:'||creator
     ELSE 'source:'||kind END) FROM k
$$;

-- What the page and a proposer may see of a brief.
CREATE FUNCTION data.brief_summary(body jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('goal',body->'goal','rationale',body->'rationale',
   'affected',coalesce(body->'affected','[]'::jsonb),'acceptance',coalesce(body->'acceptance','[]'::jsonb),
   'userInstructions',coalesce(body->'userInstructions','[]'::jsonb),
   'knowledge',coalesce((SELECT jsonb_agg(x->'topic') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(body->'knowledge')='array'
     THEN body->'knowledge' ELSE '[]'::jsonb END) x WHERE jsonb_typeof(x->'topic')='string'),'[]'::jsonb),
   'verify',coalesce(body->'verify',jsonb_build_object('method','none')))
$$;

-- Worker: schedule, wakes, price and agenda --------------------------------------------

-- lastRunAt counts scheduled platform runs only. A wake does not use up the next slot.
DROP FUNCTION jobs.agent_schedule();
CREATE FUNCTION jobs.agent_schedule() RETURNS TABLE(agent_id uuid,organization_id uuid,workspace_id uuid,type text,role text,
  pace text,last_run_at bigint,last_any_run_at bigint,model jsonb,time_zone text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN QUERY SELECT a.id,a.organization_id,s.id,a.type,a.role,a.pace,
   (SELECT max(r.created_at) FROM jobs.agent_run r WHERE r.agent_id=a.id AND r.workspace_id=s.id
     AND r.wake_id IS NULL AND r.runner='platform'),
   (SELECT max(r.created_at) FROM jobs.agent_run r WHERE r.agent_id=a.id AND r.workspace_id=s.id),
   app.agent_card(a)->'model',o.time_zone
 FROM app.agent a JOIN app.organization o ON o.id=a.organization_id
 JOIN app.workspace s ON s.organization_id=a.organization_id AND (a.workspace_id IS NULL OR a.workspace_id=s.id)
 WHERE a.state='active' AND app.agents_enabled(a.organization_id)
 ORDER BY a.id,s.id;
END $$;

CREATE OR REPLACE FUNCTION jobs.open_wakes(lim integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN coalesce((SELECT jsonb_agg(jobs.wake_card(k)||jsonb_build_object('workspaceId',k.workspace_id,
     'model',(SELECT app.agent_card(a)->'model' FROM app.agent a WHERE a.id=k.target_agent),
     'assignment',CASE WHEN jsonb_typeof(b.body->'assignment')='object' THEN b.body->'assignment' END,
     'briefVersion',b.version) ORDER BY k.requested_at,k.id)
   FROM (SELECT * FROM jobs.task_wake k WHERE k.state='open' ORDER BY k.requested_at,k.id
     LIMIT least(greatest(coalesce(lim,20),1),200)) k
   LEFT JOIN LATERAL (SELECT x.version,x.body FROM data.work_brief x WHERE x.workspace_id=k.workspace_id AND x.package_id=k.package_id
     ORDER BY x.version DESC LIMIT 1) b ON true),'[]'::jsonb);
END $$;

-- Wallet price version and balance of a website's organization. The channel
-- (cloud, connect, selfhost) comes from the provider settings of the core.
CREATE FUNCTION jobs.agent_price(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM data.worker_only();
 RETURN (SELECT jsonb_build_object('workspaceId',s.id,'organizationId',s.organization_id,'customerId',s.customer_id,
     'priceVersion',l.price_version,'balanceCents',l.balance,'reservedCents',l.reserved,
     'availableCents',CASE WHEN l.organization_id IS NOT NULL THEN l.balance-l.reserved END)
   FROM app.workspace s LEFT JOIN billing.wallet l ON l.organization_id=s.organization_id WHERE s.id=w);
END $$;

-- The run record lets any worker process continue a run. The team lists every
-- agent of the website with its model policy.
CREATE OR REPLACE FUNCTION data.run_agenda(run uuid,gen integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); since bigint;
BEGIN
 SELECT coalesce(max(x.created_at),0) INTO since FROM jobs.agent_run x
 WHERE x.agent_id=r.agent_id AND x.workspace_id=r.workspace_id AND x.id<>r.id AND x.created_at<=r.created_at;
 RETURN jsonb_build_object('workspaceId',r.workspace_id,'agent',(SELECT app.agent_card(a) FROM app.agent a WHERE a.id=r.agent_id),
   'domain',(SELECT domain FROM app.workspace WHERE id=r.workspace_id),
   'run',jsonb_build_object('runId',r.id,'packageId',r.package_id,'wakeId',r.wake_id,'provider',r.provider,'model',r.model,
     'chosenBy',r.chosen_by,'connectionId',r.connection_id,'maximumCents',r.maximum_cents,
     'spentCents',(SELECT coalesce(sum(t.cost_cents),0)::integer FROM data.task_step t
       WHERE t.workspace_id=r.workspace_id AND t.run_id=r.id),
     'priceVersion',r.price_version,'playbookVersion',r.playbook_version,'knowledgeVersion',r.knowledge_version,
     'briefVersion',r.brief_version,'generation',r.generation,'leaseUntil',r.lease_until,'createdAt',r.created_at),
   'team',coalesce((SELECT jsonb_agg(app.agent_card(a) ORDER BY a.created_at,a.id) FROM app.agent a
     WHERE a.organization_id=r.organization_id AND a.state<>'removed'
       AND (a.workspace_id IS NULL OR a.workspace_id=r.workspace_id)),'[]'::jsonb),
   'tasks',coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',p.id,'createdAt',p.created_at,'fingerprint',p.fingerprint,
       'origin',data.task_origin(r.workspace_id,p.id),
       'brief',(SELECT data.brief_card(b) FROM data.work_brief b WHERE b.workspace_id=r.workspace_id AND b.package_id=p.id
         ORDER BY b.version DESC LIMIT 1),
       'steps',coalesce((SELECT jsonb_agg(data.step_card(t,true) ORDER BY t.seq) FROM (SELECT * FROM data.task_step t
         WHERE t.workspace_id=r.workspace_id AND t.package_id=p.id ORDER BY t.seq DESC LIMIT 20) t),'[]'::jsonb))
     ORDER BY p.created_at,p.id)
     FROM data.work_package p WHERE p.workspace_id=r.workspace_id AND p.decision IS NULL AND (r.package_id IS NULL OR p.id=r.package_id)
       AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=p.workspace_id AND d.fingerprint=p.fingerprint
         AND d.revoked_at IS NULL)),'[]'::jsonb),
   'dismissals',coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',d.package_id,'code',d.code,'note',d.note,'at',d.at,
       'until',d.until,'source',d.source) ORDER BY d.at)
     FROM data.work_dismissal d WHERE d.workspace_id=r.workspace_id AND d.at>since),'[]'::jsonb));
END $$;

-- Worker: stored evidence of the run's own website ----------------------------------------

CREATE FUNCTION data.url_variants(urls text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(array_agg(DISTINCT v),'{}') FROM unnest(urls) u
 CROSS JOIN LATERAL unnest(ARRAY[btrim(u),rtrim(btrim(u),'/'),rtrim(btrim(u),'/')||'/']) v WHERE length(v) BETWEEN 1 AND 1100
$$;

CREATE FUNCTION data.evidence_audit(w uuid,host text,target_url text,n integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE a data.audit; target_path text;
BEGIN
 SELECT * INTO a FROM data.audit x WHERE x.workspace_id=w ORDER BY x.checked_at DESC,x.revision DESC LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('kind','site_audit','audit',NULL,'findings','[]'::jsonb,'page',NULL); END IF;
 target_path:=CASE WHEN target_url IS NOT NULL THEN coalesce(nullif(regexp_replace(target_url,'^https?://[^/]+',''),''),'/') END;
 RETURN jsonb_build_object('kind','site_audit',
   'audit',jsonb_build_object('auditId',a.id,'checkedAt',a.checked_at,'coverage',a.coverage,'pagesChecked',a.pages_checked,
     'findingCount',a.finding_count,'warningCount',a.warning_count),
   'findings',coalesce((SELECT jsonb_agg(jsonb_build_object('code',f.code,'pages',f.pages,'examples',to_jsonb(f.examples))
       ORDER BY f.pages DESC,f.code)
     FROM (SELECT i.code,count(*)::integer AS pages,(array_agg(left('https://'||host||u.path,500) ORDER BY p.ordinal))[1:3] AS examples
       FROM data.audit_page p CROSS JOIN LATERAL unnest(p.issues) i(code)
       JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
       WHERE p.workspace_id=w AND p.audit_id=a.id GROUP BY i.code ORDER BY count(*) DESC,i.code LIMIT n) f),'[]'::jsonb),
   'page',(SELECT jsonb_build_object('url',left('https://'||host||u.path,1100),'status',p.status,'issues',to_jsonb(p.issues),
       'incoming',p.incoming,'outgoing',p.outgoing,'facts',CASE WHEN octet_length(p.facts::text)<=8192 THEN p.facts END)
     FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
     WHERE p.workspace_id=w AND p.audit_id=a.id AND u.path=target_path ORDER BY p.ordinal LIMIT 1));
END $$;

CREATE FUNCTION data.evidence_rankings(w uuid,pattern text,n integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('kind','rankings','keywords',coalesce(jsonb_agg(x.item ORDER BY x.pos NULLS LAST,x.phrase),'[]'::jsonb))
 FROM (SELECT k.phrase,l."position" AS pos,jsonb_build_object('keywordId',k.id,'phrase',left(k.phrase,200),'market',k.market,
     'language',k.language,'device',k.device,'position',l."position",'previousPosition',l.prev_position,
     'observedAt',l.observed_at,'previousObservedAt',l.prev_observed_at,
     'landing',(SELECT left(s.landing,1100) FROM data.keyword_reading s WHERE s.workspace_id=w AND s.keyword_id=k.id AND s.kind='serp'
       AND s.observed_at=l.observed_at AND s.profile=l.profile LIMIT 1),
     'volume',(SELECT CASE WHEN jsonb_typeof(m.value->'volume')='number' THEN m.value->'volume' END FROM data.keyword_reading m
       WHERE m.workspace_id=w AND m.keyword_id=k.id AND m.kind='metrics' ORDER BY m.observed_at DESC LIMIT 1)) AS item
   FROM data.keyword k
   LEFT JOIN LATERAL (SELECT * FROM data.rank_latest r WHERE r.workspace_id=w AND r.keyword_id=k.id
     ORDER BY r.observed_at DESC LIMIT 1) l ON true
   WHERE k.workspace_id=w AND k.tracked AND (pattern IS NULL OR lower(k.phrase) LIKE pattern)
   ORDER BY l."position" NULLS LAST,k.phrase LIMIT n) x
$$;

CREATE FUNCTION data.search_metrics(clicks numeric,impressions numeric,position_sum numeric,positioned numeric) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('clicks',coalesce(clicks,0),'impressions',coalesce(impressions,0),
   'ctr',CASE WHEN coalesce(impressions,0)>0 THEN round(least(clicks/impressions,1),4) ELSE 0 END,
   'position',CASE WHEN coalesce(positioned,0)>0 THEN greatest(round(position_sum/positioned,1),1) END)
$$;

CREATE FUNCTION data.evidence_search(w uuid,target_url text,pattern text,n integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.search_row_set; variants text[]:=data.url_variants(ARRAY[target_url]);
BEGIN
 SELECT * INTO s FROM data.search_row_set x WHERE x.workspace_id=w AND x.state='active'
 ORDER BY (x.span=28) DESC,x.fetched_at DESC LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('kind','search_console','period',NULL,'rows','[]'::jsonb); END IF;
 RETURN jsonb_build_object('kind','search_console',
   'period',jsonb_build_object('span',s.span,'from',s.period_from,'to',s.period_to,'previousFrom',s.previous_from,
     'previousTo',s.previous_to,'fetchedAt',s.fetched_at),
   'rows',coalesce((SELECT jsonb_agg(jsonb_build_object('dimension',x.dimension,'key',left(x.key,300),'page',nullif(left(x.page,1100),''),
       'current',data.search_metrics(x.clicks,x.impressions,(x.position*x.impressions)::numeric,CASE WHEN x.position IS NOT NULL THEN x.impressions END),
       'previous',CASE WHEN x.prev_clicks IS NOT NULL THEN data.search_metrics(x.prev_clicks,x.prev_impressions,
         (x.prev_position*x.prev_impressions)::numeric,CASE WHEN x.prev_position IS NOT NULL THEN x.prev_impressions END) END)
       ORDER BY x.clicks DESC,x.impressions DESC,x.key,x.page)
     FROM (SELECT * FROM data.search_row r WHERE r.run_id=s.id AND CASE
         WHEN target_url IS NOT NULL THEN r.dimension='queryPage' AND r.page=ANY(variants)
           AND (pattern IS NULL OR lower(r.key) LIKE pattern)
         WHEN pattern IS NOT NULL THEN r.dimension='query' AND lower(r.key) LIKE pattern
         ELSE r.dimension='page' END
       ORDER BY r.clicks DESC,r.impressions DESC,r.key,r.page LIMIT n) x),'[]'::jsonb));
END $$;

CREATE FUNCTION data.evidence_competitors(w uuid,rival text,n integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('kind','competitors',
   'competitors',coalesce((SELECT jsonb_agg(jsonb_build_object('host',c.host,'label',c.label,'state',c.state,'keywords',c.keywords,
       'shared',c.shared,'top10',c.top10,'overlap',c.overlap,'visibility',c.visibility)
       ORDER BY (c.state='confirmed') DESC,c.shared DESC,c.keywords DESC,c.host)
     FROM (SELECT * FROM data.competitor c WHERE c.workspace_id=w AND c.state<>'hidden'
       ORDER BY (c.state='confirmed') DESC,c.shared DESC,c.keywords DESC,c.host LIMIT n) c),'[]'::jsonb),
   'ahead',CASE WHEN rival IS NOT NULL THEN coalesce((SELECT jsonb_agg(jsonb_build_object('phrase',left(x.phrase,200),
       'position',x.own,'rivalPosition',x.theirs,'rivalUrl',left(x.url,1100)) ORDER BY x.theirs,x.phrase)
     FROM (SELECT k.phrase,l."position" AS own,min(h.organic) AS theirs,min(h.url) AS url
       FROM data.keyword k
       JOIN LATERAL (SELECT * FROM data.rank_latest r WHERE r.workspace_id=w AND r.keyword_id=k.id
         ORDER BY r.observed_at DESC LIMIT 1) l ON true
       JOIN data.rank_hit h ON h.workspace_id=w AND h.keyword_id=k.id AND h.day=l.day AND h.profile=l.profile
         AND h.organic IS NOT NULL AND regexp_replace(lower(h.host),'^www\.','')=rival
       WHERE k.workspace_id=w AND k.tracked
       GROUP BY k.id,k.phrase,l."position" HAVING min(h.organic)<coalesce(l."position",1000)
       ORDER BY min(h.organic),k.phrase LIMIT n) x),'[]'::jsonb) END)
$$;

CREATE FUNCTION data.evidence_domain(w uuid,n integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE s app.workspace; d data.domain_profile;
BEGIN
 SELECT * INTO STRICT s FROM app.workspace WHERE id=w;
 SELECT * INTO d FROM data.domain_profile x WHERE x.organization_id=s.organization_id AND x.customer_id=s.customer_id AND x.domain=s.domain;
 IF NOT FOUND THEN RETURN jsonb_build_object('kind','domain_profile','profile',NULL); END IF;
 RETURN jsonb_build_object('kind','domain_profile','profile',jsonb_build_object('domain',d.domain,'updatedAt',d.updated_at,'stale',d.stale,
   'metrics',coalesce((SELECT jsonb_agg(jsonb_build_object('metric',m.metric,'market',m.market_key,'day',m.day,'value',m.value)
       ORDER BY m.metric,m.market_key)
     FROM (SELECT DISTINCT ON (x.metric,x.market_key) x.metric,x.market_key,x.day,x.value FROM data.domain_metric x
       WHERE x.profile_id=d.id ORDER BY x.metric,x.market_key,x.day DESC LIMIT n) m),'[]'::jsonb),
   'entities',coalesce((SELECT jsonb_object_agg(e.kind,e.total) FROM (SELECT x.kind,count(*) AS total FROM data.domain_entity x
     WHERE x.profile_id=d.id AND x.state='current' GROUP BY x.kind) e),'{}'::jsonb),
   'top',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',e.kind,'key',left(e.key,300),'lastSeen',e.last_seen,
       'value',CASE WHEN octet_length(e.value::text)<=500 THEN e.value END) ORDER BY e.kind,e.seen_count DESC,e.key)
     FROM (SELECT x.*,row_number() OVER (PARTITION BY x.kind ORDER BY x.seen_count DESC,x.last_seen DESC,x.key) AS rank
       FROM data.domain_entity x WHERE x.profile_id=d.id AND x.state='current' AND x.kind IN ('keyword','rival','referrer','page')) e
     WHERE e.rank<=10),'[]'::jsonb)));
END $$;

-- One read of stored data for the run's website. The website comes from the
-- run, never from an argument. Nothing is fetched from a provider.
CREATE FUNCTION data.agent_evidence(run uuid,gen integer,evidence_kind text,target_url text,search text,lim integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); n integer:=least(greatest(coalesce(lim,50),1),50); pattern text; host text;
BEGIN
 search:=nullif(btrim(left(search,200)),'');
 target_url:=nullif(btrim(left(target_url,1100)),'');
 pattern:=CASE WHEN search IS NOT NULL THEN '%'||replace(replace(replace(lower(search),'\','\\'),'%','\%'),'_','\_')||'%' END;
 SELECT domain INTO STRICT host FROM app.workspace WHERE id=r.workspace_id;
 RETURN CASE evidence_kind
   WHEN 'site_audit' THEN data.evidence_audit(r.workspace_id,host,target_url,n)
   WHEN 'rankings' THEN data.evidence_rankings(r.workspace_id,pattern,n)
   WHEN 'search_console' THEN data.evidence_search(r.workspace_id,target_url,pattern,n)
   WHEN 'competitors' THEN data.evidence_competitors(r.workspace_id,
     nullif(regexp_replace(lower(coalesce(search,'')),'^(https?://)?(www\.)?([^/:?#]*).*$','\3'),''),n)
   WHEN 'domain_profile' THEN data.evidence_domain(r.workspace_id,n)
   ELSE jsonb_build_object('kind',evidence_kind,'error','invalid') END;
END $$;

-- Worker: tasks of strategists and watchers ---------------------------------------------

-- A new package with brief version 1. A dismissed fingerprint stays locked
-- (not now included until restore_deferred). An existing one is returned.
CREATE FUNCTION data.agent_create_task(run uuid,gen integer,fingerprint_text text,origin_kind text,title text,body jsonb,at_ms bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); a app.agent; w uuid:=r.workspace_id; d data.work_dismissal; p data.work_package;
 task uuid; full_body jsonb; v integer;
BEGIN
 SELECT * INTO STRICT a FROM app.agent WHERE id=r.agent_id;
 IF a.role NOT IN ('strategist','watcher') THEN RAISE insufficient_privilege; END IF;
 title:=btrim(title);
 IF fingerprint_text IS NULL OR fingerprint_text !~ '^[a-z0-9][a-z0-9:._/-]{0,199}$'
    OR origin_kind IS NULL OR origin_kind NOT IN ('strategist','watcher','agent','site_audit','search_console','rankings',
      'competitors','backlinks','market')
    OR title IS NULL OR length(title) NOT BETWEEN 1 AND 500 OR at_ms IS NULL
    OR body IS NULL OR jsonb_typeof(body)<>'object' OR octet_length(body::text)>60000
 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.agent_task'),hashtext(w::text||fingerprint_text));
 SELECT * INTO d FROM data.work_dismissal x WHERE x.workspace_id=w AND x.fingerprint=fingerprint_text AND x.revoked_at IS NULL;
 IF FOUND THEN RETURN jsonb_build_object('status','dismissed','code',d.code,'until',d.until,'packageId',d.package_id); END IF;
 SELECT * INTO p FROM data.work_package x WHERE x.workspace_id=w AND x.fingerprint=fingerprint_text;
 IF FOUND THEN
   RETURN jsonb_build_object('status',CASE WHEN p.decision='declined' THEN 'dismissed' ELSE 'same' END,'packageId',p.id);
 END IF;
 IF (SELECT count(*) FROM data.task_step t WHERE t.workspace_id=w AND t.run_id=r.id AND t.kind='created')>=10
 THEN RETURN jsonb_build_object('status','limit'); END IF;
 full_body:=data.brief_default(origin_kind,at_ms)
   ||coalesce((SELECT jsonb_object_agg(e.key,e.value) FROM jsonb_each(body) e WHERE e.key IN ('goal','assignee','assignment',
     'evidence','rationale','affected','knowledge','constraints','acceptance','approval','budgetCapCents','verify')),'{}'::jsonb)
   ||jsonb_build_object('origin',jsonb_build_object('kind',origin_kind,'agentId',a.id,'runId',r.id,'at',at_ms));
 IF jsonb_typeof(full_body->'goal') IS DISTINCT FROM 'string' THEN full_body:=jsonb_set(full_body,'{goal}',to_jsonb(left(title,500))); END IF;
 BEGIN
   INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at) VALUES(w,'agent:'||a.id,fingerprint_text,at_ms)
   RETURNING id INTO task;
   v:=data.write_brief(w,task,'created',full_body,0,'agent:'||a.id,at_ms);
   IF v IS NULL THEN RAISE SQLSTATE 'CF011'; END IF;
   PERFORM data.write_step(w,task,'agent:'||a.id,'created',left(title,500),NULL,NULL,r.id,r.provider,r.model,NULL,at_ms);
 EXCEPTION WHEN SQLSTATE 'CF011' OR check_violation OR invalid_text_representation THEN
   RETURN jsonb_build_object('status','invalid');
 END;
 PERFORM data.agent_touch(w);
 RETURN jsonb_build_object('status','created','packageId',task,'briefVersion',v);
END $$;

-- Worker or session: Search Console values of pages in a stored row set that
-- lies completely inside [from, to]. NULL while no such set exists.
CREATE FUNCTION data.measure_search(w uuid,pages text[],from_ms bigint,to_ms bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s data.search_row_set; variants text[]; from_day date; to_day date; metrics jsonb;
BEGIN
 IF NOT (session_user='cf_worker' AND app.ready() IS TRUE) AND app.module_site('agents',false) IS DISTINCT FROM w
 THEN RAISE insufficient_privilege; END IF;
 IF w IS NULL OR pages IS NULL OR cardinality(pages) NOT BETWEEN 1 AND 50 OR from_ms IS NULL OR to_ms IS NULL OR from_ms>=to_ms
 THEN RETURN NULL; END IF;
 variants:=data.url_variants(pages);
 from_day:=(to_timestamp(from_ms/1000.0) AT TIME ZONE 'UTC')::date;
 to_day:=(to_timestamp(to_ms/1000.0) AT TIME ZONE 'UTC')::date;
 SELECT * INTO s FROM data.search_row_set x WHERE x.workspace_id=w AND x.state='active'
   AND x.period_from>=from_day AND x.period_to<=to_day
 ORDER BY (x.span=28) DESC,x.period_to DESC,x.fetched_at DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT data.search_metrics(sum(x.clicks),sum(x.impressions),sum(x.position*x.impressions)::numeric,
     sum(x.impressions) FILTER (WHERE x.position IS NOT NULL))
 INTO metrics FROM data.search_row x WHERE x.run_id=s.id AND x.dimension='page' AND x.key=ANY(variants);
 RETURN jsonb_build_object('period',jsonb_build_object('span',s.span,'from',s.period_from,'to',s.period_to),
   'metrics',metrics,
   'terms',coalesce((SELECT jsonb_agg(jsonb_build_object('term',left(t.key,200),'position',t.pos,'clicks',t.clicks,'pageOne',t.pos<=10)
       ORDER BY t.clicks DESC,t.impressions DESC,t.key)
     FROM (SELECT x.key,sum(x.clicks) AS clicks,sum(x.impressions) AS impressions,
         least(greatest(round((sum(x.position*x.impressions)/nullif(sum(x.impressions),0))::numeric,1),1),100) AS pos
       FROM data.search_row x WHERE x.run_id=s.id AND x.dimension='queryPage' AND x.page=ANY(variants) AND x.position IS NOT NULL
       GROUP BY x.key ORDER BY sum(x.clicks) DESC,sum(x.impressions) DESC,x.key LIMIT 100) t WHERE t.pos IS NOT NULL),'[]'::jsonb));
END $$;

-- MCP proposers (app.work_proposer) ------------------------------------------------------

-- The proposer grant of the current credential for this website, else NULL.
CREATE FUNCTION app.proposer_site(w uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id FROM app.identity() i JOIN app.access_grant g ON i.binding='grant:'||g.id::text
 JOIN app.work_proposer p ON p.grant_id=g.id
 WHERE session_user='cf_app' AND w IS NOT NULL AND i.granted_site=w AND g.workspace_id=w
   AND app.agents_enabled(g.organization_id)
   AND EXISTS(SELECT FROM app.authority(g.user_id,w) a WHERE a.org=g.organization_id AND a.writable)
 LIMIT 1
$$;

CREATE FUNCTION app.proposer_grant(w uuid) RETURNS app.access_grant
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant;
BEGIN
 SELECT * INTO g FROM app.access_grant WHERE id=app.proposer_site(w);
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN g;
END $$;

-- Ends a claimed external run without money. Caller holds the run lock.
CREATE FUNCTION jobs.close_proposer_run(r jobs.agent_run,final text,note_text text,at_ms bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.agent_run SET state=final,charged_cents=0,settled_at=at_ms,finished_at=at_ms,lease_until=NULL WHERE id=r.id;
 IF r.package_id IS NOT NULL AND EXISTS(SELECT FROM data.work_package p WHERE p.workspace_id=r.workspace_id AND p.id=r.package_id) THEN
   PERFORM data.write_step(r.workspace_id,r.package_id,r.actor,'handedBack',
     coalesce(nullif(left(btrim(note_text),500),''),CASE final WHEN 'expired' THEN 'Claim expired' WHEN 'failed' THEN 'Gave up'
       ELSE 'Released' END),NULL,NULL,r.id,NULL,NULL,NULL,at_ms);
 END IF;
 PERFORM data.agent_touch(r.workspace_id);
END $$;

-- Open tasks a proposer may take: no decision, no deferral, no platform run.
-- Only the brief summary, never the raw brief, and no costs.
CREATE FUNCTION data.proposer_agenda(w uuid,lim integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=app.proposer_grant(w); at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 RETURN jsonb_build_object('workspaceId',w,'domain',(SELECT domain FROM app.workspace WHERE id=w),
   'tasks',coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',p.id,'createdAt',p.created_at,
       'requester',data.task_origin(w,p.id)->'requester',
       'brief',(SELECT data.brief_summary(b.body)||jsonb_build_object('version',b.version) FROM data.work_brief b
         WHERE b.workspace_id=w AND b.package_id=p.id ORDER BY b.version DESC LIMIT 1),
       'claimedByMe',EXISTS(SELECT FROM jobs.agent_run x WHERE x.workspace_id=w AND x.package_id=p.id AND x.state='claimed'
         AND x.grant_id=g.id AND x.lease_until>at_ms),
       'steps',coalesce((SELECT jsonb_agg(data.step_card(t,false) ORDER BY t.seq) FROM (SELECT * FROM data.task_step t
         WHERE t.workspace_id=w AND t.package_id=p.id ORDER BY t.seq DESC LIMIT 20) t),'[]'::jsonb))
     ORDER BY p.created_at,p.id)
     FROM (SELECT * FROM data.work_package p WHERE p.workspace_id=w AND p.decision IS NULL
       AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
       AND NOT EXISTS(SELECT FROM jobs.agent_run x WHERE x.workspace_id=w AND x.package_id=p.id AND (x.state IN ('queued','running')
         OR (x.state='claimed' AND x.grant_id<>g.id AND x.lease_until>at_ms)))
       ORDER BY p.created_at,p.id LIMIT least(greatest(coalesce(lim,20),1),50)) p),'[]'::jsonb),
   'dismissals',coalesce((SELECT jsonb_agg(jsonb_build_object('packageId',d.package_id,'code',d.code,'note',d.note,'at',d.at,
       'until',d.until) ORDER BY d.at DESC)
     FROM data.work_dismissal d WHERE d.workspace_id=w AND d.at>at_ms-90::bigint*86400000),'[]'::jsonb));
END $$;

-- Takes a task for 30 minutes. External runs carry no money.
CREATE FUNCTION data.proposer_claim(w uuid,task uuid,provider_name text,model_name text,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=app.proposer_grant(w); actor_ref text; prior jsonb; payload jsonb; p data.work_package;
 held jobs.agent_run; s app.workspace; lead uuid; made uuid:=gen_random_uuid(); v integer; env text;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 actor_ref:='proposer:'||g.id;
 provider_name:=coalesce(provider_name,'crawlfoundry'); model_name:=coalesce(nullif(btrim(model_name),''),'external');
 IF task IS NULL OR idem IS NULL OR provider_name NOT IN ('crawlfoundry','anthropic','openai','google') OR length(model_name)>100
 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 payload:=jsonb_build_array(w,task,provider_name,model_name);
 prior:=jobs.replay(g.organization_id,actor_ref,'proposer.claim',idem,payload);
 IF prior->>'state'<>'new' THEN
   SELECT * INTO held FROM jobs.agent_run WHERE id=(prior->>'operation')::uuid;
   RETURN jsonb_build_object('status',prior->>'state','runId',held.id,'generation',held.generation,'leaseUntil',held.lease_until,
     'state',held.state);
 END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF p.decision IS NOT NULL OR EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint
    AND d.revoked_at IS NULL) THEN RETURN jsonb_build_object('status','conflict'); END IF;
 SELECT * INTO held FROM jobs.agent_run x WHERE x.workspace_id=w AND x.package_id=task AND (x.state IN ('queued','running')
   OR (x.state='claimed' AND x.lease_until>at_ms)) ORDER BY x.created_at DESC LIMIT 1;
 IF FOUND THEN
   IF held.state='claimed' AND held.grant_id=g.id THEN
     RETURN jsonb_build_object('status','same','runId',held.id,'generation',held.generation,'leaseUntil',held.lease_until,'state',held.state);
   END IF;
   RETURN jsonb_build_object('status','busy');
 END IF;
 IF (SELECT count(*) FROM jobs.agent_run x WHERE x.grant_id=g.id AND x.state='claimed' AND x.lease_until>at_ms)>=3
 THEN RETURN jsonb_build_object('status','limit'); END IF;
 SELECT * INTO STRICT s FROM app.workspace WHERE id=w;
 SELECT a.id INTO lead FROM app.agent a WHERE a.organization_id=s.organization_id AND a.role='strategist' AND a.state<>'removed'
   AND (a.workspace_id IS NULL OR a.workspace_id=w) ORDER BY a.workspace_id NULLS LAST LIMIT 1;
 IF lead IS NULL THEN RETURN jsonb_build_object('status','no_agent'); END IF;
 v:=data.ensure_brief(w,task,at_ms);
 SELECT coalesce((SELECT e.kind FROM app.agent_environment e WHERE e.organization_id=s.organization_id AND e.workspace_id IS NULL),
   'crawlfoundry') INTO env;
 INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,agent_id,package_id,environment,runner,provider,model,
   chosen_by,state,actor,grant_id,grant_client,grant_kind,request,generation,lease_until,playbook_version,knowledge_version,
   brief_version,input_digest,maximum_cents,created_at,started_at)
 VALUES(made,s.organization_id,w,s.customer_id,lead,task,env,'external_mcp',provider_name,model_name,'user','claimed',actor_ref,
   g.id,g.client,g.kind,idem,1,at_ms+1800000,'external','external',v,
   encode(sha256(convert_to(jsonb_build_array(task,v)::text,'UTF8')),'hex'),0,at_ms,at_ms);
 PERFORM data.write_step(w,task,actor_ref,'worked',left('Claimed by '||g.client,500),NULL,NULL,made,provider_name,model_name,NULL,at_ms);
 PERFORM jobs.remember(g.organization_id,actor_ref,'proposer.claim',idem,payload,made);
 PERFORM data.agent_touch(w);
 RETURN jsonb_build_object('status','claimed','runId',made,'generation',1,'leaseUntil',at_ms+1800000,'state','claimed');
END $$;

CREATE FUNCTION jobs.proposer_lease(w uuid,g app.access_grant,run uuid,gen integer,at_ms bigint) RETURNS jobs.agent_run
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run;
BEGIN
 SELECT * INTO r FROM jobs.agent_run WHERE id=run AND workspace_id=w AND grant_id=g.id AND runner='external_mcp' FOR UPDATE;
 IF NOT FOUND OR r.state<>'claimed' OR r.generation IS DISTINCT FROM gen OR r.lease_until<=at_ms THEN RETURN NULL; END IF;
 RETURN r;
END $$;

-- Phase A: an instruction for a person. Replaces the ready one. No approval.
CREATE FUNCTION data.valid_instruction(i jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_typeof(i)='object' AND NOT EXISTS(SELECT FROM jsonb_object_keys(i) k WHERE k NOT IN ('steps','pages'))
   AND jsonb_typeof(i->'steps')='array' AND jsonb_array_length(i->'steps') BETWEEN 1 AND 30
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(i->'steps') s WHERE jsonb_typeof(s)<>'string' OR length(s#>>'{}') NOT BETWEEN 1 AND 1000)
   AND jsonb_typeof(i->'pages')='array' AND jsonb_array_length(i->'pages')<=50
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(i->'pages') p WHERE jsonb_typeof(p)<>'object'
     OR jsonb_typeof(p->'url')<>'string' OR length(p->>'url') NOT BETWEEN 1 AND 1024
     OR EXISTS(SELECT FROM jsonb_object_keys(p) k WHERE k NOT IN ('url','before','after'))
     OR (p ? 'before' AND (jsonb_typeof(p->'before')<>'string' OR length(p->>'before')>1000))
     OR (p ? 'after' AND (jsonb_typeof(p->'after')<>'string' OR length(p->>'after')>1000)))
$$;

CREATE FUNCTION data.proposer_submit(w uuid,run uuid,gen integer,task uuid,proposal uuid,summary_text text,steps jsonb,idem uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=app.proposer_grant(w); r jobs.agent_run; prior jsonb; payload jsonb; v integer; old data.change_proposal;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 summary_text:=btrim(summary_text);
 IF run IS NULL OR task IS NULL OR proposal IS NULL OR idem IS NULL OR summary_text IS NULL
    OR length(summary_text) NOT BETWEEN 1 AND 4000 OR NOT coalesce(data.valid_instruction(steps),false)
    OR octet_length(steps::text)>32768
 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 payload:=jsonb_build_array(w,run,gen,task,proposal,summary_text,steps);
 prior:=jobs.replay(g.organization_id,'proposer:'||g.id,'proposer.submit',idem,payload);
 IF prior->>'state'<>'new' THEN RETURN jsonb_build_object('status',prior->>'state','proposalId',prior->'operation'); END IF;
 r:=jobs.proposer_lease(w,g,run,gen,at_ms);
 IF r.id IS NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF r.package_id IS DISTINCT FROM task THEN RETURN jsonb_build_object('status','not_found'); END IF;
 PERFORM FROM data.work_package WHERE workspace_id=w AND id=task AND decision IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF EXISTS(SELECT FROM data.change_proposal WHERE id=proposal) THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF EXISTS(SELECT FROM data.change_proposal WHERE workspace_id=w AND package_id=task AND state='approved')
 THEN RETURN jsonb_build_object('status','conflict'); END IF;
 v:=data.ensure_brief(w,task,at_ms);
 SELECT * INTO old FROM data.change_proposal WHERE workspace_id=w AND package_id=task AND state='ready' FOR UPDATE;
 IF FOUND THEN UPDATE data.change_proposal SET state='superseded',superseded_by=proposal WHERE id=old.id; END IF;
 INSERT INTO data.change_proposal(id,workspace_id,package_id,run_id,source,instruction,summary,state,actor,brief_version,created_at)
 VALUES(proposal,w,task,r.id,'instruction',steps,summary_text,'ready',r.actor,v,at_ms);
 UPDATE jobs.agent_run SET lease_until=at_ms+1800000 WHERE id=r.id;
 PERFORM data.write_step(w,task,r.actor,'waitingForUser','Proposal ready',NULL,NULL,r.id,r.provider,r.model,NULL,at_ms);
 PERFORM jobs.remember(g.organization_id,'proposer:'||g.id,'proposer.submit',idem,payload,proposal);
 PERFORM data.agent_touch(w);
 RETURN jsonb_build_object('status','ready','proposalId',proposal);
END $$;

-- Diagnostics of an external run. Extends the claim.
CREATE FUNCTION jobs.proposer_report(w uuid,run uuid,gen integer,event_kind text,detail jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=app.proposer_grant(w); r jobs.agent_run; n integer;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF event_kind IS NULL OR event_kind NOT IN ('tool','note') OR detail IS NULL OR jsonb_typeof(detail)<>'object'
    OR octet_length(detail::text)>4096 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 r:=jobs.proposer_lease(w,g,run,gen,at_ms);
 IF r.id IS NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 SELECT coalesce(max(seq),0)+1 INTO n FROM jobs.agent_run_event WHERE run_id=r.id;
 IF n>500 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 INSERT INTO jobs.agent_run_event(run_id,seq,at,kind,detail) VALUES(r.id,n,at_ms,event_kind,detail);
 UPDATE jobs.agent_run SET lease_until=at_ms+1800000 WHERE id=r.id;
 RETURN jsonb_build_object('status','recorded','seq',n,'leaseUntil',at_ms+1800000);
END $$;

-- Gives the task back. The run shows 0 € in the cost view.
CREATE FUNCTION data.proposer_release(w uuid,run uuid,gen integer,outcome text,note_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=app.proposer_grant(w); r jobs.agent_run; done jobs.agent_run;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF outcome IS NULL OR outcome NOT IN ('released','failed') OR length(note_text)>500 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 SELECT * INTO done FROM jobs.agent_run WHERE id=run AND workspace_id=w AND grant_id=g.id AND runner='external_mcp';
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF done.state=outcome AND done.generation=gen THEN RETURN jsonb_build_object('status','same'); END IF;
 r:=jobs.proposer_lease(w,g,run,gen,at_ms);
 IF r.id IS NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 PERFORM FROM data.work_package WHERE workspace_id=w AND id=r.package_id FOR UPDATE;
 PERFORM jobs.close_proposer_run(r,outcome,note_text,at_ms);
 RETURN jsonb_build_object('status',outcome);
END $$;

-- A fresh one-hour grant that may propose work for one website. Approving,
-- starting and removing stay with people in a session.
CREATE FUNCTION app.issue_work_proposer(subject text,w uuid,channel text,label text,endpoint text,
 fingerprint text,request_key uuid,confirmed_domain text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE issued jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR NOT app.agents_enabled(app.config('org')::uuid) THEN RAISE insufficient_privilege; END IF;
 issued:=app.issue_reader(subject,w,channel,label,endpoint,fingerprint,request_key);
 IF issued ? 'id' THEN
   IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND domain=confirmed_domain) THEN RAISE insufficient_privilege; END IF;
   INSERT INTO app.work_proposer(grant_id,approved_by,approved_at)
   VALUES((issued->>'id')::uuid,subject,floor(extract(epoch FROM clock_timestamp())*1000));
 END IF;
 RETURN issued;
END $$;

-- Takes the permission away. Its claimed runs end at once.
CREATE FUNCTION app.revoke_work_proposer(w uuid,key_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_management(w,false);
 DELETE FROM app.work_proposer p USING app.access_grant g
 WHERE p.grant_id=key_id AND g.id=p.grant_id AND g.workspace_id=w AND g.organization_id=app.config('org')::uuid;
 IF NOT FOUND THEN RETURN false; END IF;
 FOR r IN SELECT * FROM jobs.agent_run WHERE grant_id=key_id AND state='claimed' ORDER BY id FOR UPDATE LOOP
   PERFORM jobs.close_proposer_run(r,'revoked','Permission revoked',at_ms);
 END LOOP;
 INSERT INTO app.system_event(at,event,actor,target) VALUES(at_ms,'grant_revoked',app.config('actor'),key_id);
 PERFORM app.changed(w);
 RETURN true;
END $$;

CREATE FUNCTION app.proposer_grants(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('grantId',g.id,'kind',g.kind,'client',g.client,'userId',g.user_id,
     'expiresAt',CASE WHEN isfinite(g.expires_at) THEN floor(extract(epoch FROM g.expires_at)*1000)::bigint END,'active',NOT g.revoked AND g.expires_at>statement_timestamp(),
     'approvedBy',p.approved_by,'approvedAt',p.approved_at) ORDER BY p.approved_at DESC,g.id),'[]'::jsonb)
 FROM app.work_proposer p JOIN app.access_grant g ON g.id=p.grant_id
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session' AND app.permits(w,false)
   AND app.preferences(w)->>'canManage'='true' AND g.workspace_id=w AND g.organization_id=app.config('org')::uuid
$$;

-- Retention also ends external claims whose lease ran out.
CREATE OR REPLACE FUNCTION data.agent_maintain(at_ms bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run;
BEGIN
 PERFORM data.worker_only();
 FOR r IN SELECT * FROM jobs.agent_run WHERE state='claimed' AND runner='external_mcp' AND lease_until<=at_ms
   ORDER BY lease_until LIMIT 500 FOR UPDATE SKIP LOCKED LOOP
   PERFORM jobs.close_proposer_run(r,'expired',NULL,at_ms);
 END LOOP;
 DELETE FROM jobs.agent_run_event WHERE at<at_ms-395::bigint*86400000;
 DELETE FROM jobs.task_wake WHERE state IN ('done','cancelled') AND finished_at<at_ms-30::bigint*86400000;
 DELETE FROM data.impact_measurement WHERE live_at<at_ms-487::bigint*86400000;
END $$;

-- Replays return what the first call returned ------------------------------------------

CREATE OR REPLACE FUNCTION data.task_instruct(w uuid,task uuid,words text,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; actor_ref text; p data.work_package; v integer; b data.work_brief; body jsonb; prior jsonb; payload jsonb;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 team:=app.config('org')::uuid; actor_ref:='user:'||app.config('actor');
 words:=btrim(words);
 IF task IS NULL OR idem IS NULL OR words IS NULL OR length(words) NOT BETWEEN 1 AND 2000 THEN
   RETURN jsonb_build_object('status','invalid');
 END IF;
 payload:=jsonb_build_array(w,task,words);
 prior:=jobs.replay(team,actor_ref,'task.instruct',idem,payload);
 IF prior->>'state'<>'new' THEN
   RETURN jsonb_build_object('status',prior->>'state','briefVersion',(SELECT max(x.version) FROM data.work_brief x
     WHERE x.workspace_id=w AND x.package_id=task AND x.reason='instruction' AND x.actor=actor_ref));
 END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF p.decision IS NOT NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 v:=data.ensure_brief(w,task,at_ms);
 SELECT * INTO STRICT b FROM data.work_brief WHERE workspace_id=w AND package_id=task AND version=v;
 IF jsonb_array_length(coalesce(b.body->'userInstructions','[]'::jsonb))>=50
    OR (SELECT count(*) FROM data.task_step WHERE workspace_id=w AND package_id=task)>=200
 THEN RETURN jsonb_build_object('status','limit_reached'); END IF;
 body:=jsonb_set(b.body,'{userInstructions}',coalesce(b.body->'userInstructions','[]'::jsonb)
   ||jsonb_build_array(jsonb_build_object('text',words,'by',actor_ref,'at',at_ms)));
 v:=data.write_brief(w,task,'instruction',body,v,actor_ref,at_ms);
 PERFORM data.write_step(w,task,actor_ref,'instructed',words,NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 PERFORM jobs.remember(team,actor_ref,'task.instruct',idem,payload,NULL);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','added','briefVersion',v);
END $$;

CREATE OR REPLACE FUNCTION data.dismiss_work(w uuid,task uuid,code_name text,note_text text,idem uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; who text; actor_ref text; p data.work_package; v integer; b data.work_brief; body jsonb; prior jsonb;
 payload jsonb; entry jsonb; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM app.lock_management(w,false);
 team:=app.config('org')::uuid; who:=app.config('actor'); actor_ref:='user:'||who;
 note_text:=nullif(btrim(note_text),'');
 IF task IS NULL OR idem IS NULL OR code_name IS NULL OR code_name NOT IN ('not_relevant','already_done','wrong_finding','not_now')
    OR length(note_text)>500 THEN RETURN jsonb_build_object('status','invalid'); END IF;
 payload:=jsonb_build_array(w,task,code_name,note_text);
 prior:=jobs.replay(team,actor_ref,'task.remove',idem,payload);
 IF prior->>'state'<>'new' THEN
   RETURN jsonb_build_object('status',prior->>'state','until',(SELECT xd.until FROM data.work_package xp
     JOIN data.work_dismissal xd ON xd.workspace_id=xp.workspace_id AND xd.fingerprint=xp.fingerprint AND xd.revoked_at IS NULL
     WHERE xp.workspace_id=w AND xp.id=task));
 END IF;
 SELECT * INTO p FROM data.work_package WHERE workspace_id=w AND id=task FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
 THEN RETURN jsonb_build_object('status','same'); END IF;
 IF p.decision IS NOT NULL THEN RETURN jsonb_build_object('status','conflict'); END IF;
 v:=data.ensure_brief(w,task,at_ms);
 SELECT * INTO STRICT b FROM data.work_brief WHERE workspace_id=w AND package_id=task AND version=v;
 INSERT INTO data.work_dismissal AS d(workspace_id,fingerprint,package_id,code,note,actor,at,until,source)
 VALUES(w,p.fingerprint,task,code_name,note_text,actor_ref,at_ms,CASE WHEN code_name='not_now' THEN at_ms+2592000000 END,b.requester)
 ON CONFLICT(workspace_id,fingerprint) DO UPDATE SET package_id=EXCLUDED.package_id,code=EXCLUDED.code,note=EXCLUDED.note,
   actor=EXCLUDED.actor,at=EXCLUDED.at,until=EXCLUDED.until,source=EXCLUDED.source,source_notified_at=NULL,revoked_at=NULL;
 IF code_name<>'not_now' THEN
   UPDATE data.work_package SET decision='declined',decided_at=at_ms,decided_by=who WHERE workspace_id=w AND id=task;
 END IF;
 entry:=jsonb_strip_nulls(jsonb_build_object('code',code_name,'note',note_text,'by',actor_ref,'at',at_ms));
 body:=jsonb_set(b.body,'{dismissals}',coalesce((SELECT jsonb_agg(x ORDER BY n) FROM jsonb_array_elements(b.body->'dismissals')
   WITH ORDINALITY AS e(x,n) WHERE n>jsonb_array_length(b.body->'dismissals')-19),'[]'::jsonb)||jsonb_build_array(entry));
 PERFORM data.write_brief(w,task,'dismissed',body,v,actor_ref,at_ms);
 UPDATE jobs.task_wake SET state='cancelled',finished_at=at_ms WHERE workspace_id=w AND package_id=task AND state='open';
 UPDATE data.change_proposal SET state='withdrawn' WHERE workspace_id=w AND package_id=task AND state='ready';
 PERFORM data.write_step(w,task,actor_ref,'removed',code_name||coalesce(': '||note_text,''),NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 PERFORM jobs.remember(team,actor_ref,'task.remove',idem,payload,NULL);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','removed','until',CASE WHEN code_name='not_now' THEN at_ms+2592000000 END);
END $$;

-- Grants ------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION data.brief_summary(jsonb),data.url_variants(text[]),data.evidence_audit(uuid,text,text,integer),
 data.evidence_rankings(uuid,text,integer),data.search_metrics(numeric,numeric,numeric,numeric),
 data.evidence_search(uuid,text,text,integer),data.evidence_competitors(uuid,text,integer),data.evidence_domain(uuid,integer),
 app.proposer_grant(uuid),jobs.close_proposer_run(jobs.agent_run,text,text,bigint),
 jobs.proposer_lease(uuid,app.access_grant,uuid,integer,bigint),data.valid_instruction(jsonb),app.proposer_site(uuid)
FROM PUBLIC,cf_app,cf_worker;
REVOKE ALL ON FUNCTION app.set_time_zone(uuid,text),jobs.agent_schedule(),jobs.agent_price(uuid),
 data.agent_evidence(uuid,integer,text,text,text,integer),
 data.agent_create_task(uuid,integer,text,text,text,jsonb,bigint),data.measure_search(uuid,text[],bigint,bigint),
 data.proposer_agenda(uuid,integer),data.proposer_claim(uuid,uuid,text,text,uuid),
 data.proposer_submit(uuid,uuid,integer,uuid,uuid,text,jsonb,uuid),jobs.proposer_report(uuid,uuid,integer,text,jsonb),
 data.proposer_release(uuid,uuid,integer,text,text),app.issue_work_proposer(text,uuid,text,text,text,text,uuid,text),
 app.revoke_work_proposer(uuid,uuid),app.proposer_grants(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_time_zone(uuid,text),data.measure_search(uuid,text[],bigint,bigint),
 data.proposer_agenda(uuid,integer),data.proposer_claim(uuid,uuid,text,text,uuid),
 data.proposer_submit(uuid,uuid,integer,uuid,uuid,text,jsonb,uuid),jobs.proposer_report(uuid,uuid,integer,text,jsonb),
 data.proposer_release(uuid,uuid,integer,text,text),app.issue_work_proposer(text,uuid,text,text,text,text,uuid,text),
 app.revoke_work_proposer(uuid,uuid),app.proposer_grants(uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.agent_schedule(),jobs.agent_price(uuid),data.agent_evidence(uuid,integer,text,text,text,integer),
 data.agent_create_task(uuid,integer,text,text,text,jsonb,bigint),data.measure_search(uuid,text[],bigint,bigint) TO cf_worker;
