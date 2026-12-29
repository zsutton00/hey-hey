-- Declare Not run on the shipped Test monitor kind, so a Test that something
-- other than missing setup stopped before it ran is shown and counted as "not
-- run" instead of failed or setup needed. It takes the BLOCKED meaning, which
-- already stands for "did not run", and is listed before BLOCKED so counts read
-- "1 not run, 1 blocked". It has no reportOutcome because such a run saves no
-- Test report.
--
-- Only the canonical template's "test" kind changes; complete project overrides
-- keep their own definition, and a kind that already declares NOT_RUN is left as
-- it is. updated_at stays as it is: a pending type proposal records it as the
-- version it was reviewed against, and the registry notices the change from the
-- content.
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
                WHERE existing.verdict ->> 'verdict' = 'NOT_RUN'
              ) THEN
              jsonb_set(
                declared.kind,
                '{display,verdicts}',
                (
                  SELECT jsonb_agg(entry.verdict ORDER BY entry.position)
                  FROM (
                    SELECT listed.verdict, listed.ordinal * 2 AS position
                    FROM jsonb_array_elements(declared.kind -> 'display' -> 'verdicts')
                      WITH ORDINALITY AS listed(verdict, ordinal)
                    UNION ALL
                    SELECT $verdict$ {
                      "verdict": "NOT_RUN",
                      "label": "not run",
                      "meaning": "BLOCKED"
                    } $verdict$::jsonb,
                    (
                      SELECT blocked.ordinal * 2 - 1
                      FROM jsonb_array_elements(declared.kind -> 'display' -> 'verdicts')
                        WITH ORDINALITY AS blocked(verdict, ordinal)
                      WHERE blocked.verdict ->> 'verdict' = 'BLOCKED'
                    )
                  ) AS entry
                )
              )
            ELSE declared.kind
          END
          ORDER BY declared.ordinal
        )
        FROM jsonb_array_elements(capabilities -> 'monitorKinds')
          WITH ORDINALITY AS declared(kind, ordinal)
      )
    )
WHERE type_key = 'TASK_MONITOR'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(capabilities -> 'monitorKinds') AS declared(kind)
    WHERE declared.kind ->> 'key' = 'test'
  );
