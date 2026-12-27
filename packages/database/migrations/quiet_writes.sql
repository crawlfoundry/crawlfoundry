CREATE OR REPLACE FUNCTION data.store_discovery_enrichment(w uuid,run uuid,stamp bigint,items jsonb,named jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.module_site('keywords',false) IS DISTINCT FROM w OR stamp IS NULL
   OR jsonb_typeof(items)<>'array' OR jsonb_typeof(named)<>'array' OR jsonb_array_length(items)>5000
   OR jsonb_array_length(named)>5000 THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM data.discovery_run r WHERE r.workspace_id=w AND r.id=run
   AND (r.enriched_at IS NULL OR r.enriched_at<stamp) FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE data.discovery_candidate c SET saved=x.saved,position=x.position,position_url=x.url,
   position_source=x.origin,topic=x.topic,terms=coalesce(x.terms,'{}')
 FROM jsonb_to_recordset(items) AS x(key text,saved boolean,position numeric,url text,origin text,topic text,terms text[])
 WHERE c.workspace_id=w AND c.run_id=run AND c.key=x.key
   AND (c.saved,c.position,c.position_url,c.position_source,c.topic,c.terms)
     IS DISTINCT FROM (x.saved,x.position::numeric(6,1),x.url,x.origin,x.topic,coalesce(x.terms,'{}'));
 DELETE FROM data.discovery_topic t WHERE t.workspace_id=w AND t.run_id=run
   AND NOT EXISTS(SELECT FROM jsonb_to_recordset(named) AS x(id text) WHERE x.id=t.id);
 INSERT INTO data.discovery_topic AS t(run_id,workspace_id,id,rank,name)
 SELECT run,w,x.id,x.rank,x.name FROM jsonb_to_recordset(named) AS x(id text,rank integer,name text)
 ON CONFLICT(run_id,id) DO UPDATE SET rank=excluded.rank,name=excluded.name
 WHERE t.workspace_id=w AND (t.rank,t.name) IS DISTINCT FROM (excluded.rank,excluded.name);
 UPDATE data.discovery_run SET enriched_at=stamp WHERE workspace_id=w AND id=run;
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION app.mark_site_crawl(is_ready boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); was_ready boolean;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT ready AND seen>at_ms-45000 INTO was_ready FROM app.service_check WHERE name='site_crawl' FOR UPDATE;
 INSERT INTO app.service_check(name,seen,ready) VALUES('site_crawl',CASE WHEN is_ready THEN at_ms ELSE 0 END,is_ready)
 ON CONFLICT(name) DO UPDATE SET seen=greatest(service_check.seen,EXCLUDED.seen),ready=EXCLUDED.ready
 WHERE service_check.ready IS DISTINCT FROM EXCLUDED.ready OR service_check.seen<EXCLUDED.seen;
 IF coalesce(was_ready,false)<>is_ready THEN
   UPDATE app.workspace SET revision=revision+1 WHERE offline AND origin IS NULL;
   PERFORM pg_notify('cf_changes','');
 END IF;
END $$;

CREATE OR REPLACE FUNCTION data.save_supplier_ideas(task uuid,held_lease uuid,rows_json jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task:=data.supplier_task(task,held_lease); stamp bigint:=billing.now_ms();
BEGIN
 IF t.id IS NULL OR t.kind<>'supplier_ideas' THEN RAISE insufficient_privilege; END IF;
 IF NOT data.supplier_run_held(t) OR NOT EXISTS(SELECT FROM app.authority(t.actor,t.workspace_id) a
   WHERE a.org=t.organization_id AND a.customer=t.customer_id AND a.writable) THEN RETURN false; END IF;
 -- Spellings share a key. The one people search most counts, volumes are never added up.
 INSERT INTO data.supplier_idea AS i(workspace_id,market,language,key,supplier,volume,difficulty,competition,intent,trend,measured_at,task_id,account_hash)
 SELECT DISTINCT ON (x.key) t.workspace_id,r.market,r.language,x.key,'seranking',x.volume,x.difficulty,x.competition,x.intent,
   coalesce(x.trend,'[]'),stamp,t.id,t.plan#>>'{binding,accountHash}'
 FROM data.discovery_run r CROSS JOIN jsonb_to_recordset(rows_json) AS x(key text,volume bigint,difficulty smallint,competition smallint,intent text,trend jsonb)
 WHERE r.id=data.supplier_run(t) ORDER BY x.key,x.volume DESC NULLS LAST
 ON CONFLICT ON CONSTRAINT supplier_idea_pk DO UPDATE SET volume=excluded.volume,difficulty=excluded.difficulty,competition=excluded.competition,
   intent=excluded.intent,trend=excluded.trend,measured_at=excluded.measured_at,task_id=excluded.task_id,account_hash=excluded.account_hash
  -- One purchase asks for a term more than once. The larger figure of it stays.
  WHERE i.task_id IS DISTINCT FROM excluded.task_id OR (coalesce(excluded.volume,-1)>=coalesce(i.volume,-1)
   AND (i.volume,i.difficulty,i.competition,i.intent,i.trend,i.account_hash) IS DISTINCT FROM
     (excluded.volume,excluded.difficulty,excluded.competition,excluded.intent,excluded.trend,excluded.account_hash));
 IF FOUND THEN
   UPDATE data.discovery_run SET updated_at=stamp WHERE workspace_id=t.workspace_id
     AND organization_id=t.organization_id AND id=data.supplier_run(t) AND updated_at<stamp;
 END IF;
 UPDATE app.workspace SET revision=revision+1 WHERE id=t.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN true;
END $$;
