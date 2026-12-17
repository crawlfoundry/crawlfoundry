-- AI fanout: queries a model only named, without running a search, are kept
-- apart from observed searches. Cell state "stated", candidate source
-- "fanout_stated". Both checks only widen, existing rows stay valid.
ALTER TABLE data.discovery_fanout DROP CONSTRAINT discovery_fanout_bound;
ALTER TABLE data.discovery_fanout ADD CONSTRAINT discovery_fanout_bound CHECK (
  length(prompt) BETWEEN 1 AND 400 AND length(seed) BETWEEN 1 AND 180
  AND length(provider) BETWEEN 1 AND 40 AND length(model) BETWEEN 1 AND 100
  AND state IN ('ok','stated','no_search','not_exposed','failed')
  AND jsonb_typeof(queries)='array' AND jsonb_array_length(queries)<=25 AND octet_length(queries::text)<=8192
  AND (state IN ('ok','stated'))=(jsonb_array_length(queries)>0) AND language IN ('de','en','fr','es') AND created_at>0
);
ALTER TABLE data.discovery_candidate DROP CONSTRAINT discovery_candidate_bound;
ALTER TABLE data.discovery_candidate ADD CONSTRAINT discovery_candidate_bound CHECK (
  length(key) BETWEEN 1 AND 512 AND length(phrase) BETWEEN 1 AND 180 AND phrase !~ '[[:cntrl:]]'
  AND words BETWEEN 1 AND 40 AND (question IS NULL OR length(question) BETWEEN 1 AND 20)
  AND cardinality(sources) BETWEEN 1 AND 12
  AND sources <@ ARRAY['seed','autocomplete','questions','search_console','saved','audit','serp_related','related','competitor','fanout','fanout_stated']::text[]
  AND jsonb_typeof(provenance)='array' AND octet_length(provenance::text)<=8192 AND created_at>0
);
