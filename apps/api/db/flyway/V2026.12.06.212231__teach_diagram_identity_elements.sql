-- Teach identity elements: a part drawn in several Diagrams, with no work item
-- or Service of its own, shares identity through a canonical reference to the
-- first element drawn for it. Adds one rule after the DIAGRAM_REFERENCE bullet
-- and one worked example after the Represented entity example, in the create
-- and edit standards of canonical Diagram templates and of project copies that
-- still carry those anchors; other project wording is preserved. Idempotent:
-- text that already teaches identity elements is left alone.
CREATE FUNCTION pg_temp.teach_identity_elements(standards text) RETURNS text
LANGUAGE sql IMMUTABLE AS $function$
  SELECT CASE
    WHEN standards IS NULL OR position('identity element' IN standards) > 0
      THEN standards
    ELSE replace(replace(standards,
      '- The element summarizes another Diagram: use the DIAGRAM_REFERENCE role with a canonical reference to that Diagram.',
      '- The element summarizes another Diagram: use the DIAGRAM_REFERENCE role with a canonical reference to that Diagram.'
      || $rule$
- The element is a part with no work item or SERVICE of its own (such as a class) that another Diagram already draws: search existing Diagram Elements for that same part, judged by what it is rather than a shared title word. Set the canonical reference to its identity element, the first element drawn for it, never to an element that itself references one. Each placement keeps its own role, label, position and groups.$rule$),
      'Bad: a GENERIC element with a RELATED_TO link in place of the reference.',
      'Bad: a GENERIC element with a RELATED_TO link in place of the reference.'
      || $example$

**Shared part.** A COMPONENT-level ARCHITECTURE Diagram has a "TaskController" element, and a DYNAMIC Diagram of the same request flow needs TaskController as a participant. Good: a new element in the DYNAMIC Diagram, with its own role, label and position, and canonical reference `{ "entityType": "TASK", "entityId": "<first TaskController element id>" }`. Bad: an unreferenced copy, or a third Diagram's TaskController referencing the second placement instead of the first.$example$)
  END
$function$;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM work_item_type_template WHERE type_key = 'DIAGRAM'
  ) THEN
    RAISE EXCEPTION
      'Cannot teach Diagram identity elements; canonical Diagram template is missing';
  END IF;
END
$migration$;

UPDATE work_item_type_template
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_identity_elements(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_identity_elements(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_identity_elements(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_identity_elements(writing_standards->>'edit'));

UPDATE work_item_type
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_identity_elements(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_identity_elements(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_identity_elements(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_identity_elements(writing_standards->>'edit'));

DROP FUNCTION pg_temp.teach_identity_elements(text);
