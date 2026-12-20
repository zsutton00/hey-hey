-- Declare Setup needed on the shipped Test monitor kind, so a Test that could not
-- run because tests aren't set up is shown and counted as "setup needed" instead of
-- failed. Only the canonical template's "test" kind changes; complete project
-- overrides keep their own definition, and a kind that already declares
-- SETUP_NEEDED is left as it is.
UPDATE work_item_type_template
SET capabilities = jsonb_set(
      capabilities,
      '{monitorKinds}',
      (
        SELECT jsonb_agg(
          CASE
            WHEN declared.kind ->> 'key' = 'test'
              AND declared.kind ? 'display'
              AND NOT EXISTS (
                SELECT 1
                FROM jsonb_array_elements(declared.kind -> 'display' -> 'verdicts') AS existing(verdict)
                WHERE existing.verdict ->> 'verdict' = 'SETUP_NEEDED'
              ) THEN
              jsonb_set(
                declared.kind,
                '{display,verdicts}',
                (declared.kind -> 'display' -> 'verdicts') || jsonb_build_array($verdict$ {
                  "verdict": "SETUP_NEEDED",
                  "label": "setup needed",
                  "meaning": "NEEDS_ATTENTION",
                  "reportOutcome": "SETUP_NEEDED"
                } $verdict$::jsonb)
              )
            ELSE declared.kind
          END
          ORDER BY declared.ordinal
        )
        FROM jsonb_array_elements(capabilities -> 'monitorKinds')
          WITH ORDINALITY AS declared(kind, ordinal)
      )
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'TASK_MONITOR'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(capabilities -> 'monitorKinds') AS declared(kind)
    WHERE declared.kind ->> 'key' = 'test'
  );
