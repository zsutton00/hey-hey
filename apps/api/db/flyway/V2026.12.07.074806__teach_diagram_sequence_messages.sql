-- Teach Sequence Diagrams: when to choose SEQUENCE over DYNAMIC, PROCESS and
-- ARCHITECTURE, the OVERVIEW restriction, participants that reuse an existing
-- identity, STANDARD messages with a unique positive messageOrder, and RETURN
-- as the reply marker. Three edits to the create and edit standards of
-- canonical Diagram templates and of project copies that still carry each
-- anchor; other project wording is preserved:
--   1. a "Sequence participants and messages" section before "Connecting
--      elements to the project";
--   2. the "Shared part" worked example now places its second TaskController
--      in a SEQUENCE Diagram, since an ordered request is a Sequence;
--   3. a "Sequence messages" worked example after "Shared part".
-- Idempotent: each edit is skipped where its text is already present.
CREATE FUNCTION pg_temp.sequence_section() RETURNS text
LANGUAGE sql IMMUTABLE AS $function$
  SELECT $section$## Sequence participants and messages

Choose SEQUENCE when the order of messages between participants is the point: who sends what to whom, first to last, including the replies. Choose DYNAMIC when parts interact but the Diagram promises no order; it is drawn as an ordinary graph. Choose PROCESS for the steps of a flow rather than messages between parts, and ARCHITECTURE when the subject is which parts exist and how they connect rather than one run through them. SEQUENCE takes the OVERVIEW level only.

Each participant is an element with the role it would have in any other Diagram (CONTAINER, COMPONENT, EXTERNAL_SYSTEM, PERSON, AGENT and so on). When another Diagram already draws the part, the participant is a new placement in this Diagram whose canonical reference is that part's existing identity: the work item or SERVICE that owns it where there is one, otherwise its identity element as described under Connecting elements to the project. Never draw an unreferenced copy of a part that is already modeled. Place the participants in one row, left to right in the order they first take part.

Every message is a STANDARD flow link between two participants of this Diagram (a participant may message itself), with an `actionLabel` naming what is sent and a `messageOrder`: a positive integer, unique within the Diagram, giving its position. Number the messages 1, 2, 3 in the order they happen; a missing or repeated position is rejected. Mark a reply with `transitionRole` `RETURN`, which a Sequence Diagram draws as a reply; leave `transitionRole` out of a call. CONDITIONAL and LOOP links are rejected here: put a condition, a repeat or whether the sender waits in the label, for example "Retries delivery (up to 3 times)".

$section$::text;
$function$;

CREATE FUNCTION pg_temp.teach_sequence_messages(standards text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $function$
DECLARE
  connecting constant text := '## Connecting elements to the project';
  dynamic_shared_part constant text :=
    'and a DYNAMIC Diagram of the same request flow needs TaskController as a participant. Good: a new element in the DYNAMIC Diagram,';
  sequence_shared_part constant text :=
    'and a SEQUENCE Diagram of one request through it needs TaskController as a participant. Good: a new element in the SEQUENCE Diagram,';
  shared_part_end constant text :=
    'Bad: an unreferenced copy, or a third Diagram''s TaskController referencing the second placement instead of the first.';
  example_heading constant text := '**Sequence messages.**';
BEGIN
  IF standards IS NULL THEN
    RETURN NULL;
  END IF;

  IF position('## Sequence participants and messages' IN standards) = 0 THEN
    standards := replace(standards, connecting,
      pg_temp.sequence_section() || connecting);
  END IF;

  standards := replace(standards, dynamic_shared_part, sequence_shared_part);

  IF position(example_heading IN standards) = 0 THEN
    standards := replace(standards, shared_part_end, shared_part_end || $example$

**Sequence messages.** Asked to show how the provider event normalizer and dispatcher handle one provider event, where an ARCHITECTURE Diagram already draws "Agent provider" and "Effect handlers", each referencing its own work item, and "Event normalizer" and "Event dispatcher", which reference nothing. Good: a SEQUENCE Diagram at OVERVIEW level whose four participants are new elements with their usual roles and canonical references to the existing identities: the two work items, `{ "entityType": "TASK", "entityId": "<Event normalizer element id>" }` and `{ "entityType": "TASK", "entityId": "<Event dispatcher element id>" }`. Its STANDARD messages are "Emits provider event" (`messageOrder` 1, provider to normalizer), "Passes normalized event" (2, normalizer to dispatcher), "Dispatches event" (3, dispatcher to effect handlers) and "Returns effect results" (4, effect handlers to dispatcher, `transitionRole` `RETURN`). Bad: a DYNAMIC Diagram or messages without `messageOrder`; unreferenced copies of the four parts; a LOOP link for a retry; or the reply left unmarked.$example$);
  END IF;

  RETURN standards;
END
$function$;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM work_item_type_template WHERE type_key = 'DIAGRAM'
  ) THEN
    RAISE EXCEPTION
      'Cannot teach Sequence Diagram messages; canonical Diagram template is missing';
  END IF;
END
$migration$;

UPDATE work_item_type_template
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_sequence_messages(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_sequence_messages(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_sequence_messages(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_sequence_messages(writing_standards->>'edit'));

UPDATE work_item_type
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_sequence_messages(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_sequence_messages(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_sequence_messages(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_sequence_messages(writing_standards->>'edit'));

DROP FUNCTION pg_temp.teach_sequence_messages(text);
DROP FUNCTION pg_temp.sequence_section();
