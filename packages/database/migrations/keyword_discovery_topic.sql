-- Topic members and candidate detail read the candidates of one topic.
CREATE INDEX discovery_candidate_topic ON data.discovery_candidate(workspace_id,run_id,topic)
 WHERE topic IS NOT NULL;
