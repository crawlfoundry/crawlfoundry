-- Legacy orders retain their existing accounting evidence.
ALTER TABLE jobs.company_brief ADD COLUMN ai_way text;

DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
 ('billing.chat_open(uuid)',$a$app.ready() AND jobs.platform_environment(team) AND billing.book_open(team)$a$,
  $b$app.ready() AND app.agents_enabled(team)
    AND jobs.platform_environment(team) AND billing.book_open(team)$b$),
 ('app.chat_wallet_terms(app.chat,integer,bigint,text)',$a$OR (sale.chat_id IS NULL AND n<>1)$a$,
  $b$OR (sale.chat_id IS NULL AND EXISTS(SELECT FROM app.chat_turn WHERE chat_id=c.id AND ai_way IS DISTINCT FROM 'claude_computer' AND ai_way IS DISTINCT FROM 'gemini_key'))$b$),
 ('billing.admit_chat(app.chat,jsonb,bigint)',$a$IF n>1 THEN$a$,
  $b$IF EXISTS(SELECT FROM billing.chat_sale WHERE chat_id=c.id) THEN$b$)
 ) changes(routine,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.routine::regprocedure);
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.routine;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;
