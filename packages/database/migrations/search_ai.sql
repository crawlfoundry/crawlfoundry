-- Reuse only the daily history of this connection, under the existing lease.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.claim_source(uuid,text,uuid,boolean)', $a$'target',target,'sealed',sealed$a$,
    $b$, 'searchAiDays',CASE WHEN provider='gsc' AND fetched_at>=created_at THEN snapshot#>'{searchAi,days}' END$b$),
   ('data.take_daily(jsonb)', $a$'target',s.target,'sealed',s.sealed$a$,
    $b$, 'searchAiDays',CASE WHEN s.provider='gsc' AND s.fetched_at>=s.created_at THEN s.snapshot#>'{searchAi,days}' END$b$)
 ) v(name,marker,addition) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.marker||edit.addition);
 END LOOP;
END $$;
