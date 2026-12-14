UPDATE work_item_type_template
SET allowed_parent_types =
  COALESCE(NULLIF(allowed_parent_types, 'null'::jsonb), '[]'::jsonb)
  || '["GOAL"]'::jsonb
WHERE type_key = 'TASK_MONITOR'
  AND NOT COALESCE(allowed_parent_types @> '["GOAL"]'::jsonb, false);

-- A project row with a canonical type key is an override, including archived
-- definitions. Preserve its lifecycle, timestamps, and all other settings.
UPDATE work_item_type
SET allowed_parent_types =
  COALESCE(NULLIF(allowed_parent_types, 'null'::jsonb), '[]'::jsonb)
  || '["GOAL"]'::jsonb
WHERE type_key = 'TASK_MONITOR'
  AND NOT COALESCE(allowed_parent_types @> '["GOAL"]'::jsonb, false);

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM work_item_type_template
    WHERE type_key = 'TASK_MONITOR'
      AND allowed_parent_types @> '["GOAL"]'::jsonb
  ) OR EXISTS (
    SELECT 1 FROM work_item_type
    WHERE type_key = 'TASK_MONITOR'
      AND NOT COALESCE(allowed_parent_types @> '["GOAL"]'::jsonb, false)
  ) THEN
    RAISE EXCEPTION 'GOAL parent missing from a TASK_MONITOR definition';
  END IF;
END
$migration$;
