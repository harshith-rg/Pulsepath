-- Persist full hospital pre-alert details for the Control Room and hospital portal.
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE SET NULL;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS alerts_hospital_prealert_idx
  ON alerts (hospital_id, created_at DESC) WHERE type = 'hospital';
-- Separate pre-alert records from later hospital acknowledgements (also type=hospital).
CREATE UNIQUE INDEX IF NOT EXISTS alerts_one_hospital_prealert_per_case
  ON alerts (emergency_id) WHERE type = 'hospital' AND metadata->>'kind' = 'pre_alert';
