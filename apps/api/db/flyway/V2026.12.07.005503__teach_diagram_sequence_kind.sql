-- Teach the SEQUENCE Diagram kind. The create and edit standards of canonical
-- Diagram templates and of project copies open "Choosing kind, level, and
-- element roles" with a paragraph listing the Diagram kinds. Earlier kind
-- migrations updated templates only, so a project copy may still hold any
-- canonical version of that block: the 2026-09-30 original, the 2026-10-02
-- rewrite, or the 2026-10-29 UX_FLOW version. Each canonical block is replaced
-- only as a whole with the same block naming SEQUENCE. A customised block,
-- even one that keeps a stock sentence, does not match and stays unchanged.
-- Idempotent: an updated block no longer matches any canonical block.
CREATE FUNCTION pg_temp.sequence_kind_canonical_blocks() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $function$
  SELECT ARRAY[
    $v1$## Choosing kind, level, and element roles

Choose the Diagram's kind and level from what it shows. Use PROCESS for a user or system flow, DYNAMIC for an interaction sequence between participants, DEPLOYMENT for runtime placement, and ARCHITECTURE for structure. Only ARCHITECTURE takes a C4 level (SYSTEM_CONTEXT, CONTAINER, COMPONENT, CODE); OVERVIEW is valid for every kind. Keep GENERAL or OVERVIEW only when no more specific value fits.

$v1$,
    $v2$## Choosing kind, level, and element roles

Choose the Diagram's kind from what it shows: PROCESS for a user or system flow, DYNAMIC for an interaction sequence between participants, DEPLOYMENT for runtime placement, and ARCHITECTURE for structure. Then choose its level. ARCHITECTURE takes a C4 level: SYSTEM_CONTEXT for the system among its users and neighboring systems, CONTAINER for its separately running applications and data stores, COMPONENT for the parts inside one container, and CODE for the code inside one component. OVERVIEW is valid for every kind and is the level for PROCESS, DYNAMIC, and DEPLOYMENT. Keep GENERAL or OVERVIEW only when no more specific value fits.

$v2$,
    $v3$## Choosing kind, level, and element roles

Choose the Diagram's kind from what it shows: UX_FLOW for a journey between interface screens, where each element is a Mockup screen and each link is a transition the user triggers; PROCESS for a user or system flow, DYNAMIC for an interaction sequence between participants, DEPLOYMENT for runtime placement, and ARCHITECTURE for structure. Then choose its level. ARCHITECTURE takes a C4 level: SYSTEM_CONTEXT for the system among its users and neighboring systems, CONTAINER for its separately running applications and data stores, COMPONENT for the parts inside one container, and CODE for the code inside one component. OVERVIEW is valid for every kind and is the level for UX_FLOW, PROCESS, DYNAMIC, and DEPLOYMENT. Keep GENERAL or OVERVIEW only when no more specific value fits.

$v3$
  ]
$function$;

-- The SEQUENCE version of one canonical block. Applied to the constants
-- above only, never to stored text.
CREATE FUNCTION pg_temp.with_sequence_kind(block text) RETURNS text
LANGUAGE sql IMMUTABLE AS $function$
  SELECT replace(replace(block,
    'for a user or system flow, DYNAMIC',
    'for a user or system flow, SEQUENCE for one ordered exchange of messages between participants in which every STANDARD link carries its own `messageOrder`, DYNAMIC'),
    'PROCESS, DYNAMIC, and DEPLOYMENT.',
    'PROCESS, SEQUENCE, DYNAMIC, and DEPLOYMENT.')
$function$;

CREATE FUNCTION pg_temp.teach_sequence_kind(standards text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $function$
DECLARE
  block text;
BEGIN
  IF standards IS NULL THEN
    RETURN NULL;
  END IF;
  FOREACH block IN ARRAY pg_temp.sequence_kind_canonical_blocks() LOOP
    standards := replace(standards, block, pg_temp.with_sequence_kind(block));
  END LOOP;
  RETURN standards;
END
$function$;

DO $migration$
DECLARE
  block text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM work_item_type_template WHERE type_key = 'DIAGRAM'
  ) THEN
    RAISE EXCEPTION
      'Cannot teach the SEQUENCE Diagram kind; canonical Diagram template is missing';
  END IF;
  FOREACH block IN ARRAY pg_temp.sequence_kind_canonical_blocks() LOOP
    IF pg_temp.with_sequence_kind(block) = block THEN
      RAISE EXCEPTION
        'Cannot teach the SEQUENCE Diagram kind; a canonical block did not change: %',
        left(block, 120);
    END IF;
  END LOOP;
END
$migration$;

UPDATE work_item_type_template
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_sequence_kind(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_sequence_kind(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_sequence_kind(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_sequence_kind(writing_standards->>'edit'));

UPDATE work_item_type
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_sequence_kind(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_sequence_kind(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_sequence_kind(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_sequence_kind(writing_standards->>'edit'));

DROP FUNCTION pg_temp.teach_sequence_kind(text);
DROP FUNCTION pg_temp.with_sequence_kind(text);
DROP FUNCTION pg_temp.sequence_kind_canonical_blocks();
