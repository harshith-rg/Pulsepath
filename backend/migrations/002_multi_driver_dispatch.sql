-- Allow one emergency to be offered to several drivers concurrently.
DROP INDEX IF EXISTS one_pending_attempt_per_case;
ALTER TABLE dispatch_attempts DROP CONSTRAINT IF EXISTS dispatch_attempts_outcome_check;
ALTER TABLE dispatch_attempts
  ADD CONSTRAINT dispatch_attempts_outcome_check
  CHECK (outcome IN ('pending','accepted','rejected','timed_out','cancelled'));
ALTER TABLE dispatch_attempts ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
CREATE INDEX IF NOT EXISTS dispatch_attempts_case_pending_idx
  ON dispatch_attempts (emergency_id, expires_at) WHERE outcome = 'pending';
