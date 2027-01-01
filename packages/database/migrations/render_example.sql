-- A template whose HTML is not enough may name one of its pages (RenderGroup.example),
-- since several templates can share a pattern. Every other check of data.store_render stays.
DO $$
DECLARE
  source text:=pg_get_functiondef('data.store_render(uuid,jsonb)'::regprocedure);
  marker text:=$a$g.item-ARRAY['pattern','pages','rendered','failed','decision','reasons']<>'{}'::jsonb$a$;
BEGIN
  IF cardinality(string_to_array(source,marker))<>2 THEN
    RAISE EXCEPTION 'Unexpected group check in data.store_render';
  END IF;
  EXECUTE replace(source,marker,
    $b$g.item-ARRAY['pattern','pages','rendered','failed','decision','reasons','example']<>'{}'::jsonb
     OR (g.item ? 'example' AND (jsonb_typeof(g.item->'example') IS DISTINCT FROM 'string'
       OR char_length(g.item->>'example') NOT BETWEEN 1 AND 200 OR left(g.item->>'example',1)<>'/'))$b$);
END $$;
