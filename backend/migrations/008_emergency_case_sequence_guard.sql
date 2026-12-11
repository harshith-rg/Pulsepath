-- The trigger below owns case_code generation; remove the old column default
-- so PostgreSQL does not consume an extra sequence value before the trigger.
ALTER TABLE emergencies ALTER COLUMN case_code DROP DEFAULT;

-- Keep emergency case numbers strictly increasing even if the sequence
-- falls behind after a database restore/import or manual data operation.
CREATE OR REPLACE FUNCTION assign_next_emergency_case_code()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  current_year TEXT := to_char(CURRENT_DATE, 'YYYY');
  highest_existing BIGINT;
  sequence_value BIGINT;
BEGIN
  -- Serialize ID allocation so concurrent emergency submissions cannot collide.
  PERFORM pg_advisory_xact_lock(hashtext('aidflow_emergency_case_sequence'));

  SELECT COALESCE(MAX(substring(case_code FROM 11)::BIGINT), 0)
    INTO highest_existing
    FROM emergencies
   WHERE case_code LIKE 'EMG-' || current_year || '-%';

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

-- Align the sequence immediately when this migration is applied.
DO $$
DECLARE
  current_year TEXT := to_char(CURRENT_DATE, 'YYYY');
  highest_existing BIGINT;
  sequence_value BIGINT;
BEGIN
  SELECT COALESCE(MAX(substring(case_code FROM 11)::BIGINT), 0)
    INTO highest_existing
    FROM emergencies
   WHERE case_code LIKE 'EMG-' || current_year || '-%';
  SELECT last_value INTO sequence_value FROM emergency_case_seq;
  IF highest_existing = 0 AND sequence_value = 1 THEN
    PERFORM setval('emergency_case_seq', 1, false);
  ELSE
    PERFORM setval('emergency_case_seq', GREATEST(highest_existing, sequence_value, 1), true);
  END IF;
END;
$$;
