-- Changes of rankings between measurements (docs/rankings-read.md, "Data
-- depth"). One row per keyword, data view and day on which the element types
-- or the ranking page differ from the measurement before. Reads of
-- cannibalization and result page changes stay small over long periods.
-- The views are those of data.rank_step: '' holds manual and imported
-- measurements, a supplier profile holds its own and the manual ones.

CREATE TABLE data.rank_shift (
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 view text NOT NULL,
 day integer NOT NULL,
 -- Element types against the previous measurement with types (on serp_since).
 serp_from bigint,
 serp_to bigint,
 serp_since integer,
 -- Ranking page against the previous measurement with a page (on url_since).
 url_from text,
 url_to text,
 url_since integer,
 CONSTRAINT rank_shift_pk PRIMARY KEY (workspace_id,view,day,keyword_id),
 CONSTRAINT rank_shift_keyword FOREIGN KEY (workspace_id,keyword_id)
   REFERENCES data.keyword(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT rank_shift_some CHECK (serp_to IS NOT NULL OR url_to IS NOT NULL)
);
CREATE INDEX rank_shift_keyword ON data.rank_shift(workspace_id,keyword_id,day);

-- Recomputes the changes of the keywords concerned from their first changed
-- day on, over every view of their points.
CREATE FUNCTION data.rank_shift_diff(gone data.rank_point[],came data.rank_point[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE changed jsonb;
BEGIN
 IF coalesce(cardinality(gone),0)+coalesce(cardinality(came),0)=0 THEN RETURN; END IF;
 SELECT jsonb_agg(jsonb_build_array(x.workspace_id,x.keyword_id,x.since)) INTO changed FROM (
   SELECT y.workspace_id,y.keyword_id,min(y.day) AS since FROM (
     SELECT g.workspace_id,g.keyword_id,g.day FROM unnest(gone) g
     UNION ALL SELECT c.workspace_id,c.keyword_id,c.day FROM unnest(came) c) y
   WHERE EXISTS (SELECT FROM data.keyword k WHERE k.workspace_id=y.workspace_id AND k.id=y.keyword_id)
   GROUP BY 1,2) x;
 IF changed IS NULL THEN RETURN; END IF;
 DELETE FROM data.rank_shift s USING jsonb_array_elements(changed) c
 WHERE s.workspace_id=(c->>0)::uuid AND s.keyword_id=(c->>1)::uuid AND s.day>=(c->>2)::integer;
 INSERT INTO data.rank_shift(workspace_id,keyword_id,view,day,serp_from,serp_to,serp_since,url_from,url_to,url_since)
 WITH k AS MATERIALIZED (
   SELECT (c->>0)::uuid AS workspace_id,(c->>1)::uuid AS keyword_id,(c->>2)::integer AS since
   FROM jsonb_array_elements(changed) c
 ), present AS MATERIALIZED (
   SELECT p.workspace_id,p.keyword_id,p.day,p.profile,p.observed_at,p.serp,p.url FROM k
   JOIN data.rank_point p ON p.workspace_id=k.workspace_id AND p.keyword_id=k.keyword_id
 ), views AS MATERIALIZED (
   SELECT DISTINCT s.workspace_id,s.keyword_id,v.view FROM present s
   CROSS JOIN LATERAL (VALUES (''::text),(s.profile)) v(view)
 ), eff AS MATERIALIZED (
   SELECT DISTINCT ON (v.workspace_id,v.keyword_id,v.view,s.day) v.workspace_id,v.keyword_id,v.view,s.day,s.serp,s.url
   FROM views v JOIN present s ON s.workspace_id=v.workspace_id AND s.keyword_id=v.keyword_id
     AND (s.profile='' OR s.profile=v.view)
   ORDER BY v.workspace_id,v.keyword_id,v.view,s.day,s.observed_at DESC,s.profile DESC
 ), types AS (
   SELECT * FROM (
     SELECT e.workspace_id,e.keyword_id,e.view,e.day,lag(e.serp) OVER w AS serp_from,e.serp AS serp_to,
       lag(e.day) OVER w AS serp_since
     FROM eff e WHERE e.serp IS NOT NULL
     WINDOW w AS (PARTITION BY e.workspace_id,e.keyword_id,e.view ORDER BY e.day)) t
   WHERE t.serp_from<>t.serp_to
 ), pages AS (
   SELECT * FROM (
     SELECT e.workspace_id,e.keyword_id,e.view,e.day,lag(e.url) OVER w AS url_from,e.url AS url_to,
       lag(e.day) OVER w AS url_since
     FROM eff e WHERE e.url IS NOT NULL
     WINDOW w AS (PARTITION BY e.workspace_id,e.keyword_id,e.view ORDER BY e.day)) t
   WHERE t.url_from<>t.url_to AND data.rank_page(t.url_from)<>data.rank_page(t.url_to)
 )
 SELECT coalesce(t.workspace_id,u.workspace_id),coalesce(t.keyword_id,u.keyword_id),coalesce(t.view,u.view),
   coalesce(t.day,u.day),t.serp_from,t.serp_to,t.serp_since,u.url_from,u.url_to,u.url_since
 FROM types t FULL JOIN pages u ON u.workspace_id=t.workspace_id AND u.keyword_id=t.keyword_id AND u.view=t.view
   AND u.day=t.day
 JOIN k ON k.workspace_id=coalesce(t.workspace_id,u.workspace_id) AND k.keyword_id=coalesce(t.keyword_id,u.keyword_id)
 WHERE coalesce(t.day,u.day)>=k.since;
END $$;

CREATE FUNCTION data.rank_shift_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE gone data.rank_point[]; came data.rank_point[];
BEGIN
 IF TG_OP='UPDATE' THEN
   -- Only changes of what a change compares.
   SELECT array_agg(n) INTO came FROM old_rows o JOIN new_rows n ON o.workspace_id=n.workspace_id
     AND o.keyword_id=n.keyword_id AND o.day=n.day AND o.profile=n.profile
   WHERE (o.observed_at,o.serp,o.url) IS DISTINCT FROM (n.observed_at,n.serp,n.url);
 ELSIF TG_OP='INSERT' THEN SELECT array_agg(n) INTO came FROM new_rows n;
 ELSE SELECT array_agg(o) INTO gone FROM old_rows o;
 END IF;
 PERFORM data.rank_shift_diff(gone,came);
 RETURN NULL;
END $$;
CREATE TRIGGER rank_shift_insert AFTER INSERT ON data.rank_point
 REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_shift_change();
CREATE TRIGGER rank_shift_update AFTER UPDATE ON data.rank_point
 REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_shift_change();
CREATE TRIGGER rank_shift_delete AFTER DELETE ON data.rank_point
 REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION data.rank_shift_change();

ALTER TABLE data.rank_shift ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_shift FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.rank_shift TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY rank_read ON data.rank_shift FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND (view='' OR view=(SELECT data.rank_profile())));
GRANT SELECT ON data.rank_shift TO cf_app;
REVOKE ALL ON FUNCTION data.rank_shift_diff(data.rank_point[],data.rank_point[]),data.rank_shift_change() FROM PUBLIC;

-- Existing points, 500 keywords at a time. Only the first point of each
-- keyword is passed: the change is computed from it on over all its points.
DO $$
DECLARE batch data.rank_point[];
BEGIN
 FOR batch IN
   SELECT array_agg(y.f) FROM (
     SELECT x.f,(row_number() OVER (ORDER BY (x.f).workspace_id,(x.f).keyword_id)-1)/500 AS n FROM (
       SELECT DISTINCT ON (p.workspace_id,p.keyword_id) p AS f FROM data.rank_point p
       ORDER BY p.workspace_id,p.keyword_id,p.day) x) y
   GROUP BY y.n
 LOOP
   PERFORM data.rank_shift_diff(NULL,batch);
 END LOOP;
END $$;
