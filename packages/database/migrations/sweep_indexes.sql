-- Bound lookups for the retained graph and the age-based evidence sweep.
CREATE INDEX retained_audits ON data.audit(workspace_id,coverage,checked_at DESC,revision DESC)
 WHERE rule_version IS NOT NULL;
CREATE INDEX live_evidence_expiry ON data.evidence(expires_at,workspace_id) WHERE audit_id IS NOT NULL;
