-- Reduce the canonical Mockup and Diagram lifecycle to Active and Archived.
-- A Mockup or Diagram is approved when its proposal is approved, so no status
-- records acceptance; delivery is read from the work that implements it.
-- Only canonical templates change: complete project overrides keep their own
-- definitions. ARCHIVED is universal and is not stored in `statuses`.
DO $migration$
BEGIN
  IF (SELECT count(*) FROM work_item_type_template WHERE type_key IN ('mockup', 'DIAGRAM')) <> 2 THEN
    RAISE EXCEPTION 'Cannot reduce lifecycle; canonical mockup and DIAGRAM templates must both exist';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM work_item_type_template
    WHERE type_key = 'mockup'
      AND position('Active is the initial drafting state; Ready means the user has reviewed and accepted the preview. The assistant may move drafts between Backlog and Active but must not declare user acceptance.' IN writing_standards->>'create') > 0
      AND position('Material revisions to an accepted preview require renewed user acceptance before Ready; archive only at the user''s direction.' IN writing_standards->>'edit') > 0
  ) THEN
    RAISE EXCEPTION 'Cannot reduce lifecycle; expected Mockup create/edit lifecycle wording is missing';
  END IF;
END
$migration$;

UPDATE work_item_type_template
SET statuses = $statuses$ [{"name":"ACTIVE","meaning":{"kind":"CUSTOM","text":"Live and current"}}] $statuses$::jsonb,
    agent_settable_statuses = '["ACTIVE","ARCHIVED"]'::jsonb,
    updated_at = CURRENT_TIMESTAMP
WHERE type_key IN ('mockup', 'DIAGRAM');

UPDATE work_item_type_template
SET writing_standards = jsonb_set(
      jsonb_set(
        writing_standards,
        '{create}',
        to_jsonb(replace(
          writing_standards->>'create',
          'Active is the initial drafting state; Ready means the user has reviewed and accepted the preview. The assistant may move drafts between Backlog and Active but must not declare user acceptance.',
          'A Mockup starts Active and stays Active while it is live and current. It is approved when its proposal is approved, and any Active Mockup is the reviewed design. Whether it has been built is read from the work that implements it, not stored. Archive only at the user''s direction.'
        )),
        false
      ),
      '{edit}',
      to_jsonb(replace(
        writing_standards->>'edit',
        'Material revisions to an accepted preview require renewed user acceptance before Ready; archive only at the user''s direction.',
        'Revise a live Mockup through a proposal; it stays Active. Archive only at the user''s direction.'
      )),
      false
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE type_key = 'mockup';

-- Role guidance and maintenance guidance: append, so existing wording is kept.
WITH advice AS (
  SELECT type_key,
         label,
         $a$ Approved means the item's proposal was approved; "reviewed" means any live item that is not Archived. $a$ AS approval,
         $b$ Provisional intent is a pending proposal against the item or a future revision describing work not yet shipped; any other live item is current intent. $b$ AS provisional
  FROM (VALUES ('mockup', 'Mockup'), ('DIAGRAM', 'Diagram')) AS t(type_key, label)
)
UPDATE work_item_type_template AS template
SET session_role_guidance = jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            COALESCE(template.session_role_guidance, '{}'::jsonb),
            '{implementation}',
            to_jsonb(COALESCE(template.session_role_guidance->>'implementation', '') || advice.approval)
          ),
          '{planning}',
          to_jsonb(COALESCE(template.session_role_guidance->>'planning', '') || advice.approval)
        ),
        '{review}',
        to_jsonb(COALESCE(template.session_role_guidance->>'review', '') || advice.approval)
      ),
      '{research}',
      to_jsonb(COALESCE(template.session_role_guidance->>'research', '') || advice.approval || advice.provisional)
    ),
    maintenance_guidance = COALESCE(template.maintenance_guidance, '') ||
      ' A ' || advice.label || ' has two states: Active (live and current, the initial state) and Archived (retired, only at the user''s direction). Approval is proposal approval; do not treat a status as acceptance.',
    updated_at = CURRENT_TIMESTAMP
FROM advice
WHERE template.type_key = advice.type_key;
