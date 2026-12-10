-- Publish setup on the canonical Task kind. Older project definitions inherit
-- this list when the registry resolves them.
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM work_item_type_template,
      jsonb_array_elements(capabilities -> 'monitorKinds') AS declared(kind)
    WHERE type_key = 'TASK_MONITOR'
      AND declared.kind ->> 'key' = 'task'
  ) THEN
    RAISE EXCEPTION 'Cannot publish Task monitor setup settings: canonical TASK_MONITOR template declares no "task" kind';
  END IF;
END
$migration$;

UPDATE work_item_type_template
SET capabilities = jsonb_set(
      capabilities,
      '{monitorKinds}',
      (
        SELECT jsonb_agg(
          CASE
            WHEN declared.kind ->> 'key' = 'task'
              AND NOT (declared.kind ? 'setupSettings') THEN
              jsonb_set(declared.kind, '{setupSettings}', $settings$ [
                { "setting": "coordinatorProvider", "required": false },
                { "setting": "coordinatorModel", "required": false },
                { "setting": "coordinatorEffort", "required": false },
                { "setting": "coordinatorFastMode", "required": false, "default": "false" },
                { "setting": "machine", "required": true },
                { "setting": "worktreeBranch", "required": false },
                { "setting": "review", "required": true, "default": "AGENT_DECIDES",
                  "allowedValues": ["AGENT_DECIDES", "REQUIRE_REVIEW"] },
                { "setting": "reviewerProvider", "required": false },
                { "setting": "reviewerModel", "required": false },
                { "setting": "reviewerEffort", "required": false },
                { "setting": "reviewerFastMode", "required": false, "default": "false" },
                { "setting": "guidance", "required": false },
                { "setting": "runMethod", "required": true },
                { "setting": "runProvider", "required": true },
                { "setting": "runModel", "required": true },
                { "setting": "runEffort", "required": true },
                { "setting": "runFastMode", "required": false },
                { "setting": "nodeMethod", "required": true },
                { "setting": "nodeProvider", "required": true },
                { "setting": "nodeModel", "required": true },
                { "setting": "nodeEffort", "required": true },
                { "setting": "nodeFastMode", "required": false, "default": "false" }
              ] $settings$::jsonb)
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
      AND NOT (declared.kind ? 'setupSettings')
  );
