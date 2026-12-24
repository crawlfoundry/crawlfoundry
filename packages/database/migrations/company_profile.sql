-- What agents know about the company (ADR 0012). The confirmed state is the
-- profile and the ready notes of the module "knowledge" (documents.sql). There
-- is no second profile: a proposal is only a request to change that document.
-- Agents never write it. Nothing in this file creates a wake or a run, so a
-- changed profile can never start a paid run.
DO $$
BEGIN
  ALTER TABLE data.company_proposal FORCE ROW LEVEL SECURITY;
  CREATE POLICY maintenance ON data.company_proposal TO cf_migrate USING (true) WITH CHECK (true);
  REVOKE ALL ON data.company_proposal FROM PUBLIC,cf_app,cf_worker;
END $$;

-- The same rule as documents.ts (ready): a profile, or a reviewed note inside
-- its validity. Material about competitors stays marked as such.
CREATE FUNCTION data.company_ready(w uuid) RETURNS SETOF data.document
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT d.* FROM data.document d
 CROSS JOIN (SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS today) t
 WHERE d.workspace_id=w AND (d.kind='profile' OR (d.kind='note' AND d.body->'reviewed'='true'::jsonb
   AND coalesce(d.body->>'validFrom'<=t.today,true) AND coalesce(d.body->>'validUntil'>=t.today,true)))
$$;
-- One stamp for everything an agent may rely on. It changes with every new
-- version, review, expiry or removal. NULL while nothing is confirmed.
CREATE FUNCTION data.company_stamp(w uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(string_agg(d.id::text||':'||d.version::text,',' ORDER BY d.id),'UTF8')),'hex')
 FROM data.company_ready(w) d
$$;
CREATE FUNCTION data.company_available(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT 'knowledge'=ANY(i.disabled_modules||o.disabled_modules)
 FROM app.workspace s JOIN app.organization o ON o.id=s.organization_id CROSS JOIN app.installation i WHERE s.id=w
$$;
-- Short on purpose: profile, goals and the titles of further notes. Agents
-- read the text of one note with data.run_company_note.
CREATE FUNCTION data.company_state(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH r AS MATERIALIZED (SELECT * FROM data.company_ready(w) WHERE data.company_available(w)),
 n AS (SELECT r.*,coalesce(r.body->>'category','other') AS topic,coalesce(r.body->>'chamber','unknown') AS chamber
   FROM r WHERE r.kind='note')
 SELECT jsonb_build_object('available',data.company_available(w),
   'stamp',CASE WHEN data.company_available(w) THEN data.company_stamp(w) END,
   'profile',(SELECT jsonb_build_object('id',r.id,'version',r.version,'updatedAt',r.updated_at,'brand',r.body->'brand',
       'audience',r.body->'audience','offer',r.body->'offer','tone',r.body->'tone') FROM r WHERE r.kind='profile' LIMIT 1),
   'goals',coalesce((SELECT jsonb_agg(jsonb_build_object('id',g.id,'version',g.version,'title',g.title,
       'content',left(g.body->>'content',1500)) ORDER BY g.updated_at DESC,g.id)
     FROM (SELECT * FROM n WHERE n.topic='goal' AND n.chamber IN ('client','unknown') ORDER BY n.updated_at DESC,n.id LIMIT 3) g),'[]'::jsonb),
   'notes',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'version',x.version,'title',x.title,'category',x.topic,
       'chamber',x.chamber,'origin',x.body->'origin') ORDER BY x.updated_at DESC,x.id)
     FROM (SELECT * FROM n ORDER BY n.updated_at DESC,n.id LIMIT 50) x),'[]'::jsonb),
   'noteTotal',(SELECT count(*)::integer FROM n))
$$;

-- Worker ------------------------------------------------------------------------------

