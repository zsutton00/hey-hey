-- Expand the shipped Task policy. Complete project overrides keep their own allowlists.
UPDATE work_item_type_template
SET capabilities = jsonb_set(
      capabilities,
      '{monitorKinds}',
      (
        SELECT jsonb_agg(
          CASE
            WHEN declared.kind ->> 'key' = 'task'
              AND NOT (declared.kind -> 'allowedRuntimeProviders' ? 'antigravity')
            THEN jsonb_set(
              declared.kind,
              '{allowedRuntimeProviders}',
              (declared.kind -> 'allowedRuntimeProviders') || $providers$["antigravity"]$providers$::jsonb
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
    WHERE declared.kind ->> 'key' = 'task'
      AND NOT (declared.kind -> 'allowedRuntimeProviders' ? 'antigravity')
  );
