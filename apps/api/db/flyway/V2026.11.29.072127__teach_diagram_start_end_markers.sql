-- Teach START and END in the Diagram role guidance, including the PROCESS rule
-- that proposal validation enforces (diagram.processMarkers). The note follows
-- the roles paragraph's DIAGRAM_REFERENCE sentence in the create and edit
-- standards of canonical Diagram templates and of project copies that still
-- carry that sentence; other project wording is preserved. Idempotent: text
-- that already carries the note is left alone.
CREATE FUNCTION pg_temp.teach_start_end(standards text) RETURNS text
LANGUAGE sql IMMUTABLE AS $function$
  SELECT CASE
    WHEN standards IS NULL
      OR position('START marks entry into the depicted process' IN standards) > 0
      THEN standards
    ELSE replace(standards,
      'DIAGRAM_REFERENCE for an element that summarizes another Diagram.',
      'DIAGRAM_REFERENCE for an element that summarizes another Diagram.'
      || $note$ START marks entry into the depicted process; name it for what triggers the process. END marks where one path of the process ends; name it for that path's outcome, and do not read it as every parallel path having finished. A Diagram may have several START or END elements for multi-entry or branching flows. Choose these roles deliberately, never from topology alone; they describe the process's scope and carry no runtime meaning. A PROCESS Diagram needs at least one START and at least one END element when it is created or its kind changes to PROCESS, and no edit may delete, move or re-role its last START or its last END; proposals that break this are rejected. Other kinds may use either role or neither.$note$)
  END
$function$;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM work_item_type_template WHERE type_key = 'DIAGRAM'
  ) THEN
    RAISE EXCEPTION
      'Cannot teach Diagram Start and End markers; canonical Diagram template is missing';
  END IF;
END
$migration$;

UPDATE work_item_type_template
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_start_end(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_start_end(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_start_end(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_start_end(writing_standards->>'edit'));

UPDATE work_item_type
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_start_end(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_start_end(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_start_end(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_start_end(writing_standards->>'edit'));

DROP FUNCTION pg_temp.teach_start_end(text);
