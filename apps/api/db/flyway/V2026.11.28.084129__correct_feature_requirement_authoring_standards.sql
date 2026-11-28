-- The canonical FEATURE writing standards still teach the retired requirement
-- format: content-hash IDs that rotate on rename, a `requirement:` key the
-- strict schema rejects, and narrower citation types than the server accepts.
-- Keep only what the cite slots mean; the work-item guidance assembler now
-- supplies the payload mechanics. Project-owned complete overrides are not
-- touched. Each mode is rewritten only while it still carries the exact stale
-- text, so a re-run changes nothing.
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "work_item_type_template" WHERE "type_key" = 'FEATURE'
  ) THEN
    RAISE EXCEPTION
      'Cannot correct requirement authoring standards; canonical FEATURE template is missing';
  END IF;
END
$migration$;

WITH correction AS (
  SELECT
    $old_create$## Requirements — cite-fulfillment

Pass requirements via `initialRequirements` (not via `sections[]`). Each
requirement has three typed cite slots:

- **designedBy** — `DESIGN_DOC` cites: the design doc that specifies how this
  requirement is designed.
- **fulfilledBy** — non-CONTRACT `TASK` or `PLAN` cites: the task or plan that
  implements this requirement.
- **contracts** — CONTRACT `TASK` cites: a contract task formalizing the boundary
  this requirement establishes.

Canonical format rendered to the requirements section:
```
- The system rejects Y — @[DESIGN_DOC:uuid|Spec] @[TASK:uuid|Task Name]
```

Common cases:
1. **Add a cite to an existing requirement** — use `requirementOps` on a follow-up
   `edit_work_item` call with `op: "update"`, supplying the content-hash ID from
   `mintedRequirementIds` returned by this call.
2. **Add a new requirement** — include it in `initialRequirements` with cites.
   On an existing feature use `requirementOps` with `op: "add"`.
3. **Rename a requirement's text** — `op: "update"` with `requirement: "New text"` rotates
   the ID; subsequent ops in the same batch must use the new ID.
4. **Delete a requirement** — `op: "delete"` with `targetId` set to the content-hash ID.

A requirement accepted with no cites in any slot surfaces a `requirementLintFindings`
warning but does NOT block the proposal.$old_create$ AS old_create,
    $new_create$## Requirements — cite-fulfillment

Each requirement has three cite slots:

- **designedBy**: what specifies how the requirement is designed.
- **fulfilledBy**: the work that implements the requirement.
- **contracts**: the Contract that formalizes the boundary the requirement establishes.

A requirement with no cites in any slot surfaces a `requirementLintFindings`
warning but does NOT block the proposal.$new_create$ AS new_create,
    $old_edit$## Requirements — cite-fulfillment edits

Do NOT pass a `requirements` key in `sections[]` — use `requirementOps` instead.
Each op is one of:

- **add** — append (or insert before a named ID) a new requirement with initial cites.
- **update** — modify the statement text or patch cite slots with `{ add, remove }` arrays.
  Changing the text rotates the content-hash ID; subsequent ops in the same batch
  must use the new ID.
- **delete** — remove a requirement by its content-hash ID.

Slot rules:
- `designedBy` accepts only `DESIGN_DOC` cites.
- `fulfilledBy` accepts `TASK` (non-CONTRACT) or `PLAN` cites.
- `contracts` accepts `TASK` cites whose work-item type is CONTRACT.

Worked examples:
1. **Add a cite to an existing requirement**
   ```
   requirementOps: [{ op: "update", targetId: "<id>", fulfilledBy: { add: [{ entityType: "TASK", entityId: "<uuid>" }] } }]
   ```
2. **Add a new requirement with a design-doc cite**
   ```
   requirementOps: [{ op: "add", value: { requirement: "The system does X", designedBy: [{ entityType: "DESIGN_DOC", entityId: "<uuid>" }] } }]
   ```
3. **Rename a requirement (ID rotation)**
   ```
   requirementOps: [{ op: "update", targetId: "<old-id>", requirement: "New statement text" }]
   ```
   The response's `requirementLintFindings` will be empty if the new ID has cites.
4. **Delete a requirement**
   ```
   requirementOps: [{ op: "delete", targetId: "<id>" }]
   ```

Unfulfilled requirements (no cites in any slot) surface as `requirementLintFindings`
warnings in the response but do NOT block the proposed status.$old_edit$ AS old_edit,
    $new_edit$## Requirements — cite-fulfillment edits

Each requirement has three cite slots:

- **designedBy**: what specifies how the requirement is designed.
- **fulfilledBy**: the work that implements the requirement.
- **contracts**: the Contract that formalizes the boundary the requirement establishes.

A requirement with no cites in any slot surfaces a `requirementLintFindings`
warning but does NOT block the proposal.$new_edit$ AS new_edit
)
UPDATE "work_item_type_template" AS template
SET "writing_standards" = template."writing_standards" || jsonb_build_object(
      'create',
      replace(
        template."writing_standards"->>'create',
        correction.old_create,
        correction.new_create
      ),
      'edit',
      replace(
        template."writing_standards"->>'edit',
        correction.old_edit,
        correction.new_edit
      )
    ),
    "updated_at" = CURRENT_TIMESTAMP
FROM correction
WHERE template."type_key" = 'FEATURE'
  AND (
    position(correction.old_create IN template."writing_standards"->>'create') > 0
    OR position(correction.old_edit IN template."writing_standards"->>'edit') > 0
  );
