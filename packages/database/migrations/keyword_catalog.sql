-- Keyword database catalog: color and symbol per list, and a tag catalog with
-- colors. Keywords keep their tag names in data.keyword.tags; the catalog adds
-- the look and makes renaming and deleting a tag one change for all keywords.
ALTER TABLE data.keyword_list
 ADD COLUMN color text NOT NULL DEFAULT 'teal',
 ADD COLUMN icon text NOT NULL DEFAULT 'list';

ALTER TABLE data.keyword_list
 ADD CONSTRAINT keyword_list_look CHECK (
   color IN ('teal','green','blue','purple','pink','red','amber','slate')
   AND icon IN ('list','bookmark','tag','folder','target','layers','chart','trend','globe','book',
     'document','eye','place','team')
 );

CREATE TABLE data.keyword_tag (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 name text NOT NULL,
 color text NOT NULL DEFAULT 'slate',
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 CONSTRAINT keyword_tag_unique UNIQUE (workspace_id, name),
 CONSTRAINT keyword_tag_bound CHECK (
   length(name) BETWEEN 1 AND 40
   AND name = btrim(name)
   AND name !~ '[[:cntrl:]]'
   AND color IN ('teal','green','blue','purple','pink','red','amber','slate')
   AND created_at > 0
   AND updated_at >= created_at
 )
);

ALTER TABLE data.keyword_tag ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.keyword_tag FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.keyword_tag TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY keyword_tag_select ON data.keyword_tag FOR SELECT TO cf_app
 USING (workspace_id = app.module_site('keywords', false));
CREATE POLICY keyword_tag_change ON data.keyword_tag FOR ALL TO cf_app
 USING (workspace_id = app.module_site('keywords', true))
 WITH CHECK (workspace_id = app.module_site('keywords', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON data.keyword_tag TO cf_app;

-- Every tag already on a keyword enters the catalog once (idempotent).
INSERT INTO data.keyword_tag (workspace_id, name, color, created_at, updated_at)
SELECT k.workspace_id, t.name, 'slate', min(k.created_at), greatest(min(k.created_at), max(k.updated_at))
FROM data.keyword k
CROSS JOIN LATERAL unnest(k.tags) AS t(name)
GROUP BY k.workspace_id, t.name
ON CONFLICT (workspace_id, name) DO NOTHING;

-- Tag filters and tag counts read the arrays through this index.
CREATE INDEX keyword_tags ON data.keyword USING gin (tags) WHERE tags <> '{}';
