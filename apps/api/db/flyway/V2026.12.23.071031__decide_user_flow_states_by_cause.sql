-- User flow states are decided by cause, not size. A state reached because the
-- person did something or something happened is its own screen with its own
-- Mockup, even when it barely changes; only hover-style states share one. This
-- replaces the size test in the create and edit standards of the canonical
-- Mockup and Diagram templates only. Project-owned types keep their text. Each
-- sentence is replaced only where it still appears as shipped, so drifted text
-- is left alone. Idempotent: no updated sentence contains its old sentence.
CREATE FUNCTION pg_temp.user_flow_state_cause_sentences() RETURNS text[][]
LANGUAGE sql IMMUTABLE AS $function$
  SELECT ARRAY[
    ARRAY[
      $old$User flows: When a design spans more than one screen, or one screen in several substantial states, also author a user flow Diagram$old$,
      $new$User flows: When a design spans more than one screen, or one screen under several conditions, also author a user flow Diagram$new$
    ],
    ARRAY[
      $old$Judge states by size: a small variation, such as how a control looks when selected, may be shown in one Mockup that several screens of the flow share; a substantial state gets its own Mockup.$old$,
      $new$Decide states by cause, not size: a state that appears because the person did something or something happened, such as submitting, approving, running, cancelling, an error, or work finishing, is a new screen with its own Mockup, joined by a transition whose `actionLabel` names that action or event, even when the screen barely changes. Only states that move the person nowhere new, such as hover, focus, pressed, or how a control looks when selected, may share one Mockup and be noted within it. Never stack before-and-after states in one Mockup.$new$
    ],
    ARRAY[
      $old$A single screen with no conditions needs no flow.$old$,
      $new$A single screen with no conditions, or with only hover-style variations, needs no flow.$new$
    ],
    ARRAY[
      $old$Several screen elements may share one Mockup when it shows a small state variation; a substantial state gets its own Mockup.$old$,
      $new$Several screen elements may share one Mockup only for a state that moves the person nowhere new, such as hover, focus, pressed, or how a selected control looks. A state reached because the person did something or something happened, such as submitting, approving, running, cancelling, an error, or work finishing, is its own screen with its own Mockup, joined by a transition naming that action or event, even when the screen barely changes. Never stack before-and-after states in one Mockup.$new$
    ]
  ]
$function$;

CREATE FUNCTION pg_temp.decide_user_flow_states_by_cause(standards text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $function$
DECLARE
  pair text[];
BEGIN
  IF standards IS NULL THEN
    RETURN NULL;
  END IF;
  FOREACH pair SLICE 1 IN ARRAY pg_temp.user_flow_state_cause_sentences() LOOP
    standards := replace(standards, pair[1], pair[2]);
  END LOOP;
  RETURN standards;
END
$function$;

DO $migration$
DECLARE
  pair text[];
BEGIN
  IF (
    SELECT count(*) FROM work_item_type_template
    WHERE type_key IN ('DIAGRAM', 'mockup')
  ) <> 2 THEN
    RAISE EXCEPTION
      'Cannot decide user flow states by cause; a canonical Diagram or Mockup template is missing';
  END IF;
  FOREACH pair SLICE 1 IN ARRAY pg_temp.user_flow_state_cause_sentences() LOOP
    IF position(pair[1] IN pair[2]) > 0 THEN
      RAISE EXCEPTION
        'Cannot decide user flow states by cause; an updated sentence still contains its old sentence: %',
        left(pair[1], 120);
    END IF;
  END LOOP;
END
$migration$;

UPDATE work_item_type_template
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.decide_user_flow_states_by_cause(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.decide_user_flow_states_by_cause(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'mockup')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.decide_user_flow_states_by_cause(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.decide_user_flow_states_by_cause(writing_standards->>'edit'));

DROP FUNCTION pg_temp.decide_user_flow_states_by_cause(text);
DROP FUNCTION pg_temp.user_flow_state_cause_sentences();
