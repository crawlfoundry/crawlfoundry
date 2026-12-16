-- Concurrent requests are counted independently of cached and expired results.
CREATE INDEX active_suggestion ON jobs.suggestion(organization_id,expires_at) WHERE state IN ('queued','running');
