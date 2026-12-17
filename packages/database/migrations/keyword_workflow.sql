-- Keyword workflow: a stage per keyword for the board (backlog to archived) and
-- free tags beside lists. Existing keywords start in the backlog without tags.
CREATE FUNCTION data.keyword_tags_valid(tags text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT cardinality(tags) <= 20
    AND array_position(tags, NULL) IS NULL
    AND (SELECT count(DISTINCT t) FROM unnest(tags) t) = cardinality(tags)
    AND coalesce((SELECT bool_and(length(t) BETWEEN 1 AND 40 AND t = btrim(t) AND t !~ '[[:cntrl:]]')
      FROM unnest(tags) t), true)
$$;
REVOKE ALL ON FUNCTION data.keyword_tags_valid(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.keyword_tags_valid(text[]) TO cf_app;

ALTER TABLE data.keyword
 ADD COLUMN status text NOT NULL DEFAULT 'backlog',
 ADD COLUMN tags text[] NOT NULL DEFAULT '{}';

ALTER TABLE data.keyword
 ADD CONSTRAINT keyword_workflow_bound CHECK (
   status IN ('backlog','researched','in_progress','published','archived')
   AND data.keyword_tags_valid(tags)
 );

CREATE INDEX keyword_status ON data.keyword(workspace_id, status);

GRANT INSERT(status,tags), UPDATE(status,tags) ON data.keyword TO cf_app;
