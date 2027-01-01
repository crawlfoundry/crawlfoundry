-- Search ranks every match. A function with its own settings cannot be inlined and
-- switches them on every row. Name each operator instead, so both become plain expressions.
CREATE OR REPLACE FUNCTION data.page_key(p_path text,p_host text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT coalesce('//' OPERATOR(pg_catalog.||) p_host,'') OPERATOR(pg_catalog.||) p_path
$$;

-- A match counts at the start or after anything but a letter or digit, later occurrences too.
-- Every other character of the needle is escaped, so it never becomes a pattern. Most matches
-- are at the start and skip the pattern. STRICT would prevent inlining, missing text stays NULL.
CREATE OR REPLACE FUNCTION app.search_start(label text,needle text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT pg_catalog.starts_with(pg_catalog.lower(label COLLATE pg_catalog.pg_unicode_fast),
    pg_catalog.lower(needle COLLATE pg_catalog.pg_unicode_fast))
  OR pg_catalog.lower(label COLLATE pg_catalog.pg_unicode_fast) OPERATOR(pg_catalog.~)
  ('(?:^|[^[:alnum:]])' OPERATOR(pg_catalog.||) pg_catalog.regexp_replace(
    pg_catalog.lower(needle COLLATE pg_catalog.pg_unicode_fast),'([^[:alnum:]])','\\\1','g'))
$$;

-- Counting beside the rows kept every complete page and its facts, on disk from a few
-- thousand pages on. Keep only what the order and the answer need. Access checks stay as they were.
DO $$
DECLARE source text:=pg_get_functiondef('data.search_pages(uuid,text,uuid[],integer)'::regprocedure);
 edit record;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ($a$ SELECT url_id,label,left(heading,160),count(*) OVER ()::integer FROM pages
$a$,$b$ , found AS MATERIALIZED (
 SELECT url_id,label,left(heading,160) AS heading,
   app.search_start(address,q) OR coalesce(app.search_start(heading,q),false) AS start FROM pages
$b$),
   ($a$ ORDER BY (app.search_start(address,q) OR coalesce(app.search_start(heading,q),false)) DESC,
$a$,$b$ )
 SELECT url_id,label,heading,(SELECT count(*) FROM found)::integer FROM found
 ORDER BY start DESC,
$b$)
 ) v(old,new) LOOP
   IF cardinality(string_to_array(source,edit.old))<>2 THEN
     RAISE EXCEPTION 'Unexpected definition of data.search_pages';
   END IF;
   source:=replace(source,edit.old,edit.new);
 END LOOP;
 EXECUTE source;
END $$;
