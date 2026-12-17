-- UX flows become user flows: a step is a Mockup screen, a described step with
-- no screen, or a decision. Teach this in the create and edit standards of the
-- canonical Diagram, Diagram Element and Mockup templates and of project
-- copies of those types. Each canonical block below is replaced only as a
-- whole, with its user flow version; a customised block, even one that keeps a
-- stock sentence, does not match and stays as the project wrote it. The stored
-- kind stays UX_FLOW. Idempotent: no updated block contains its old block.
CREATE FUNCTION pg_temp.user_flow_blocks() RETURNS text[][]
LANGUAGE sql IMMUTABLE AS $function$
  SELECT ARRAY[
    ARRAY[
      $old$Choose the Diagram's kind from what it shows: UX_FLOW for a journey between interface screens, where each element is a Mockup screen and each link is a transition the user triggers; PROCESS for a user or system flow, SEQUENCE$old$,
      $new$Choose the Diagram's kind from what it shows: UX_FLOW, shown as "User flow", for what a person goes through step by step, where each element is a step (a Mockup screen, a described step with no screen, or a decision) and each link is a transition labelled with what triggers it; PROCESS for how the system and agents work, SEQUENCE$new$
    ],
    ARRAY[
      $old$UI for an interface surface, with UI_START instead for the entrance or primary screen of a UX_FLOW (every other screen is UI); DECISION for a branch point;$old$,
      $new$UI for an interface surface, with UI_START instead for the entrance or primary screen of a user flow (every other screen is UI; a described step that starts a user flow uses START); DECISION for a branch point, including a choice a person makes away from a screen in a user flow;$new$
    ],
    ARRAY[
      $old$## UX flow screens and transitions

Use UX_FLOW at OVERVIEW level only. Every element is a screen with its Mockup as canonical reference `{ "entityType": "TASK", "entityId": "<Mockup id>" }`. Every transition is a STANDARD, CONDITIONAL, or LOOP link between screens in this Diagram, with a non-empty `actionLabel` stating the triggering user action; its target is the resulting screen. An action, control, or step on a screen is never its own element: it becomes the label of the transition it causes, or is left out if it leads nowhere new. Several screen elements may share one Mockup when it shows a small state variation; a substantial state gets its own Mockup.$old$,
      $new$## User flow steps and transitions

A user flow (kind UX_FLOW, shown as "User flow") shows what a person goes through, step by step. Show how the system and agents work in a PROCESS Diagram instead. Use UX_FLOW at OVERVIEW level only. Each element is one step:
- A screen: role UI, or UI_START for the entrance or primary screen, with its Mockup as canonical reference `{ "entityType": "TASK", "entityId": "<Mockup id>" }`. In a user flow, only a Mockup may be a canonical reference.
- A described step: something that happens to or for the person away from a screen, such as receiving an email or an agent acting for them. It has no canonical reference; its name says what happens and its description adds detail. Give it role START when it starts the flow, otherwise GENERIC.
- A decision: a choice the person makes away from a screen. It has role DECISION, no canonical reference, and the question as its name; label each of its outgoing transitions with the choice.
Link any step to the tasks, Contracts or other Diagrams behind it with ordinary element links, never a canonical reference.

Every transition is a STANDARD, CONDITIONAL, or LOOP link between steps in this Diagram, with a non-empty `actionLabel` stating what triggers it; its target is the resulting step. An action, control, or click on a screen is never its own element, and a choice made on a screen needs no decision step: it becomes the label of the transition it causes, or is left out if it leads nowhere new. Several screen elements may share one Mockup when it shows a small state variation; a substantial state gets its own Mockup.$new$
    ],
    ARRAY[
      $old$**UX flow transition.** Good: UX_FLOW at OVERVIEW level with a UI_START screen "Public landing page" and a UI screen "Demo project page", each canonically referencing its Mockup, joined by one STANDARD link with `actionLabel` "Clicks Request access". Bad: a GENERIC "Request access" element between the screens, or a transition with no label.$old$,
      $new$**User flow transition.** Good: UX_FLOW at OVERVIEW level with a UI_START screen "Public landing page" and a UI screen "Demo project page", each canonically referencing its Mockup, joined by one STANDARD link with `actionLabel` "Clicks Request access". Bad: a GENERIC "Request access" element between the screens, or a transition with no label.

**User flow beyond the screen.** After placing an order, the person receives a receipt email and decides whether to keep the order. Good: UX_FLOW with a UI screen "Order confirmation" referencing its Mockup, a GENERIC described step "Receives receipt email" with no reference, and a DECISION step "Keep the order?" with no reference, whose transitions are labelled "Keeps it" and "Cancels". Bad: a PROCESS Diagram for this journey, a DECISION step for a choice made by clicking on a screen, or a canonical reference from the email step to a task.$new$
    ],
    ARRAY[
      $old$Outside UX flows, when a transition is uncertain$old$,
      $new$Outside user flows, when a transition is uncertain$new$
    ],
    ARRAY[
      $old$including each alternative choice from a screen (for example Sign in and Sign up). Do not mark a transition `ERROR_PATH` merely because it is a less common choice. In a `UX_FLOW` Diagram every transition must declare a role$old$,
      $new$including each alternative choice from a screen or a decision (for example Sign in and Sign up). Do not mark a transition `ERROR_PATH` merely because it is a less common choice. In a user flow (a `UX_FLOW` Diagram) every transition must declare a role$new$
    ],
    ARRAY[
      $old$UX flows: When a design spans more than one screen, or one screen in several substantial states, also author a UX flow Diagram (kind `UX_FLOW`, level `OVERVIEW`) that connects them. Each screen is an element whose canonical reference is its Mockup. Each transition is a flow link from one screen to the screen that results, with an `actionLabel` saying what the user does, such as "Clicks Request access".$old$,
      $new$User flows: When a design spans more than one screen, or one screen in several substantial states, also author a user flow Diagram (kind `UX_FLOW`, level `OVERVIEW`) that connects them. Each screen is an element whose canonical reference is its Mockup. Something the person goes through away from a screen, such as receiving an email, is a described step with no reference, and a choice made away from a screen is a step with role `DECISION`; a click or choice on a screen is never its own step. Each transition is a flow link from one step to the step that results, with an `actionLabel` saying what triggers it, such as "Clicks Request access". Show how the system or agents work in a PROCESS Diagram instead.$new$
    ],
    ARRAY[
      $old$Every UX flow transition also needs a `transitionRole`$old$,
      $new$Every user flow transition also needs a `transitionRole`$new$
    ]
  ]
