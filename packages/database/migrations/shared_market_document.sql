-- A bought document opens on another website of the customer, as the profile offers it.
-- data.domain_observation has a column label, which won over the parameter of the same name,
-- so the kind never matched and nothing was found. $3 is the parameter. Everything else stays,
-- also the check of the release from market_channels.sql.
DO $change$
DECLARE definition text:=pg_get_functiondef('data.domain_document_of(uuid,uuid,text)'::regprocedure);
BEGIN
 IF cardinality(string_to_array(definition,'o.kind=label'))<>2 OR position('data.market_source(w,o)' IN definition)=0
 THEN RAISE EXCEPTION 'Unexpected definition of data.domain_document_of'; END IF;
 EXECUTE replace(definition,'o.kind=label','o.kind=$3');
END $change$;
