-- AidFlow hospital pre-alert repair (safe to run on existing databases).
-- Does not delete or reset emergencies, ambulances, hospitals, or alerts.
ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS hospital_id UUID REFERENCES hospitals(id) ON DELETE SET NULL;
ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS alerts_hospital_prealert_idx
  ON alerts (hospital_id, created_at DESC) WHERE type = 'hospital';

-- Backfill legacy dispatched emergencies that already have a selected hospital
-- and assigned ambulance, but do not yet have a pre-alert row.
INSERT INTO alerts (type, message, emergency_id, target_role, hospital_id, metadata, created_at)
SELECT
  'hospital',
  'Incoming emergency ' || e.case_code || ': ' || e.type || ' (' || e.severity || '). ' || a.label || ' dispatched; ETA ' || COALESCE(e.eta_minutes::text, 'unknown') || ' min.',
  e.id,
  'hospital',
  h.id,
  jsonb_build_object(
    'kind', 'pre_alert',
    'caseCode', e.case_code,
    'emergencyType', e.type,
    'severity', e.severity,
    'patientName', e.reporter_name,
    'patientPhone', e.reporter_phone,
    'description', e.description,
    'pickupAddress', e.pickup_address,
    'pickupLat', e.pickup_lat,
    'pickupLng', e.pickup_lng,
    'ambulanceLabel', a.label,
    'ambulanceVehicleNumber', a.vehicle_number,
    'hospitalName', h.name,
    'hospitalAddress', h.address,
    'hospitalPhone', h.phone,
    'etaMinutes', COALESCE(e.eta_minutes, 0)
  ),
  COALESCE(e.updated_at, e.created_at, now())
FROM emergencies e
JOIN hospitals h ON h.id = e.hospital_id
JOIN ambulances a ON a.id = e.assigned_ambulance_id
WHERE e.hospital_id IS NOT NULL
  AND e.assigned_ambulance_id IS NOT NULL
  AND e.status IN ('assigned','en_route','reached_patient','heading_to_hospital','handed_over','completed')
  AND NOT EXISTS (
    SELECT 1 FROM alerts old
    WHERE old.emergency_id = e.id
      AND old.type = 'hospital'
      AND old.metadata->>'kind' = 'pre_alert'
  );

CREATE UNIQUE INDEX IF NOT EXISTS alerts_one_hospital_prealert_per_case
  ON alerts (emergency_id)
  WHERE type = 'hospital' AND metadata->>'kind' = 'pre_alert';
