-- Rebuild cached positions with the research device on the next read.
UPDATE data.discovery_run SET enriched_at=NULL WHERE enriched_at IS NOT NULL;
