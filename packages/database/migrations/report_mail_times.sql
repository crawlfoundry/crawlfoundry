-- A replacement report can still be waiting for the original question.
-- Never copy question_at into the new row: it counts against the daily limit.
DO $change$
DECLARE
 target regprocedure:='app.report_mail_status(app.report_delivery_recipient)'::regprocedure;
 source text:=pg_get_functiondef(target);
 marker text:=$a$'failure',p.report_failure)||$a$;
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected definition of %',target;
 END IF;
 EXECUTE replace(source,marker,marker||$b$
   jsonb_strip_nulls(jsonb_build_object(
     'askedAt',coalesce(p.question_at,CASE WHEN p.consent='asked' THEN (
       SELECT max(q.question_at)
       FROM app.report_delivery d
       JOIN app.report_delivery prior ON prior.workspace_id=d.workspace_id
         AND prior.organization_id=d.organization_id AND prior.created_at<=d.created_at
       JOIN app.report_delivery_recipient q ON q.delivery_id=prior.id
       WHERE d.id=p.delivery_id AND q.relay_id=p.relay_id AND q.origin_hash=p.origin_hash
         AND q.report_domain=p.report_domain AND lower(q.address)=lower(p.address)
         AND q.question_at IS NOT NULL
     ) END),
     'nextAttemptAt',CASE WHEN p.report_attempt IS NULL AND p.report_sent_at IS NULL
       AND p.report_failure IS NULL AND p.report_due>app.slug_now() THEN p.report_due END))||$b$);
END $change$;
