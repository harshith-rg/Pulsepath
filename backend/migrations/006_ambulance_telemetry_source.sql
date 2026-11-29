-- Migration 006: Add telemetry_source to ambulances
-- Tracks telemetry provenance (e.g. 'driver_portal_gps', 'simulator', 'unverified')
ALTER TABLE ambulances
  ADD COLUMN IF NOT EXISTS telemetry_source VARCHAR(32) NOT NULL DEFAULT 'unverified';

COMMENT ON COLUMN ambulances.telemetry_source IS 'Origin of the latest GPS coordinates (driver_portal_gps, simulator, unverified)';
