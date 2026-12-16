CREATE INDEX page_url_reference ON data.audit_page(workspace_id,url_id);
CREATE INDEX open_operations ON jobs.operation(created_at) WHERE status IN ('queued','running','acceptance_unknown');
