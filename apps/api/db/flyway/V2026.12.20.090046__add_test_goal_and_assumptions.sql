-- A leaf Test can say what it sets out to show (goal) and what must be true
-- before step 1 (assumptions), and a Test can check a single Diagram Element.
-- Both sections are optional, so existing Tests stay valid as they are.
--
-- Project copies of the Test type gain the sections too, unless they already
-- define a section with that key. Shipped wording is replaced only where it was
-- not customized. Idempotent.

CREATE FUNCTION pg_temp.add_test_goal_and_assumptions(definitions jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $function$
  WITH added (section, ordinal) AS (
    VALUES
      ('{"key":"goal","kind":"markdown","label":"Goal","required":false,"writingStandard":"Leaf Tests only. Say in one or two sentences what this Test sets out to show, so a person can decide whether to approve or run it."}'::jsonb, 1),
      ('{"key":"assumptions","kind":"markdown","label":"Assumptions","required":false,"writingStandard":"Leaf Tests only. Say what must already be true before step 1, such as being signed in or having a task in the project. Do not repeat the steps."}'::jsonb, 2)
  ),
  existing AS (
    SELECT section, ordinal
    FROM jsonb_array_elements(definitions) WITH ORDINALITY AS s(section, ordinal)
  ),
  -- The new sections come just before the steps, or first when there are none.
  anchor AS (
    SELECT COALESCE(min(ordinal) FILTER (WHERE section->>'key' = 'steps'), 1) AS steps
    FROM existing
  ),
  merged AS (
    SELECT
      CASE
        WHEN section->>'key' = 'requirements'
          AND section->>'writingStandard' IS NOT NULL
        THEN jsonb_set(section, '{writingStandard}', to_jsonb(replace(
          section->>'writingStandard',
          'for a Mockup''s or Diagram''s content, or {"itemId"',
          'for the content of a Mockup, a Diagram or a single Diagram Element, or {"itemId"'
        )), false)
        ELSE section
      END AS section,
      ordinal::numeric AS position
    FROM existing
    UNION ALL
    SELECT added.section, anchor.steps - 1 + added.ordinal / 10.0
    FROM added CROSS JOIN anchor
    WHERE NOT EXISTS (
      SELECT 1 FROM existing WHERE existing.section->>'key' = added.section->>'key'
    )
  )
  SELECT jsonb_agg(section ORDER BY position) FROM merged
$function$;

UPDATE work_item_type_template
SET section_definitions = pg_temp.add_test_goal_and_assumptions(section_definitions),
    description = replace(replace(
      description,
      'A leaf Test holds the steps to follow and the outcome expected;',
      'A leaf Test holds its goal, its assumptions, the steps to follow and the outcome expected;'
    ), 'any Mockup, Diagram or Feature description.', 'any Mockup, Diagram, single Diagram Element or Feature description.'),
    writing_standards = replace(
      writing_standards::text,
      'Give a leaf its steps and expected outcome,',
      'Give a leaf its goal, assumptions, steps and expected outcome,'
    )::jsonb,
    maintenance_guidance = replace(
      maintenance_guidance,
      'one without is a leaf (steps and expected outcome)',
      'one without is a leaf (goal, assumptions, steps and expected outcome)'
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'TEST'
  AND section_definitions IS DISTINCT FROM pg_temp.add_test_goal_and_assumptions(section_definitions);

UPDATE work_item_type
SET section_definitions = pg_temp.add_test_goal_and_assumptions(section_definitions),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'TEST'
  AND section_definitions IS DISTINCT FROM pg_temp.add_test_goal_and_assumptions(section_definitions);
