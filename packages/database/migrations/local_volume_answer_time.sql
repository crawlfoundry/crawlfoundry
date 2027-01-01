-- A stored answer keeps the month of the original request.
DO $$
DECLARE
 source text:=pg_get_functiondef('jobs.local_volume_answer_due(bigint)'::regprocedure);
 marker text:=$a$'answer',j.answer$a$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected definition of jobs.local_volume_answer_due';
 END IF;
 EXECUTE replace(source,marker,marker||$a$,'sentAt',j.sent_at$a$);
END $$;
