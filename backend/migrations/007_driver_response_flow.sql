-- Persist the dispatcher-designated ambulance and per-offer distance/ETA.
ALTER TABLE emergencies
  ADD COLUMN IF NOT EXISTS dispatch_assignee_id UUID REFERENCES ambulances(id) ON DELETE SET NULL;

ALTER TABLE dispatch_attempts
  ADD COLUMN IF NOT EXISTS distance_km DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS eta_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;

UPDATE dispatch_attempts SET sent_at = offered_at WHERE sent_at IS NULL;
UPDATE dispatch_attempts
SET accepted_at = responded_at
WHERE outcome = 'accepted' AND accepted_at IS NULL;

UPDATE emergencies e
SET dispatch_assignee_id = COALESCE(
  e.assigned_ambulance_id,
  (
    SELECT da.ambulance_id
    FROM dispatch_attempts da
    WHERE da.emergency_id = e.id AND da.outcome = 'pending'
    ORDER BY da.attempt_no ASC
    LIMIT 1
  )
)
WHERE e.dispatch_assignee_id IS NULL;
ALTER TABLE dispatch_attempts ALTER COLUMN sent_at SET DEFAULT now();

ALTER TABLE dispatch_attempts DROP CONSTRAINT IF EXISTS dispatch_attempts_outcome_check;
ALTER TABLE dispatch_attempts
  ADD CONSTRAINT dispatch_attempts_outcome_check
  CHECK (outcome IN ('pending','accepted','rejected','timed_out','expired','cancelled'));
