-- Agents read a volume next to the market. A value entered by hand or from a file for a
-- keyword with a place is true there only (rank_place_volume.sql), so they get none.
-- Bought data and keyword research stay out of this reader as before.
DO $$
DECLARE step record; source text;
BEGIN
 FOR step IN SELECT * FROM (VALUES
   (1,'data.evidence_rankings(uuid,text,integer)',
    'AND m.kind=''metrics'' AND m.source<>''provider''',
    'AND m.kind=''metrics'' AND m.source<>''provider'' AND k.location=''''')
 ) change(id,target,old,new) ORDER BY id LOOP
   source:=replace(pg_get_functiondef(step.target::regprocedure),E'\r\n',E'\n');
   IF array_length(string_to_array(source,step.old),1) IS DISTINCT FROM 2
   THEN RAISE EXCEPTION 'unexpected % (step %)',step.target,step.id; END IF;
   EXECUTE replace(source,step.old,step.new);
 END LOOP;
END $$;
