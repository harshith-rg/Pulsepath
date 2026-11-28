-- Some imported directory records contain a literal backslash-n ("\n") in their
-- name or address, which the UI displayed verbatim (e.g. "No.III,\nSecunderabad").
-- The source JSON is fixed; this cleans databases that were already seeded.
UPDATE hospitals
SET name = regexp_replace(name, '\s*\\n\s*', ' ', 'g')
WHERE position(E'\\n' in name) > 0;

UPDATE hospitals
SET address = regexp_replace(address, '\s*\\n\s*', ' ', 'g')
WHERE address IS NOT NULL AND position(E'\\n' in address) > 0;
