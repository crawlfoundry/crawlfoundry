-- Topic checks bought for a website follow the same ownership and limits as prompts.
ALTER TABLE data.domain_check DROP CONSTRAINT domain_check_bound;
ALTER TABLE data.domain_check ADD CONSTRAINT domain_check_bound CHECK (number>0 AND kind IN ('links','mentions','brand','prompt')
   AND (domain IS NOT NULL OR kind IN ('brand','prompt'))
   AND (workspace_id IS NULL OR (kind IN ('prompt','mentions') AND domain IS NOT NULL))
   AND length(domain) BETWEEN 3 AND 253 AND domain=lower(domain) AND length(market_key) BETWEEN 2 AND 120
   AND jsonb_typeof(scope)='object' AND octet_length(scope::text)<=65536
   AND state IN ('running','complete','partial','failed','cancelled') AND length(reason)<=40
   AND (finished_at IS NULL)=(state='running') AND finished_at>=created_at
   AND (compacted_at IS NULL OR finished_at IS NOT NULL)) NOT VALID;
-- agent_tool_checks validates the final superset in this transaction.

DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('data.running_questions(uuid,jsonb)', $a$c.kind='prompt'$a$, $b$c.kind IN ('prompt','mentions')$b$),
   ('data.running_checks(uuid,jsonb)', $a$WHEN c.kind='prompt' AND input->>'site' IS NOT NULL$a$,
     $b$WHEN c.kind IN ('prompt','mentions') AND input->>'site' IS NOT NULL$b$)
 ) changes(routine,old,new) LOOP
   definition:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(definition,r.old))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',r.routine;
   END IF;
   EXECUTE replace(definition,r.old,r.new);
 END LOOP;
END $change$;
