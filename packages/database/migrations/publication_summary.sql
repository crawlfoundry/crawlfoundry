-- The plan names what a finished change does, not only the original finding.
DO $$
DECLARE source text:=pg_get_functiondef('data.publications(uuid,uuid)'::regprocedure); part text:='''proposalId'',c.id,';
BEGIN
 IF cardinality(string_to_array(source,part))<>2 THEN RAISE EXCEPTION 'Unexpected data.publications'; END IF;
 EXECUTE replace(source,part,part||'''summary'',left(c.summary,200),');
END $$;
