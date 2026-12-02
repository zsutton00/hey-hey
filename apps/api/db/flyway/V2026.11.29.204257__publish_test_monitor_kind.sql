-- Publish what the shared monitor screens show for the Task kind, add the Test
-- kind beside it, and let a Test monitor sit under the Test it was started from.
-- Complete project overrides keep their own definition.
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM work_item_type_template,
      jsonb_array_elements(capabilities -> 'monitorKinds') AS declared(kind)
    WHERE type_key = 'TASK_MONITOR'
      AND declared.kind ->> 'key' = 'task'
  ) THEN
    RAISE EXCEPTION 'Cannot publish the Test monitor kind: canonical TASK_MONITOR template declares no "task" kind';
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
              AND NOT (declared.kind ? 'display') THEN
              jsonb_set(declared.kind, '{display}', $display$ {
                "itemName": "task",
                "itemPluralName": "tasks",
                "nodeContent": "WORK_ITEM",
                "verdicts": [
                  { "verdict": "ACCEPTED", "label": "completed", "meaning": "SUCCESS" },
                  { "verdict": "FAILED", "label": "failed", "meaning": "FAILURE" },
                  { "verdict": "BLOCKED", "label": "blocked", "meaning": "BLOCKED" }
                ]
              } $display$::jsonb)
            ELSE declared.kind
          END
          ORDER BY declared.ordinal
        )
        FROM jsonb_array_elements(capabilities -> 'monitorKinds')
          WITH ORDINALITY AS declared(kind, ordinal)
      )
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'TASK_MONITOR';

UPDATE work_item_type_template
SET capabilities = jsonb_set(
      capabilities,
      '{monitorKinds}',
      (capabilities -> 'monitorKinds') || jsonb_build_array($kind$ {
        "key": "test",
        "allowedNodeTypes": ["TEST"],
        "allowedLaunchMethods": [],
        "fixedAgentMode": "test_runner",
        "allowedRuntimeProviders": ["claude", "codex", "opencode", "antigravity"],
        "allowedReasoningEfforts": ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "default"],
        "start": { "type": "NO_STATUS_CHANGE" },
        "done": { "type": "NORMALIZED_RESULT" },
        "acceptance": { "type": "NO_STATUS_CHANGE" },
        "supervision": { "type": "DIRECT_ACCEPTANCE" },
        "allowAddingAfterStart": false,
        "setupSettings": [
          { "setting": "machine", "required": true },
          { "setting": "worktreeBranch", "required": false },
          { "setting": "guidance", "required": false },
          { "setting": "runProvider", "required": true },
          { "setting": "runModel", "required": true },
          { "setting": "runEffort", "required": true },
          { "setting": "runFastMode", "required": false },
          { "setting": "nodeProvider", "required": true },
          { "setting": "nodeModel", "required": true },
          { "setting": "nodeEffort", "required": true },
          { "setting": "nodeFastMode", "required": false, "default": "false" }
        ],
        "itemSource": { "expansion": "LEAF_DESCENDANTS" },
        "display": {
          "itemName": "Test",
          "itemPluralName": "Tests",
          "nodeContent": "VERDICT",
          "verdicts": [
            { "verdict": "ACCEPTED", "label": "passed", "meaning": "SUCCESS", "reportOutcome": "PASSED" },
            { "verdict": "FAILED", "label": "failed", "meaning": "FAILURE", "reportOutcome": "FAILED" },
            { "verdict": "BLOCKED", "label": "blocked", "meaning": "BLOCKED" }
          ],
          "resultReport": { "reportType": "TEST_REPORT", "label": "Test report" }
        }
      } $kind$::jsonb)
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'TASK_MONITOR'
  AND NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(capabilities -> 'monitorKinds') AS declared(kind)
    WHERE declared.kind ->> 'key' = 'test'
  );

UPDATE work_item_type_template
SET allowed_parent_types = allowed_parent_types || '["TEST"]'::jsonb,
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'TASK_MONITOR'
  AND NOT (allowed_parent_types ? 'TEST');
