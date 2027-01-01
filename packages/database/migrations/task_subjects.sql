CREATE FUNCTION data.task_page_key(url text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT lower(split_part(u.address,'/',1))||coalesce(substring(u.address FROM '(/.*)$'),'')
 FROM (SELECT rtrim(regexp_replace(regexp_replace(btrim(url),
     '^(https?://)?(www\.)?','','i'),'[?#].*$',''),'/') AS address) u
$$;

-- Compare the original page set, even if somebody has since edited the brief.
CREATE FUNCTION data.task_page_keys(brief jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY(SELECT DISTINCT data.task_page_key(i->>'target') AS page
   FROM jsonb_array_elements(brief->'affected') g CROSS JOIN LATERAL jsonb_array_elements(g->'items') i
   ORDER BY page)
$$;

-- An old key may stand for several subjects. Only reuse a proven match.
CREATE FUNCTION data.original_task_key(w uuid,current_key text,body jsonb,agent boolean) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE prior text:=body->>'legacy'; original jsonb; name text:=body#>>'{gone,name}';
BEGIN
 IF prior IS NULL OR prior=current_key OR (NOT agent AND prior !~ '^free:[0-9a-f]{64}$')
   OR (agent AND (prior !~ '^[a-z0-9][a-z0-9:._/-]{0,199}$' OR split_part(prior,':',1)<>split_part(current_key,':',1)))
 THEN RETURN current_key; END IF;
 SELECT b.body INTO original FROM data.work_package p JOIN data.work_brief b
   ON b.workspace_id=w AND b.package_id=p.id AND b.version=1
   WHERE p.workspace_id=w AND p.fingerprint=prior AND NOT data.withheld_work(w,p.id);
 IF NOT FOUND THEN RETURN current_key; END IF;
 IF agent THEN
   IF original->>'goal'=body->>'subject' OR EXISTS(
     SELECT FROM jsonb_array_elements(original->'evidence') e
     WHERE body->>'subject' IN (e->>'value',e->>'ref')
       OR data.task_page_key(body->>'subject')=data.task_page_key(e->>'url'))
   THEN RETURN prior; END IF;
 ELSIF name IS NOT NULL THEN
   IF body#>>'{gone,by}'='page' AND original#>>'{affected,0,items,0,target}'=name
     OR body#>>'{gone,by}'='query' AND original->'affected'='[]'::jsonb AND length(name)<300
       AND substring(original->>'goal' FROM '[„“](.*)[“”]')=name
   THEN RETURN prior; END IF;
 ELSIF data.task_page_keys(original)=data.task_page_keys(body) THEN RETURN prior;
 END IF;
 RETURN current_key;
END $$;
REVOKE ALL ON FUNCTION data.task_page_key(text),data.task_page_keys(jsonb),data.original_task_key(uuid,text,jsonb,boolean) FROM PUBLIC;

-- Resolve the series before the dismissal and quota checks. Lookup hints stay out of briefs.
DO $$
DECLARE r record; source text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.task_create(uuid,text,jsonb,text,bigint)',
    $a$-- A legacy content task did not keep its original reading.$a$,
    $b$fingerprint_text:=data.original_task_key(w,fingerprint_text,body,false);
 -- A legacy content task did not keep its original reading.$b$),
   ('data.agent_create_task(uuid,integer,text,text,text,jsonb,bigint)',
    $a$PERFORM pg_advisory_xact_lock(hashtext('cf.agent_task'),$a$,
    $b$fingerprint_text:=data.original_task_key(w,fingerprint_text,body,true);
 PERFORM pg_advisory_xact_lock(hashtext('cf.agent_task'),$b$)
 ) v(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.marker,r.replacement);
 END LOOP;
END $$;
