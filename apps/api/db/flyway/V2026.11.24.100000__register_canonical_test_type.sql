-- Register the canonical system-owned Test definition. A Test is a reusable
-- check written in plain language. It sits under a Feature, under another Test
-- or at the top level of the project; where it sits only organizes it, and the
-- requirements it cites say what it verifies. A Test with child Tests is a
-- suite (purpose and scope) and one without is a leaf (steps and expected
-- outcome): which sections apply is decided from the children at read time, so
-- every content section is optional. The insert is skipped when the canonical
-- template already exists, so the migration is safe to repeat.
INSERT INTO work_item_type_template (
  id, type_key, name, role, icon_key, description, section_definitions,
  allowed_parent_types, edge_targets, statuses, required_scalars,
  forbidden_scalars, parentage, tracking, agent_settable_statuses,
  anchorable_report_types, writing_standards, session_role_guidance,
  maintenance_guidance, accepted_config_kinds, capabilities, graph_configuration,
  created_at, updated_at
)
SELECT
  gen_random_uuid(),
  'TEST',
  'Test',
  'work-item',
  'science',
  'A reusable check of delivered work, written in plain language. A leaf Test holds the steps to follow and the outcome expected; a suite, which is a Test with child Tests, holds its purpose and scope. Every Test cites the requirements it verifies, on one or several Features.',
  '[{"key":"purpose","kind":"markdown","label":"Purpose","required":false,"writingStandard":"Suites only. Say what this group of Tests proves and why the Tests are grouped together."},{"key":"scope","kind":"markdown","label":"Scope","required":false,"writingStandard":"Suites only. Say what is in and out of scope for this group, so a reader knows which behavior its Tests cover."},{"key":"steps","kind":"markdown","label":"Steps","required":false,"writingStandard":"Leaf Tests only. List the plain-language steps a person or runner follows, in order, as actions on the delivered product. Do not describe how the product is built."},{"key":"expectedOutcome","kind":"markdown","label":"Expected outcome","required":false,"writingStandard":"Leaf Tests only. State what must be observably true when the steps are done. Take it from the wording of the cited requirements, never from what the product happens to do today."},{"key":"requirements","kind":"json","label":"Requirements verified","required":false,"schemaRef":"#/components/schemas/TestRequirementCitations","writingStandard":"Write a JSON object with a `citations` list; each citation names a Feature and one of its requirements by id, for example {\"citations\":[{\"featureId\":\"<feature id>\",\"requirementId\":\"<requirement id>\"}]}. Cite every requirement the Test verifies, across as many Features as it needs, and each requirement once. Never copy requirement wording here."}]'::jsonb,
  '["FEATURE","TEST"]'::jsonb,
  '[{"edgeType":"RELATED_TO","targetTypeKeys":[]},{"edgeType":"DEPENDS_ON","targetTypeKeys":[]},{"edgeType":"DERIVES_FROM","targetTypeKeys":[]},{"edgeType":"EVOLVES","targetTypeKeys":["TEST"]}]'::jsonb,
  '[{"name":"BACKLOG","meaning":{"kind":"CUSTOM","text":"Draft"}},{"name":"ACTIVE","meaning":{"kind":"CUSTOM","text":"Ready to run"}},{"name":"ON_HOLD","meaning":{"kind":"CUSTOM","text":"Paused"}}]'::jsonb,
  '[]'::jsonb,
  '["dueDate","tag"]'::jsonb,
  '{"allowedParentEntityTypes":["TASK"]}'::jsonb,
  '{"allowedSourceTaskTypes":[],"allowedSourceEntityTypes":[]}'::jsonb,
  '["ACTIVE","BACKLOG","ON_HOLD"]'::jsonb,
  '[]'::jsonb,
  '{"create":"Create a Test under the Feature it checks, under a suite it belongs to, or at the top level of the project. Give a leaf its steps and expected outcome, give a suite its purpose and scope, and cite every requirement it verifies.","edit":"A Test is checked again and again, so edit it in place and keep it in step with the requirements it cites. Its status is its own lifecycle; results of runs are never written into it."}'::jsonb,
  '{"planning":"A Test with child Tests is a suite and a Test without is a leaf; a suite runs its leaf Tests in tree order. Place a Test under the Feature whose requirements it verifies, under a suite, or at the top level of the project: where it sits only organizes it, and the requirements it cites say what it verifies.","implementation":"Create Tests under the Feature whose requirements they verify, or under a suite of Tests."}'::jsonb,
  'A Test with child Tests is a suite (purpose and scope); one without is a leaf (steps and expected outcome). Keep a Test''s status its own lifecycle: results of runs are never written into it.',
  '[]'::jsonb,
  '{"requiresParent":false,"planEligible":false,"rendersInline":false,"showsInExplorerSidebar":true}'::jsonb,
  NULL,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM work_item_type_template WHERE type_key = 'TEST');
