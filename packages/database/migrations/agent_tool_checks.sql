-- A standalone check can name a different domain. The paying website still owns it.
ALTER TABLE data.domain_check DROP CONSTRAINT domain_check_bound;
ALTER TABLE data.domain_check ADD CONSTRAINT domain_check_bound CHECK (number>0 AND kind IN ('links','mentions','brand','prompt')
   AND (domain IS NOT NULL OR kind IN ('brand','prompt'))
   AND (workspace_id IS NULL OR kind IN ('prompt','mentions','brand'))
   AND length(domain) BETWEEN 3 AND 253 AND domain=lower(domain) AND length(market_key) BETWEEN 2 AND 120
   AND jsonb_typeof(scope)='object' AND octet_length(scope::text)<=65536
   AND state IN ('running','complete','partial','failed','cancelled') AND length(reason)<=40
   AND (finished_at IS NULL)=(state='running') AND finished_at>=created_at
   AND (compacted_at IS NULL OR finished_at IS NOT NULL)) NOT VALID;
-- @online
ALTER TABLE data.domain_check VALIDATE CONSTRAINT domain_check_bound;

DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('jobs.check_terms(uuid,text,text,text,uuid)', $a$data.check_site(team,w,false)$a$,
     $b$data.check_site(team,w,false,CASE wanted WHEN 'links' THEN 'backlinks' ELSE 'visibility' END)$b$),
   ('data.running_questions(uuid,jsonb)', $a$c.kind IN ('prompt','mentions')$a$,
     $b$c.kind IN ('prompt','mentions','brand')$b$),
   ('data.running_questions(uuid,jsonb)', $a$c.domain=asked->>'domain'$a$,
     $b$c.domain IS NOT DISTINCT FROM asked->>'domain'$b$),
   ('data.running_checks(uuid,jsonb)', $a$WHEN c.kind IN ('prompt','mentions') AND input->>'site' IS NOT NULL$a$,
     $b$WHEN c.kind IN ('prompt','mentions','brand') AND input->>'site' IS NOT NULL$b$),
   ('data.start_check(uuid,jsonb)',
    $a$-- The question belongs to the website, so the domain is never a free choice.
   IF input->>'domain' IS NULL OR input->>'domain' NOT IN (home,regexp_replace(home,'^www\.','')) THEN RAISE check_violation; END IF;$a$,
    $b$-- Only the accepted preview for this order may name a separate target.
   IF input->>'kind'='brand' OR input->>'domain' IS NULL
      OR input->>'domain' NOT IN (home,regexp_replace(home,'^www\.','')) THEN
     IF NOT EXISTS (
       SELECT FROM jobs.agent_purchase() a
       WHERE a.organization_id=team AND a.workspace_id=(start_check.input->>'site')::uuid
         AND a.kind='ai_visibility.check' AND a.terms#>>'{order,id}'=start_check.input->>'purchase'
         AND a.input#>>'{check,kind}'=start_check.input->>'kind'
         AND a.input#>>'{check,domain}' IS NOT DISTINCT FROM start_check.input->>'domain'
         AND NOT (start_check.input->'scope' ?| ARRAY['engine','research'])
     ) THEN RAISE check_violation; END IF;
   END IF;$b$)
 ) changes(routine,old,new) LOOP
   definition:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(definition,r.old))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',r.routine;
   END IF;
   EXECUTE replace(definition,r.old,r.new);
 END LOOP;
END $change$;
