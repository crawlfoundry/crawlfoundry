-- The integer offset counts URL/criterion pairs, not pages. Keep the 20-row
-- window and existing access checks and grants on the same function.
DO $$
DECLARE
 source text:=pg_get_functiondef('data.read_slice(uuid,uuid,uuid,text,int,int)'::regprocedure);
 marker constant text:='skip_rows NOT BETWEEN 0 AND 2200';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN
   RAISE EXCEPTION 'Unexpected data.read_slice offset check';
 END IF;
 EXECUTE replace(source,marker,'skip_rows < 0');
END $$;
