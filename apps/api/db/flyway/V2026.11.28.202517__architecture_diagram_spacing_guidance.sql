-- Add Architecture spacing to the Diagram element-placement guidance, so
-- agents laying out Architecture Diagrams keep room for the larger blocks the
-- viewer draws there. The note follows the guidance's Units paragraph in the
-- create and edit standards of canonical Diagram templates and of project
-- copies that still carry that paragraph; other project wording is preserved.
-- One statement, idempotent: rows that already carry the note are skipped.
DO $migration$
DECLARE
  units_end CONSTANT text :=
    'so keep at least 80 between one group box and the next.';
  marker CONSTANT text := 'Architecture Diagrams use the same units.';
  note CONSTANT text :=
    E'\n\nArchitecture Diagrams use the same units. The viewer draws their blocks larger than 140 by 140: System Context and Container blocks about 224 wide and 150 tall, Component blocks about 168 by 108, and Code blocks about 158 by 92. It spreads saved positions apart to make room, so keep at least the standard 300 between column origins and 220 between row origins at every Architecture level, and never pack Architecture elements closer than that.';
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM work_item_type_template WHERE type_key = 'DIAGRAM'
  ) THEN
    RAISE EXCEPTION
      'Cannot add Architecture spacing guidance; canonical Diagram template is missing';
  END IF;

  UPDATE work_item_type_template
  SET writing_standards = jsonb_set(
        jsonb_set(
          writing_standards,
          '{create}',
          to_jsonb(replace(writing_standards->>'create', units_end, units_end || note))
        ),
        '{edit}',
        to_jsonb(replace(writing_standards->>'edit', units_end, units_end || note))
      ),
      updated_at = CURRENT_TIMESTAMP
  WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
    AND position(units_end IN writing_standards->>'create') > 0
    AND position(units_end IN writing_standards->>'edit') > 0
    AND position(marker IN writing_standards->>'create') = 0
    AND position(marker IN writing_standards->>'edit') = 0;

  UPDATE work_item_type
  SET writing_standards = jsonb_set(
        jsonb_set(
          writing_standards,
          '{create}',
          to_jsonb(replace(writing_standards->>'create', units_end, units_end || note))
        ),
        '{edit}',
        to_jsonb(replace(writing_standards->>'edit', units_end, units_end || note))
      ),
      updated_at = CURRENT_TIMESTAMP
  WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
    AND position(units_end IN writing_standards->>'create') > 0
    AND position(units_end IN writing_standards->>'edit') > 0
    AND position(marker IN writing_standards->>'create') = 0
    AND position(marker IN writing_standards->>'edit') = 0;
END
$migration$;
