-- The HTTPS approval of an operation is checked when the operation completes,
-- not on every later change of a completed row. The approval of a finished
-- scheduled audit expires after its run budget. Afterwards every update of the
-- row failed, including the ON DELETE SET NULL of its schedule. Deleting a
-- schedule with a finished HTTPS run therefore answered "forbidden" to owners.
-- The check still runs when a row becomes completed and whenever the approval
-- or the input, price or owner check of a completed row changes.
DROP TRIGGER current_https_approval ON jobs.operation;
CREATE CONSTRAINT TRIGGER current_https_approval AFTER UPDATE ON jobs.operation
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.status='completed' AND NEW.https_approval_id IS NOT NULL AND (
   OLD.status IS DISTINCT FROM 'completed'
   OR OLD.https_approval_id IS DISTINCT FROM NEW.https_approval_id
   OR (OLD.input,OLD.price,OLD.owner_verified_at) IS DISTINCT FROM (NEW.input,NEW.price,NEW.owner_verified_at)))
 EXECUTE FUNCTION jobs.check_https_completion();

DROP TRIGGER current_public_https_approval ON jobs.operation;
CREATE CONSTRAINT TRIGGER current_public_https_approval AFTER UPDATE ON jobs.operation
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.status='completed' AND NEW.public_https_approval_id IS NOT NULL AND (
   OLD.status IS DISTINCT FROM 'completed'
   OR OLD.public_https_approval_id IS DISTINCT FROM NEW.public_https_approval_id
   OR (OLD.input,OLD.price,OLD.owner_verified_at) IS DISTINCT FROM (NEW.input,NEW.price,NEW.owner_verified_at)))
 EXECUTE FUNCTION jobs.check_https_completion();
