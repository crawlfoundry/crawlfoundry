-- Search volume per town and region: the stored values and the rule that counts values
-- shared by similar keywords once. Places come from market_place.sql. Orders follow in
-- local_volume_orders.sql, the only file that writes to this table.

-- One row per website, country, language, place and keyword. No row: not bought yet.
CREATE TABLE data.local_volume (
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 market text NOT NULL,
 language text NOT NULL,
 place integer NOT NULL REFERENCES data.market_place(code),
 key text NOT NULL CHECK (length(key) BETWEEN 1 AND 512),     -- as data.keyword.normalized, see data.volume_key
 outcome text NOT NULL CHECK (outcome IN ('value','none','omitted')),
 volume bigint CHECK (volume BETWEEN 0 AND 10000000000),
 competition smallint CHECK (competition BETWEEN 0 AND 100),
 cpc_minor integer CHECK (cpc_minor BETWEEN 0 AND 100000000), -- US cents
 trend jsonb NOT NULL DEFAULT '[]',
 spelled text CHECK (length(spelled) BETWEEN 1 AND 180),      -- the spelling Google used instead
 series_key text CHECK (series_key ~ '^[0-9a-f]{32}$'),       -- see data.volume_series
 phrase_key text NOT NULL,                                    -- see data.volume_phrase
 measured_at bigint NOT NULL CHECK (measured_at>0),
 order_id uuid NOT NULL,
 PRIMARY KEY (workspace_id,market,language,place,key),
 CHECK ((outcome='value')=(volume IS NOT NULL)),
 CHECK (outcome='value' OR (series_key IS NULL AND cpc_minor IS NULL AND competition IS NULL AND trend='[]'::jsonb)),
 CHECK (jsonb_typeof(trend)='array' AND jsonb_array_length(trend)<=24)
);
CREATE INDEX local_volume_group ON data.local_volume(workspace_id,market,language,place,series_key)
 WHERE series_key IS NOT NULL;
ALTER TABLE data.local_volume ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.local_volume FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.local_volume TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY volume_read ON data.local_volume FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
REVOKE ALL ON data.local_volume FROM PUBLIC,cf_app,cf_worker;
GRANT SELECT ON data.local_volume TO cf_app;   -- written by jobs.store_local_volume only

-- Shared values. No function knows a place, all of them fit national values as well.
-- The database runs with locale C. Without COLLATE lower() and [[:alnum:]] know ASCII only
-- and 'zahnärzte' would fall apart.

