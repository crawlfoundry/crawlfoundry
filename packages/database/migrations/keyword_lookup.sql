CREATE INDEX keyword_recent ON data.keyword(workspace_id,updated_at DESC,id);
CREATE INDEX keyword_tracked ON data.keyword(workspace_id,normalized,id) WHERE tracked;
