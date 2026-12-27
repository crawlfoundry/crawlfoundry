-- A matched app response ends the order even when its text cannot be read.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('jobs.visibility_app_finish(uuid,uuid,uuid,jsonb,text)',
    $a$issue<>'empty'$a$,$b$issue NOT IN ('empty','invalid')$b$),
   ('jobs.record_visibility_answer()',
    $a$billed:=NEW.failure IS NULL OR$a$,
    $b$billed:=NEW.failure IS NULL OR (jobs.visibility_app(NEW.provider) AND NEW.failure IN ('empty','invalid')) OR$b$),
   ('jobs.record_visibility_answer()',
    $a$NEW.failure IS NOT NULL AND b.payer='wallet'$a$,
    $b$NEW.failure IS NOT NULL AND NEW.failure<>'empty' AND b.payer='wallet'$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