-- Reads the confirmed state and records on the run which one it was. The
-- strategist also learns what the last plan was based on: of its task, or of
-- the last completed run for the whole website.
CREATE FUNCTION data.run_company(run uuid,gen integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); known jsonb:=data.company_state(r.workspace_id); planned jobs.agent_run;
BEGIN
 UPDATE jobs.agent_run SET company_version=(known#>>'{profile,version}')::integer,company_stamp=known->>'stamp' WHERE id=r.id;
 SELECT x.* INTO planned FROM jobs.agent_run x JOIN app.agent a ON a.id=x.agent_id
 WHERE x.workspace_id=r.workspace_id AND x.id<>r.id AND a.role='strategist' AND x.company_stamp IS NOT NULL AND CASE
   WHEN r.package_id IS NULL THEN x.state='completed' AND x.package_id IS NULL
   ELSE x.id=(SELECT t.run_id FROM data.task_step t WHERE t.workspace_id=r.workspace_id AND t.package_id=r.package_id
     AND t.kind='decided' ORDER BY t.seq DESC LIMIT 1) END
 ORDER BY x.created_at DESC,x.id DESC LIMIT 1;
 RETURN known||jsonb_build_object(
   'plannedStamp',planned.company_stamp,'plannedVersion',planned.company_version,
   'proposal',(SELECT jsonb_build_object('id',p.id,'createdAt',p.created_at) FROM data.company_proposal p
     WHERE p.workspace_id=r.workspace_id AND p.state='open'),
   'rejections',coalesce((SELECT jsonb_agg(jsonb_build_object('at',p.decided_at,'note',p.note) ORDER BY p.decided_at DESC)
     FROM (SELECT * FROM data.company_proposal p WHERE p.workspace_id=r.workspace_id AND p.state='rejected'
       ORDER BY p.decided_at DESC LIMIT 3) p),'[]'::jsonb));
END $$;
CREATE FUNCTION data.run_company_note(run uuid,gen integer,doc uuid,part integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); size constant integer:=8000; n integer:=greatest(coalesce(part,1),1);
BEGIN
 IF NOT data.company_available(r.workspace_id) THEN RETURN NULL; END IF;
 RETURN (SELECT jsonb_build_object('id',d.id,'version',d.version,'title',d.title,'category',d.body->'category','chamber',d.body->'chamber',
     'origin',d.body->'origin','part',n,'parts',ceil(length(d.body->>'content')::numeric/size)::integer,
     'content',substr(d.body->>'content',(n-1)*size+1,size))
   FROM data.company_ready(r.workspace_id) d WHERE d.id=doc AND d.kind='note' AND (n-1)*size<length(d.body->>'content'));
END $$;
-- Pages of the latest audit as a crawler sees them, important ones first. The
-- crawl stores titles and descriptions, not the text of a page.
CREATE FUNCTION data.run_site_pages(run uuid,gen integer,search text,lim integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); a data.audit; site_host text; n integer:=least(greatest(coalesce(lim,40),1),50);
BEGIN
 search:=lower(nullif(btrim(left(search,200)),''));
 SELECT domain INTO STRICT site_host FROM app.workspace WHERE id=r.workspace_id;
 SELECT * INTO a FROM data.audit x WHERE x.workspace_id=r.workspace_id ORDER BY x.checked_at DESC,x.revision DESC LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('checkedAt',NULL,'pages','[]'::jsonb); END IF;
 RETURN jsonb_build_object('checkedAt',a.checked_at,'pagesChecked',a.pages_checked,
   'pages',coalesce((SELECT jsonb_agg(jsonb_build_object('url',x.url,'title',x.title,'description',x.description,'incoming',x.incoming,
       'words',x.words) ORDER BY x.home DESC,x.incoming DESC NULLS LAST,x.url)
     FROM (SELECT left('https://'||coalesce(h.name,site_host)||u.path,1000) AS url,left(p.facts->>'title',300) AS title,left(p.facts->>'description',400) AS description,
         p.incoming,p.facts#>'{content,words}' AS words,u.path='/' AND u.host=0 AS home
       FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
       LEFT JOIN data.site_host h ON h.workspace_id=u.workspace_id AND h.id=u.host
       WHERE p.workspace_id=r.workspace_id AND p.audit_id=a.id AND p.status=200 AND p.facts IS NOT NULL
         AND p.facts->'noindex' IS DISTINCT FROM 'true'::jsonb
         AND (search IS NULL OR strpos(lower(u.path||' '||coalesce(p.facts->>'title','')||' '||coalesce(p.facts->>'description','')),search)>0)
       ORDER BY u.path='/' AND u.host=0 DESC,p.incoming DESC NULLS LAST,u.path LIMIT n) x),'[]'::jsonb));
END $$;

-- Strategists only. The core has checked every source against what the run
-- read. One open proposal per website, a newer one replaces it.
CREATE FUNCTION data.propose_company(run uuid,gen integer,proposal uuid,body jsonb,at_ms bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.agent_run:=jobs.agent_lease(run,gen); a app.agent; task uuid;
BEGIN
 SELECT * INTO STRICT a FROM app.agent WHERE id=r.agent_id;
 IF a.role<>'strategist' THEN RAISE insufficient_privilege; END IF;
 IF proposal IS NULL OR at_ms IS NULL OR body IS NULL OR jsonb_typeof(body)<>'object' OR octet_length(body::text)>32768
   OR jsonb_typeof(body->'statements') IS DISTINCT FROM 'array' OR jsonb_typeof(body->'questions') IS DISTINCT FROM 'array'
   OR jsonb_array_length(body->'statements')+jsonb_array_length(body->'questions')=0
   OR EXISTS(SELECT FROM jsonb_array_elements(body->'statements') s
     WHERE jsonb_typeof(s->'sources') IS DISTINCT FROM 'array' OR s->'sources'='[]'::jsonb)
 THEN RETURN 'invalid'; END IF;
 IF NOT data.company_available(r.workspace_id) THEN RETURN 'unavailable'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.company_proposal'),hashtext(r.workspace_id::text));
 IF EXISTS(SELECT FROM data.company_proposal WHERE id=proposal) THEN
   RETURN CASE WHEN EXISTS(SELECT FROM data.company_proposal WHERE id=proposal AND run_id=r.id) THEN 'same' ELSE 'invalid' END;
 END IF;
 -- A direct run may only write to the task the person approved.
 SELECT p.id INTO task FROM data.work_package p WHERE p.workspace_id=r.workspace_id AND p.id=r.package_id
   AND p.decision IS NULL AND p.fingerprint LIKE 'company:profile%' FOR UPDATE;
 IF r.package_id IS NOT NULL AND task IS NULL THEN RETURN 'other_task'; END IF;
 UPDATE data.company_proposal SET state='superseded',decided_at=at_ms WHERE workspace_id=r.workspace_id AND state='open';
 INSERT INTO data.company_proposal(id,workspace_id,run_id,package_id,base_stamp,body,state,created_at)
 VALUES(proposal,r.workspace_id,r.id,task,data.company_stamp(r.workspace_id),body,'open',at_ms);
 IF task IS NOT NULL THEN
   PERFORM data.write_step(r.workspace_id,task,'agent:'||a.id,'waitingForUser','Proposed the company profile','Waiting for you',
     NULL,r.id,r.provider,r.model,NULL,at_ms);
 END IF;
 PERFORM data.agent_touch(r.workspace_id);
 RETURN 'open';
END $$;

-- Website --------------------------------------------------------------------------------

-- Everything the pages need: proposal, whether plans rest on an older state and
-- the analysis task. An open task counts as outdated when the strategist run
-- that decided it read another state.
CREATE FUNCTION data.company_overview(w uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE stamp text;
BEGIN
 PERFORM data.agent_team(w,false);
 IF app.module_site('knowledge',false) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 stamp:=data.company_stamp(w);
 RETURN jsonb_build_object('workspaceId',w,'stamp',stamp,'canManage',app.preferences(w)->'canManage',
   'profile',(SELECT jsonb_build_object('id',d.id,'version',d.version,'updatedAt',d.updated_at) FROM data.document d
     WHERE d.workspace_id=w AND d.kind='profile'),
   'goal',(SELECT jsonb_build_object('id',d.id,'version',d.version,'title',d.title,'content',left(d.body->>'content',4000)) FROM data.document d
     WHERE d.workspace_id=w AND d.kind='note' AND d.body->>'category'='goal' ORDER BY d.updated_at DESC,d.id LIMIT 1),
   'proposal',(SELECT jsonb_build_object('id',p.id,'createdAt',p.created_at,'packageId',p.package_id,'body',p.body,
       'changedSince',p.base_stamp IS DISTINCT FROM stamp) FROM data.company_proposal p WHERE p.workspace_id=w AND p.state='open'),
   'accepted',(SELECT jsonb_build_object('id',p.id,'createdAt',p.created_at,'decidedAt',p.decided_at,'profileVersion',p.profile_version,
       'body',p.body) FROM data.company_proposal p WHERE p.workspace_id=w AND p.state='accepted' ORDER BY p.decided_at DESC,p.id LIMIT 1),
   'rejectedAt',(SELECT CASE WHEN p.state='rejected' THEN p.decided_at END FROM data.company_proposal p WHERE p.workspace_id=w
     AND p.state IN ('accepted','rejected') ORDER BY p.decided_at DESC,p.id LIMIT 1),
   'analysis',(SELECT p.id FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint LIKE 'company:profile%' AND p.decision IS NULL
       AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
     ORDER BY p.created_at DESC,p.id LIMIT 1),
   'outdated',coalesce((SELECT jsonb_agg(p.id ORDER BY p.created_at,p.id) FROM data.work_package p
     JOIN LATERAL (SELECT t.run_id FROM data.task_step t WHERE t.workspace_id=w AND t.package_id=p.id AND t.kind='decided'
       ORDER BY t.seq DESC LIMIT 1) s ON true
     LEFT JOIN jobs.agent_run r ON r.id=s.run_id
     WHERE p.workspace_id=w AND p.decision IS NULL AND r.company_stamp IS DISTINCT FROM stamp),'[]'::jsonb));
END $$;

-- The first analysis is an ordinary task. The person starts it through the one
-- existing way with its price preview (data.task_start). Creating it is free.
CREATE FUNCTION data.begin_company_analysis(w uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; task uuid; n integer; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'agents');
 PERFORM app.lock_module(w,'knowledge');
 who:=app.config('actor');
 IF app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.company_proposal'),hashtext(w::text));
 SELECT p.id INTO task FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint LIKE 'company:profile%' AND p.decision IS NULL
   AND NOT EXISTS(SELECT FROM data.work_dismissal d WHERE d.workspace_id=w AND d.fingerprint=p.fingerprint AND d.revoked_at IS NULL)
 ORDER BY p.created_at DESC,p.id LIMIT 1;
 IF FOUND THEN RETURN jsonb_build_object('status','same','packageId',task); END IF;
 SELECT count(*) INTO n FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint LIKE 'company:profile%';
 INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
 VALUES(w,who,'company:profile'||CASE WHEN n>0 THEN ':'||(n+1)::text ELSE '' END,at_ms) RETURNING id INTO task;
 PERFORM data.write_brief(w,task,'created',data.brief_default('user',at_ms)||jsonb_build_object(
   'goal','Understand the company and its website and propose the company profile',
   'rationale','Every agent works from the confirmed company profile.',
   'acceptance',jsonb_build_array('Every statement names its source','Everything without proof is an open question')),0,'user:'||who,at_ms);
 PERFORM data.write_step(w,task,'user:'||who,'created','Understand the company',NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
 PERFORM app.changed(w);
 RETURN jsonb_build_object('status','created','packageId',task);
END $$;

-- Accepting requires the profile the person saved in the same transaction
-- (documents.save). The proposal text itself is never copied by SQL.
CREATE FUNCTION data.decide_company(w uuid,proposal uuid,accept boolean,saved integer,words text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; p data.company_proposal; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM app.lock_module(w,'knowledge');
 who:=app.config('actor');
 words:=nullif(btrim(words),'');
 IF app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' OR accept IS NULL OR length(words)>1000 THEN RAISE insufficient_privilege; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.company_proposal'),hashtext(w::text));
 SELECT * INTO p FROM data.company_proposal WHERE id=proposal AND workspace_id=w FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;
 IF p.state<>'open' THEN RETURN CASE WHEN p.state=(CASE WHEN accept THEN 'accepted' ELSE 'rejected' END) AND p.decided_by=who
   AND p.profile_version IS NOT DISTINCT FROM CASE WHEN accept THEN saved END THEN 'same' ELSE 'conflict' END; END IF;
 IF accept AND NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=w AND d.kind='profile' AND d.version=saved)
 THEN RETURN 'conflict'; END IF;
 UPDATE data.company_proposal SET state=CASE WHEN accept THEN 'accepted' ELSE 'rejected' END,decided_by=who,decided_at=at_ms,
   profile_version=CASE WHEN accept THEN saved END,note=words WHERE id=p.id;
 IF p.package_id IS NOT NULL THEN
   PERFORM data.write_step(w,p.package_id,'user:'||who,'instructed',
     CASE WHEN accept THEN 'Confirmed the company profile' ELSE 'Rejected the company profile'||coalesce(': '||words,'') END,
     NULL,NULL,NULL,NULL,NULL,NULL,at_ms);
   IF accept THEN
     UPDATE data.work_package SET decision='applied',decided_at=at_ms,decided_by=who
     WHERE workspace_id=w AND id=p.package_id AND decision IS NULL;
   END IF;
 END IF;
 PERFORM app.changed(w);
 RETURN CASE WHEN accept THEN 'accepted' ELSE 'rejected' END;
END $$;

REVOKE ALL ON FUNCTION data.company_ready(uuid),data.company_stamp(uuid),data.company_available(uuid),data.company_state(uuid)
 FROM PUBLIC,cf_app,cf_worker;
REVOKE ALL ON FUNCTION data.run_company(uuid,integer),data.run_company_note(uuid,integer,uuid,integer),
 data.run_site_pages(uuid,integer,text,integer),data.propose_company(uuid,integer,uuid,jsonb,bigint),
 data.company_overview(uuid),data.begin_company_analysis(uuid),data.decide_company(uuid,uuid,boolean,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.run_company(uuid,integer),data.run_company_note(uuid,integer,uuid,integer),
 data.run_site_pages(uuid,integer,text,integer),data.propose_company(uuid,integer,uuid,jsonb,bigint) TO cf_worker;
GRANT EXECUTE ON FUNCTION data.company_overview(uuid),data.begin_company_analysis(uuid),
 data.decide_company(uuid,uuid,boolean,integer,text) TO cf_app;
-- A proposal quotes the website and its owner. Like documents and tasks it keeps
-- the website from being handed to another organization.
DO $$
DECLARE source text:=pg_get_functiondef('app.transfer_blocks(app.workspace,uuid,text)'::regprocedure);
 mark constant text:='OR EXISTS(SELECT FROM data.work_package WHERE workspace_id=s.id)';
BEGIN
 IF length(source)-length(replace(source,mark,''))<>length(mark) THEN RAISE EXCEPTION 'Unexpected transfer guard'; END IF;
 EXECUTE replace(source,mark,mark||' OR EXISTS(SELECT FROM data.company_proposal WHERE workspace_id=s.id)');
END $$;
-- The isolated agent service of an existing installation. New ones get the same
-- list from deploy/agent-role.sql.
DO $$ BEGIN
 IF to_regrole('cf_agent') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION data.run_company(uuid,integer),data.run_company_note(uuid,integer,uuid,integer),
    data.run_site_pages(uuid,integer,text,integer),data.propose_company(uuid,integer,uuid,jsonb,bigint) TO cf_agent;
 END IF;
END $$;
