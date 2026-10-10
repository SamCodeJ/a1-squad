-- Release 1 hardening: self-service export and deletion (NDPA data-subject rights).
-- A deletion waits a short cooling-off period (so an account is not lost by a stray tap or a prank),
-- can be cancelled during it, and is then carried out by a background sweep.

ALTER TABLE data_requests DROP CONSTRAINT data_requests_status_check;
ALTER TABLE data_requests ADD CONSTRAINT data_requests_status_check CHECK (status IN ('open','processing','done','rejected','cancelled'));
ALTER TABLE data_requests ADD COLUMN execute_after timestamptz;   -- deletions only: not before this moment
ALTER TABLE data_requests ADD COLUMN cancelled_at  timestamptz;

CREATE INDEX data_requests_user_idx ON data_requests (user_id, created_at DESC);
CREATE INDEX data_requests_due_idx ON data_requests (execute_after) WHERE kind = 'delete' AND status = 'open';
-- one live deletion per person
CREATE UNIQUE INDEX data_requests_one_live_delete_uq ON data_requests (user_id) WHERE kind = 'delete' AND status IN ('open','processing');
