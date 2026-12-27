-- Only a mounted HTTP export has an HTTP origin. HTTPS approvals are separate.
DO $$
DECLARE
 target constant regprocedure:='app.operator_status()';
 source text:=pg_get_functiondef(target);
 marker constant text:='''recoveredAt'',i.recovered_at';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
 EXECUTE replace(source,marker,$services$'crawl',app.site_crawl_online(),
   'preview',CASE WHEN EXISTS(SELECT FROM app.workspace w WHERE w.origin='http://'||w.domain)
     THEN EXISTS(SELECT FROM app.service_check s WHERE s.name='http' AND s.ready
       AND s.seen>extract(epoch FROM statement_timestamp())*1000-45000) END,
   $services$||marker);
END $$;
