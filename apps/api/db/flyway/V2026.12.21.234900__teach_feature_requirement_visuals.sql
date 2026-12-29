-- Append the visuals-in-requirements advice to the canonical FEATURE writing
-- standards. Advice only: project-owned complete overrides are not touched.
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "work_item_type_template" WHERE "type_key" = 'FEATURE'
  ) THEN
    RAISE EXCEPTION
      'Cannot add requirement visuals guidance; canonical FEATURE template is missing';
  END IF;
END
$migration$;

WITH visuals_guidance AS (
  SELECT $visuals$## Visuals in requirements

Prefer a brief outcome citing a Mockup or Diagram in `designedBy` over describing what it shows. Offer one when showing is much simpler; if declined, write the detail. Behavior the visual does not show stays written.$visuals$ AS value
)
UPDATE "work_item_type_template" AS template
SET "writing_standards" = jsonb_set(
      jsonb_set(
        COALESCE(template."writing_standards", '{}'::jsonb),
        '{create}',
        to_jsonb(
          COALESCE(template."writing_standards"->>'create', '') ||
          E'\n\n' || visuals_guidance.value
        ),
        true
      ),
      '{edit}',
      to_jsonb(
        COALESCE(template."writing_standards"->>'edit', '') ||
        E'\n\n' || visuals_guidance.value
      ),
      true
    ),
    "updated_at" = CURRENT_TIMESTAMP
FROM visuals_guidance
WHERE template."type_key" = 'FEATURE'
  AND position(visuals_guidance.value IN COALESCE(template."writing_standards"->>'create', '')) = 0
  AND position(visuals_guidance.value IN COALESCE(template."writing_standards"->>'edit', '')) = 0;
