-- Reinstall the case-code allocator and reconcile it with the current year's
-- highest persisted EMG case number. This also repairs databases where an
-- earlier sequence migration was recorded as applied but the sequence drifted.
ALTER TABLE emergencies ALTER COLUMN case_code DROP DEFAULT;

CREATE OR REPLACE FUNCTION assign_next_emergency_case_code()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  current_year TEXT := to_char(CURRENT_DATE, 'YYYY');
  highest_existing BIGINT;
  sequence_value BIGINT;
BEGIN
  -- Ensure concurrent reports cannot receive the same case number.
  PERFORM pg_advisory_xact_lock(hashtext('aidflow_emergency_case_sequence'));

  SELECT COALESCE(MAX(substring(case_code FROM 11)::BIGINT), 0)
    INTO highest_existing
    FROM emergencies
   WHERE case_code ~ ('^EMG-' || current_year || '-[0-9]+$');

  SELECT last_value INTO sequence_value FROM emergency_case_seq;

  IF highest_existing = 0 AND sequence_value = 1 THEN
    PERFORM setval('emergency_case_seq', 1, false);
  ELSE
    PERFORM setval(
      'emergency_case_seq',
      GREATEST(highest_existing, sequence_value, 1),
      true
    );
  END IF;

  NEW.case_code := 'EMG-' || current_year || '-' ||
                   lpad(nextval('emergency_case_seq')::TEXT, 4, '0');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_assign_next_emergency_case_code ON emergencies;
CREATE TRIGGER trg_assign_next_emergency_case_code
BEFORE INSERT ON emergencies
FOR EACH ROW
EXECUTE FUNCTION assign_next_emergency_case_code();

-- Align immediately so the next inserted case continues after existing data.
DO $$
DECLARE
  current_year TEXT := to_char(CURRENT_DATE, 'YYYY');
  highest_existing BIGINT;
  sequence_value BIGINT;
BEGIN
  SELECT COALESCE(MAX(substring(case_code FROM 11)::BIGINT), 0)
    INTO highest_existing
    FROM emergencies
   WHERE case_code ~ ('^EMG-' || current_year || '-[0-9]+$');

  SELECT last_value INTO sequence_value FROM emergency_case_seq;

  IF highest_existing = 0 AND sequence_value = 1 THEN
    PERFORM setval('emergency_case_seq', 1, false);
  ELSE
    PERFORM setval('emergency_case_seq', GREATEST(highest_existing, sequence_value, 1), true);
  END IF;
END;
$$;
