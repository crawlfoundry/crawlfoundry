-- Earlier Google answers could lose links with a hidden destination.
-- Only new entries get a timestamp. The runner records the entire upgrade in one statement.
ALTER TABLE cf_schema.change ADD COLUMN applied_at bigint;
ALTER TABLE cf_schema.change ALTER COLUMN applied_at SET DEFAULT
  floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint;

CREATE FUNCTION data.google_citation_start() RETURNS bigint LANGUAGE sql STABLE
SET search_path=pg_catalog,pg_temp AS $$
  SELECT applied_at FROM cf_schema.change WHERE applied_at IS NOT NULL ORDER BY id LIMIT 1
$$;
REVOKE ALL ON FUNCTION data.google_citation_start() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.google_citation_start() TO cf_app;

-- Pass the origin to the counter and confirm wallet releases only after settlement.
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('data.uncounted_answers(integer,integer)','a.prompt,a.version,a.rule',',a.origin'),
   ('data.uncounted_answers(integer,integer)',$a$'version',p.version,$a$,$b$'origin',p.origin,$b$),
   ('jobs.check_costs(uuid,integer[])',$a$FILTER (WHERE o.id=c.purchase_id))$a$,
    $b$ || CASE WHEN c.kind='brand' AND c.state='partial' AND bool_and(o.state='settled' AND o.payer='wallet')
                THEN '{"missingUncharged":true}'::jsonb ELSE '{}'::jsonb END$b$)
 ) v(name,marker,addition) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.marker||edit.addition);
 END LOOP;
END $$;