$function$;

CREATE FUNCTION pg_temp.teach_user_flow_steps(standards text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $function$
DECLARE
  pair text[];
BEGIN
  IF standards IS NULL THEN
    RETURN NULL;
  END IF;
  FOREACH pair SLICE 1 IN ARRAY pg_temp.user_flow_blocks() LOOP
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
    WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT', 'mockup')
  ) <> 3 THEN
    RAISE EXCEPTION
      'Cannot teach user flow steps; a canonical Diagram, Diagram Element or Mockup template is missing';
  END IF;
  FOREACH pair SLICE 1 IN ARRAY pg_temp.user_flow_blocks() LOOP
    IF position(pair[1] IN pair[2]) > 0 THEN
      RAISE EXCEPTION
        'Cannot teach user flow steps; an updated block still contains its old block: %',
        left(pair[1], 120);
    END IF;
  END LOOP;
END
$migration$;

UPDATE work_item_type_template
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_user_flow_steps(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_user_flow_steps(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT', 'mockup')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_user_flow_steps(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_user_flow_steps(writing_standards->>'edit'));

UPDATE work_item_type
SET writing_standards = jsonb_set(
      jsonb_set(writing_standards, '{create}',
        to_jsonb(pg_temp.teach_user_flow_steps(writing_standards->>'create'))),
      '{edit}', to_jsonb(pg_temp.teach_user_flow_steps(writing_standards->>'edit'))
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT', 'mockup')
  AND writing_standards->>'create' IS NOT NULL
  AND writing_standards->>'edit' IS NOT NULL
  AND (writing_standards->>'create' <> pg_temp.teach_user_flow_steps(writing_standards->>'create')
    OR writing_standards->>'edit' <> pg_temp.teach_user_flow_steps(writing_standards->>'edit'));

DROP FUNCTION pg_temp.teach_user_flow_steps(text);
DROP FUNCTION pg_temp.user_flow_blocks();
