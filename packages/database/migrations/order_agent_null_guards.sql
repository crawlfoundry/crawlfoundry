-- Prevent partial NULL grant snapshots caused by SQL three-valued logic on
-- regex checks when grant_id is set without grant_client or grant_kind.
ALTER TABLE jobs.operation
  ADD CONSTRAINT operation_grant_complete CHECK (
    (grant_id IS NULL) = (grant_client IS NULL) AND (grant_id IS NULL) = (grant_kind IS NULL)
  );
ALTER TABLE jobs.keyword_order
  ADD CONSTRAINT keyword_order_grant_complete CHECK (
    (grant_id IS NULL) = (grant_client IS NULL) AND (grant_id IS NULL) = (grant_kind IS NULL)
  );
ALTER TABLE jobs.market_order
  ADD CONSTRAINT market_order_grant_complete CHECK (
    (grant_id IS NULL) = (grant_client IS NULL) AND (grant_id IS NULL) = (grant_kind IS NULL)
  );
ALTER TABLE data.visibility_run
  ADD CONSTRAINT visibility_run_grant_complete CHECK (
    (grant_id IS NULL) = (grant_client IS NULL) AND (grant_id IS NULL) = (grant_kind IS NULL)
  );
