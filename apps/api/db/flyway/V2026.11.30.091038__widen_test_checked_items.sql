-- A Test's requirements section now lists everything the Test checks:
-- Feature requirements as before, plus whole items (a Mockup's or Diagram's
-- content, or a Feature's description). Hey Hey stores a snapshot in each
-- entry and keeps a CHECKS link per checked item. Existing content stays valid:
-- a list of {featureId, requirementId} citations is still a valid list.
--
-- Only the shipped wording changes. A project copy whose section label or
-- writing standard was customized keeps its own text. Idempotent.

CREATE FUNCTION pg_temp.widen_test_checked_items(definitions jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $function$
  SELECT COALESCE(jsonb_agg(
    CASE
      WHEN section->>'key' = 'requirements'
        AND section->>'writingStandard' = 'Write a JSON object with a `citations` list; each citation names a Feature and one of its requirements by id, for example {"citations":[{"featureId":"<feature id>","requirementId":"<requirement id>"}]}. Cite every requirement the Test verifies, across as many Features as it needs, and each requirement once. Never copy requirement wording here.'
      THEN section
        || jsonb_build_object(
          'label',
          CASE WHEN section->>'label' = 'Requirements verified'
            THEN 'What this Test checks'
            ELSE section->>'label'
          END,
          'writingStandard',
          'Write a JSON object with a `citations` list naming everything the Test checks. Cite a requirement as {"featureId":"<feature id>","requirementId":"<requirement id>"}. Cite a whole item as {"itemId":"<id>","part":"CONTENT"} for a Mockup''s or Diagram''s content, or {"itemId":"<feature id>","part":"DESCRIPTION"} for a Feature''s description. Cite every requirement and item the Test checks, across as many Features as it needs, and each one once. Never copy wording here and never write a `snapshot`: Hey Hey records one for each entry when the change is approved.'
        )
      ELSE section
    END
    ORDER BY ordinal
  ), definitions)
  FROM jsonb_array_elements(definitions) WITH ORDINALITY AS s(section, ordinal)
$function$;

UPDATE work_item_type_template
SET section_definitions = pg_temp.widen_test_checked_items(section_definitions),
    description = CASE
      WHEN description = 'A reusable check of delivered work, written in plain language. A leaf Test holds the steps to follow and the outcome expected; a suite, which is a Test with child Tests, holds its purpose and scope. Every Test cites the requirements it verifies, on one or several Features.'
      THEN 'A reusable check of delivered work, written in plain language. A leaf Test holds the steps to follow and the outcome expected; a suite, which is a Test with child Tests, holds its purpose and scope. Every Test lists what it checks: requirements on one or several Features, and any Mockup, Diagram or Feature description.'
      ELSE description
    END,
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'TEST'
  AND section_definitions IS DISTINCT FROM pg_temp.widen_test_checked_items(section_definitions);

UPDATE work_item_type
SET section_definitions = pg_temp.widen_test_checked_items(section_definitions),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'TEST'
  AND section_definitions IS DISTINCT FROM pg_temp.widen_test_checked_items(section_definitions);