-- normalize() of packages/contracts/src/keyword-filters.ts in SQL. Joins research results
-- with data.local_volume.key. A test compares both versions.
CREATE FUNCTION data.volume_key(phrase text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT lower(regexp_replace(btrim(normalize(phrase,NFKC)),'\s+',' ','g') COLLATE pg_catalog.pg_unicode_fast)
$$;
-- NULL: this row never forms a group.
CREATE FUNCTION data.volume_series(volume bigint,cpc integer,competition integer,trend jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN volume>0 AND count(DISTINCT m->>'volume')>=3 THEN
   md5(concat_ws('|',volume,coalesce(cpc::text,'-'),coalesce(competition::text,'-'),
     string_agg((m->>'month')||'='||(m->>'volume'),',' ORDER BY m->>'month'))) END
 FROM jsonb_array_elements(coalesce(trend,'[]')) m
$$;
-- The words of a phrase in order. Words with a digit, + or # stay as they are: 'e46', 'c++', 'c#'.
-- All others become a stem without accents, with language 'simple' without stemming. Only what
-- place_fold knows completely is folded: 'iphoneケース' is not 'iphone', 'kız' is not 'kz'.
-- A final 's belongs to its word: "women's" equals 'womens'.
CREATE FUNCTION data.volume_words(phrase text,language text) RETURNS TABLE(n bigint,word text,fixed boolean)
LANGUAGE sql STABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.n,CASE WHEN t.w !~ '[0-9+#]'
     AND regexp_replace(normalize(s.stem,NFD),'[\u0300-\u036f]','','g') ~ '^[a-zßæœøłđ]+$'
   THEN data.place_fold(s.stem) WHEN t.w ~ '[0-9+#]' THEN t.w ELSE s.stem END,
   t.w ~ '[0-9+#]'
 FROM regexp_split_to_table(
   regexp_replace(lower(normalize(phrase,NFKC) COLLATE pg_catalog.pg_unicode_fast),'[''’]s(?![[:alnum:]])','s','g'),
   '[^[:alnum:]+#]+') WITH ORDINALITY t(w,n)
 CROSS JOIN LATERAL (SELECT coalesce(   -- a stop word: the word itself
   (ts_lexize((CASE language WHEN 'de' THEN 'german_stem' WHEN 'en' THEN 'english_stem' WHEN 'fr' THEN 'french_stem'
     WHEN 'es' THEN 'spanish_stem' WHEN 'it' THEN 'italian_stem' WHEN 'nl' THEN 'dutch_stem'
     WHEN 'pt' THEN 'portuguese_stem' ELSE 'simple' END)::regdictionary,t.w))[1],t.w) AS stem) s
 WHERE t.w ~ '[^+#]'                    -- neither empty nor a single + between two words
$$;
-- The same stems in another order give the same key. A compound does so only when the stems of
-- its parts give the same stem, so 'küchen studio' and 'küchenstudio' count apart in totals.
-- That is intended. Equal are 'zahnarzt münchen', 'münchen zahn-arzt' and 'zahnärzte muenchen'.
-- The sorted letters only preselect: 'lampe kaufen' and 'palme kaufen' meet here as well.
-- Totals also require the same course (data.volume_group), 'omitted' asks data.volume_alike.
-- For national values call it only for courses with at least two phrases, it is not cheap.
CREATE FUNCTION data.volume_phrase(phrase text,language text) RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 WITH words AS MATERIALIZED (SELECT * FROM data.volume_words(phrase,language)),
 parts AS (SELECT
  (SELECT string_agg(word,' ' ORDER BY word COLLATE "C") FROM words WHERE fixed) AS kept,
  (SELECT string_agg(c,'' ORDER BY c COLLATE "C") FROM (
    SELECT regexp_split_to_table(word,'') AS c FROM words WHERE NOT fixed) letters) AS sorted)
 SELECT CASE WHEN kept IS NULL AND sorted IS NULL THEN '='||phrase
   ELSE coalesce(kept,'')||'|'||coalesce(sorted,'') END FROM parts
$$;
-- Are two phrases really spellings of each other? Fixed words are equal and, without the words
-- both share, the rest is empty or reads the same when joined. Stems ('zahnärzte', 'zahn-arzt')
-- or whole words ('küchen studio', 'küchenstudio') suffice. In doubt the answer is no and the
-- keyword counts as not delivered.
CREATE FUNCTION data.volume_alike(one text,other text,language text) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (SELECT FROM (VALUES (language),('simple')) form(dict) WHERE (
  WITH words AS MATERIALIZED (
   SELECT side,n,word,fixed,row_number() OVER (PARTITION BY side,fixed,word ORDER BY n) AS nth FROM (
    SELECT 1 AS side,a.* FROM data.volume_words(one,form.dict) a
    UNION ALL SELECT 2,b.* FROM data.volume_words(other,form.dict) b) both_sides),
  rest AS (SELECT * FROM words w WHERE NOT EXISTS (
   SELECT FROM words x WHERE x.side<>w.side AND x.fixed=w.fixed AND x.word=w.word AND x.nth=w.nth))
  SELECT (SELECT count(DISTINCT side) FROM words)=2 AND NOT EXISTS (SELECT FROM rest WHERE fixed)
   AND (SELECT string_agg(word,'' ORDER BY n) FROM rest WHERE side=1)
    IS NOT DISTINCT FROM (SELECT string_agg(word,'' ORDER BY n) FROM rest WHERE side=2)))
$$;
-- The group. Below 1,000, without a click price or a competition the phrase has to fit as well.
CREATE FUNCTION data.volume_group(series text,phrase text,volume bigint,cpc integer,competition integer) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN series IS NULL THEN NULL
   WHEN volume<1000 OR cpc IS NULL OR competition IS NULL THEN series||':'||phrase ELSE series END
$$;
-- What every total counts once: the group or else the phrase. place is text: k.location of a
-- saved keyword ('' = national), place::text of a local value. So Munich and Cologne stay apart.
-- Each evaluation first picks the newest value among its own rows, per country, language, place
-- and phrase: volume_at descending, then the volume descending, then the keyword ID.
CREATE FUNCTION data.volume_unit(market text,language text,place text,normalized text,grouped text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT market||'|'||language||'|'||length(coalesce(place,''))||':'||coalesce(place,'')||'|'
   ||CASE WHEN grouped IS NULL THEN 'k:'||normalized ELSE 'g:'||grouped END
$$;
REVOKE ALL ON FUNCTION data.volume_key(text),data.volume_series(bigint,integer,integer,jsonb),
 data.volume_words(text,text),data.volume_phrase(text,text),data.volume_alike(text,text,text),
 data.volume_group(text,text,bigint,integer,integer),data.volume_unit(text,text,text,text,text) FROM PUBLIC;
-- Only jobs.store_local_volume needs volume_alike. volume_words runs in volume_phrase with the rights of cf_app.
GRANT EXECUTE ON FUNCTION data.volume_key(text),data.volume_series(bigint,integer,integer,jsonb),
 data.volume_words(text,text),data.volume_phrase(text,text),
 data.volume_group(text,text,bigint,integer,integer),data.volume_unit(text,text,text,text,text) TO cf_app;
