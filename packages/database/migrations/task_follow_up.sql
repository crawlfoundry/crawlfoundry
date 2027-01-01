-- Assignment changes need a timestamp even when the task history is full.
CREATE FUNCTION data.task_assignment_time() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.assignment_changed_at:=floor(extract(epoch FROM clock_timestamp())*1000);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION data.task_assignment_time() FROM PUBLIC;
CREATE TRIGGER task_assignment_time BEFORE UPDATE OF priority,assignee ON data.work_package
 FOR EACH ROW WHEN (OLD.priority IS DISTINCT FROM NEW.priority OR OLD.assignee IS DISTINCT FROM NEW.assignee)
 EXECUTE FUNCTION data.task_assignment_time();

DO $$
DECLARE r record; source text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.task_overlay(uuid)',
    $a$greatest(p.created_at,p.decided_at,p.approved_at,$a$,
    $b$greatest(p.created_at,p.decided_at,p.approved_at,p.assignment_changed_at,$b$),
   ('data.free_work_page(uuid,uuid,integer)',
    $a$(SELECT app.channel())<>'agent'$a$,
    $b$(SELECT app.channel()) NOT IN ('agent','chat')$b$),
   ('data.describe_task(uuid,uuid,text,jsonb)',
    $a$(SELECT p.id FROM data.work_package p WHERE p.workspace_id=w AND p.fingerprint=ref)$a$,
    $b$(SELECT s.task FROM data.task_series(w,CASE WHEN ref ~ '^[0-9a-f]{64}$' THEN ref END,NULL,at_ms) s)$b$),
   ('data.free_decide(uuid,uuid,boolean)',
    $a$UPDATE data.work_package SET decision=CASE WHEN done$a$,
    $b$IF done IS NULL THEN RETURN 'conflict'; END IF;
 IF NOT done AND (SELECT count(*) FROM data.work_package x WHERE x.workspace_id=w AND x.decision IS NULL)>=200
 THEN RETURN 'limit_reached'; END IF;
 UPDATE data.work_package SET decision=CASE WHEN done$b$)
 ) v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.marker,r.replacement);
 END LOOP;
END $$;

-- Only normalize scheme, host and missing root slash. Keep the original URL checks.
CREATE OR REPLACE FUNCTION data.impact_pages(w uuid,urls text[]) RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(array_agg(x.url ORDER BY x.n),'{}') FROM (
   SELECT v.url,min(u.n) AS n FROM unnest(urls) WITH ORDINALITY u(url,n) JOIN app.workspace s ON s.id=w
   CROSS JOIN LATERAL (SELECT lower(split_part(u.url,'/',1))||'//'||lower(split_part(u.url,'/',3))||
     coalesce(substring(u.url FROM '^[^/]*//[^/]+(/.*)$'),'/') AS url) v
   WHERE length(u.url)<=1024 AND length(v.url)<=1024 AND u.url !~ '[?#@[:space:][:cntrl:]]' AND position(chr(92) IN u.url)=0
     AND regexp_replace(lower(split_part(u.url,'/',3)),'^www\.','')=regexp_replace(s.domain,'^www\.','')
     AND u.url ~* '^https?://[^/]+(/|$)'
   GROUP BY v.url ORDER BY min(u.n) LIMIT 50) x
$$;

-- A page of unrelated or already checked tasks must not hide an older finding.
CREATE OR REPLACE FUNCTION data.recheck_tasks() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a data.audit; item record; last_at bigint; last_task uuid; taken integer;
BEGIN
 SELECT * INTO a FROM data.audit x WHERE x.workspace_id=NEW.workspace_id AND x.id=NEW.result_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 LOOP
   taken:=0;
   FOR item IN SELECT p.id,p.decided_at FROM data.work_package p
     WHERE p.workspace_id=NEW.workspace_id AND p.decision='applied' AND p.decided_at<a.checked_at
       AND (last_at IS NULL OR (p.decided_at,p.id)<(last_at,last_task))
       AND EXISTS(SELECT FROM data.evidence e WHERE e.workspace_id=p.workspace_id AND e.package_id=p.id
         AND e.baseline AND e.snapshot IS NOT NULL AND e.checked_at<a.checked_at
         AND e.expires_at>extract(epoch FROM statement_timestamp())*1000)
     ORDER BY p.decided_at DESC,p.id DESC LIMIT 300 LOOP
     PERFORM data.recheck_task(NEW.workspace_id,item.id,a);
     last_at:=item.decided_at;
     last_task:=item.id;
     taken:=taken+1;
   END LOOP;
   EXIT WHEN taken<300;
 END LOOP;
 RETURN NULL;
END $$;
