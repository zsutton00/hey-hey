-- Retire the built-in Workflow and Workflow Step types for every project.
-- Diagram and Diagram Element replaced them; the definitions stay in the
-- catalog (archived, never deleted) so existing items, mentions, links and
-- history keep resolving.
ALTER TABLE work_item_type_template
  ADD COLUMN lifecycle_status text NOT NULL DEFAULT 'active',
  ADD CONSTRAINT work_item_type_template_lifecycle_status_check
    CHECK (lifecycle_status IN ('active', 'archived'));

UPDATE work_item_type_template
SET lifecycle_status = 'archived'
WHERE type_key IN ('workflow', 'workflow_step');

-- Active types must not point graph traversals at the retired keys. Only
-- DIAGRAM does: its read expansions list each retired key beside its Diagram
-- successor, so dropping the retired key leaves the same traversal.
UPDATE work_item_type_template
SET graph_configuration = regexp_replace(
      regexp_replace(
        graph_configuration::text,
        '"(workflow|workflow_step)", ', '', 'g'),
      ', "(workflow|workflow_step)"', '', 'g')::jsonb
WHERE type_key = 'DIAGRAM'
  AND graph_configuration::text ~ '"(workflow|workflow_step)"';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM work_item_type_template
    WHERE lifecycle_status = 'active'
      AND graph_configuration::text ~ '"(workflow|workflow_step)"'
  ) THEN
    RAISE EXCEPTION 'An active built-in type still references a retired Workflow type';
  END IF;
END $$;
