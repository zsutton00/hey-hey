-- Remove the eight Refining and Generating statuses from Task (STANDARD) and
-- Bug (BUG), in the built-in definitions and in every project's own copy, and
-- move the items still in one of them to Backlog. Everything changes in one
-- transaction. Other types keep these statuses.
--
-- Changing a type normally leaves its items alone. Moving them here is a
-- one-time exception. An item goes to BACKLOG when its type defines it, and
-- otherwise to the type's first remaining status.
DO $migration$
DECLARE
  adjusted RECORD;
  moved RECORD;
  touched INTEGER;
BEGIN
  CREATE OR REPLACE FUNCTION pg_temp.is_removed_status(status TEXT) RETURNS BOOLEAN
  LANGUAGE sql IMMUTABLE AS $fn$
    SELECT status IN (
      'REFINING_DESCRIPTION', 'REFINING_DETAILS', 'REFINING_ACCEPTANCE_CRITERIA',
      'GENERATING_DESCRIPTION', 'GENERATING_DETAILS',
      'GENERATING_DESCRIPTION_AND_DETAILS', 'GENERATING_ACCEPTANCE_CRITERIA',
      'GENERATING_ALL'
    )
  $fn$;

  -- Filters `statuses` and `agentSettableStatuses` of a type definition by
  -- name, keeping order, meanings and every other field. A type may not have an
  -- empty status list, so one that held only removed statuses gets BACKLOG.
  CREATE OR REPLACE FUNCTION pg_temp.without_removed_statuses(definition JSONB) RETURNS JSONB
  LANGUAGE plpgsql AS $fn$
  DECLARE
    result JSONB := definition;
    kept JSONB;
    emptied BOOLEAN := FALSE;
  BEGIN
    IF jsonb_typeof(definition -> 'statuses') = 'array' THEN
      SELECT COALESCE(jsonb_agg(entry ORDER BY position), '[]'::jsonb) INTO kept
      FROM jsonb_array_elements(definition -> 'statuses') WITH ORDINALITY AS s(entry, position)
      WHERE pg_temp.is_removed_status(entry ->> 'name') IS NOT TRUE;

      emptied := jsonb_array_length(kept) = 0 AND jsonb_array_length(definition -> 'statuses') > 0;
      IF emptied THEN
        kept := '[{"name":"BACKLOG","meaning":{"kind":"CUSTOM","text":"Backlog"}}]'::jsonb;
      END IF;
      result := jsonb_set(result, '{statuses}', kept);
    END IF;

    IF jsonb_typeof(definition -> 'agentSettableStatuses') = 'array' THEN
      SELECT COALESCE(jsonb_agg(entry ORDER BY position), '[]'::jsonb) INTO kept
      FROM jsonb_array_elements(definition -> 'agentSettableStatuses') WITH ORDINALITY AS s(entry, position)
      WHERE pg_temp.is_removed_status(entry #>> '{}') IS NOT TRUE;

      IF emptied THEN
        kept := '["BACKLOG"]'::jsonb || kept;
      END IF;
      result := jsonb_set(result, '{agentSettableStatuses}', kept);
    END IF;

    RETURN result;
  END
  $fn$;

  -- Where an item of this type goes, read after the definitions have changed.
  CREATE OR REPLACE FUNCTION pg_temp.replacement_status(item_project TEXT, item_type TEXT) RETURNS TEXT
  LANGUAGE sql STABLE AS $fn$
    SELECT CASE
             WHEN effective.statuses @> '[{"name":"BACKLOG"}]'::jsonb THEN 'BACKLOG'
             ELSE COALESCE(effective.statuses #>> '{0,name}', 'BACKLOG')
           END
    FROM (
      SELECT COALESCE(
        (SELECT d.statuses FROM work_item_type d
         WHERE d.project_id = item_project AND d.type_key = item_type),
        (SELECT t.statuses FROM work_item_type_template t WHERE t.type_key = item_type)
      ) AS statuses
    ) effective
  $fn$;

  -- 1. Built-in types.
  --
  -- updated_at stays as it is here and on project rows: a pending type proposal
  -- records it as the version it was reviewed against, and the registry notices
  -- the change from the content.
  SELECT count(*) INTO touched
  FROM work_item_type_template WHERE type_key IN ('STANDARD', 'BUG');
  IF touched <> 2 THEN
    RAISE EXCEPTION 'Cannot remove the refinement statuses; the canonical STANDARD or BUG template is missing';
  END IF;

  UPDATE work_item_type_template t
  SET statuses = filtered.definition -> 'statuses',
      agent_settable_statuses = filtered.definition -> 'agentSettableStatuses'
  FROM (
    SELECT id, pg_temp.without_removed_statuses(jsonb_build_object(
      'statuses', statuses, 'agentSettableStatuses', agent_settable_statuses)) AS definition
    FROM work_item_type_template
    WHERE type_key IN ('STANDARD', 'BUG')
  ) filtered
  WHERE t.id = filtered.id;

  -- 2. Project-owned definitions, including archived ones.
  FOR adjusted IN
    WITH filtered AS (
      SELECT id, project_id, type_key, statuses AS before, agent_settable_statuses AS agent_before,
             pg_temp.without_removed_statuses(jsonb_build_object(
               'statuses', statuses, 'agentSettableStatuses', agent_settable_statuses)) AS definition
      FROM work_item_type
      WHERE type_key IN ('STANDARD', 'BUG')
    ),
    updated AS (
      UPDATE work_item_type d
      SET statuses = filtered.definition -> 'statuses',
          agent_settable_statuses = filtered.definition -> 'agentSettableStatuses'
      FROM filtered
      WHERE d.id = filtered.id
        AND (filtered.definition -> 'statuses' IS DISTINCT FROM filtered.before
             OR filtered.definition -> 'agentSettableStatuses' IS DISTINCT FROM filtered.agent_before)
      RETURNING filtered.project_id, filtered.type_key,
        NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(filtered.before) AS s(entry)
          WHERE pg_temp.is_removed_status(entry ->> 'name') IS NOT TRUE
        ) AS had_only_removed
    )
    SELECT * FROM updated ORDER BY project_id, type_key
  LOOP
    IF adjusted.had_only_removed THEN
      RAISE NOTICE 'Refinement statuses: % in project % had no other status and now has only BACKLOG',
        adjusted.type_key, adjusted.project_id;
    ELSE
      RAISE NOTICE 'Refinement statuses: removed from the customised % type in project %',
        adjusted.type_key, adjusted.project_id;
    END IF;
  END LOOP;

  -- 3 and 4. Items and their events. tasks.updated_at stays as it is, because
  -- nobody edited the items. Removed items (archived_at) move too, but search
  -- and the graph have already dropped them, so they are not announced.
  FOR moved IN
    WITH candidates AS (
      SELECT t.id, t.type, t.status AS previous_status,
             pg_temp.replacement_status(t.project_id, t.type) AS new_status
      FROM tasks t
      WHERE t.type IN ('STANDARD', 'BUG')
        AND pg_temp.is_removed_status(t.status)
    ),
    updated AS (
      UPDATE tasks t
      SET status = candidates.new_status
      FROM candidates
      WHERE t.id = candidates.id
      RETURNING t.id, t.type, t.organization_id, t.project_id, t.initiative_id,
                t.archived_at, candidates.previous_status, candidates.new_status
    ),
    identified AS MATERIALIZED (
      SELECT updated.*, gen_random_uuid()::text AS correlation_id
      FROM updated
    ),
    -- Search and the graph learn a status only from this event. The shape is
    -- the one TaskService publishes; a trigger assigns sequence_number.
    announced AS (
      INSERT INTO outbox_events (
        id, correlation_id, causation_id, event_type, aggregate_type,
        aggregate_id, payload, headers, status, partition_key,
        source_service, source_method, organization_id, project_id
      )
      SELECT gen_random_uuid()::text,
             correlation_id,
             correlation_id,
             'task.status_changed',
             'task',
             id,
             jsonb_strip_nulls(jsonb_build_object(
               'payloadType', 'task.status_changed',
               'previousStatus', previous_status,
               'newStatus', new_status,
               'organizationId', organization_id,
               'projectId', project_id,
               'initiativeId', initiative_id
             )),
             jsonb_build_object(
               'traceId', correlation_id,
               'causationId', correlation_id,
               'sourceService', 'FlywayMigration'
             ),
             'PENDING'::"OutboxEventStatus",
             organization_id,
             'FlywayMigration',
             'remove_task_and_bug_refinement_statuses',
             organization_id,
             project_id
      FROM identified
      WHERE archived_at IS NULL
    )
    SELECT type, previous_status, new_status, count(*) AS items,
           count(*) FILTER (WHERE archived_at IS NOT NULL) AS removed_items
    FROM identified
    GROUP BY type, previous_status, new_status
    ORDER BY type, previous_status, new_status
  LOOP
    RAISE NOTICE 'Refinement statuses: moved % % item(s) from % to % (% already removed)',
      moved.items, moved.type, moved.previous_status, moved.new_status, moved.removed_items;
  END LOOP;

  -- 5a. Pending edits to the two types carry a complete definition, at the root
  -- or under `definition`. Approving one as written would bring the statuses back.
  CREATE TEMP TABLE changed_type_proposals ON COMMIT DROP AS
  SELECT p.id
  FROM proposals p
  WHERE p.status = 'DRAFT'
    AND p.target_entity_type = 'WORK_ITEM_TYPE'
    AND (p.target_entity_id IN ('STANDARD', 'BUG') OR p.updates ->> 'key' IN ('STANDARD', 'BUG'));

  UPDATE proposals p
  SET updates = CASE
        WHEN jsonb_typeof(p.updates -> 'definition') = 'object'
          THEN jsonb_set(p.updates, '{definition}', pg_temp.without_removed_statuses(p.updates -> 'definition'))
        ELSE pg_temp.without_removed_statuses(p.updates)
      END,
      retained_original_target_content = CASE
        WHEN jsonb_typeof(p.retained_original_target_content -> 'definition') = 'object'
          THEN jsonb_set(p.retained_original_target_content, '{definition}',
                 pg_temp.without_removed_statuses(p.retained_original_target_content -> 'definition'))
        ELSE p.retained_original_target_content
      END
  WHERE p.id IN (SELECT id FROM changed_type_proposals);
  GET DIAGNOSTICS touched = ROW_COUNT;
  RAISE NOTICE 'Refinement statuses: checked % pending type proposal(s)', touched;

  -- Approval compares the live definition with the one that was reviewed. That
  -- record is append-only, so a corrected copy continues it. Without one, every
  -- pending edit to these types would be reported as a conflict.
  INSERT INTO proposal_reconciliation_revisions (
    proposal_id, previous_revision_id, source, bases, proposed_result, intent
  )
  SELECT latest.proposal_id, latest.id, latest.source,
         (SELECT COALESCE(jsonb_agg(
                   CASE WHEN jsonb_typeof(basis #> '{content,definition}') = 'object'
                     THEN jsonb_set(basis, '{content,definition}',
                            pg_temp.without_removed_statuses(basis #> '{content,definition}'))
                     ELSE basis
                   END ORDER BY position), '[]'::jsonb)
          FROM jsonb_array_elements(latest.bases) WITH ORDINALITY AS b(basis, position)),
         CASE WHEN jsonb_typeof(latest.proposed_result -> 'definition') = 'object'
           THEN jsonb_set(latest.proposed_result, '{definition}',
                  pg_temp.without_removed_statuses(latest.proposed_result -> 'definition'))
           ELSE pg_temp.without_removed_statuses(latest.proposed_result)
         END,
         latest.intent
  FROM (
    SELECT DISTINCT ON (r.proposal_id) r.*
    FROM proposal_reconciliation_revisions r
    WHERE r.proposal_id IN (SELECT id FROM changed_type_proposals)
    ORDER BY r.proposal_id, r.created_at DESC, r.id DESC
  ) latest;

  -- 5b. Pending Task and Bug proposals that set one of the statuses.
  --
  -- The type of an item a proposal names: the live item's, or, for one reserved
  -- by a grouped create that is still pending, the type that create gives it.
  CREATE OR REPLACE FUNCTION pg_temp.proposed_item_type(item_id TEXT) RETURNS TEXT
  LANGUAGE sql STABLE AS $fn$
    SELECT COALESCE(
      (SELECT t.type FROM tasks t WHERE t.id = item_id),
      (SELECT COALESCE(
                NULLIF(creator.updates ->> 'type', ''),
                (SELECT NULLIF(op ->> 'type', '')
                 FROM jsonb_array_elements(
                   CASE WHEN jsonb_typeof(creator.updates -> 'operations') = 'array'
                     THEN creator.updates -> 'operations' ELSE '[]'::jsonb END) AS o(op)
                 WHERE op ->> 'op' = 'workItem.create' AND op -> 'ref' = creator.updates -> 'root'
                 LIMIT 1),
                'STANDARD')
       FROM proposal_group_members member
       JOIN proposals creator ON creator.id = member.proposal_id
       WHERE member.reserved_target_entity_id = item_id
         AND creator.action = 'CREATE'
         AND creator.target_entity_type = 'TASK')
    )
  $fn$;

  -- Replaces the `status` of one proposal object when its item is a Task or Bug.
  CREATE OR REPLACE FUNCTION pg_temp.with_replacement_status(
    item_project TEXT, item_type TEXT, entry JSONB) RETURNS JSONB
  LANGUAGE sql STABLE AS $fn$
    SELECT CASE
             WHEN pg_temp.is_removed_status(entry ->> 'status') AND item_type IN ('STANDARD', 'BUG')
               THEN jsonb_set(entry, '{status}',
                      to_jsonb(pg_temp.replacement_status(item_project, item_type)))
             ELSE entry
           END
  $fn$;

  CREATE TEMP TABLE changed_item_proposals ON COMMIT DROP AS
  SELECT candidate.id, candidate.project_id, candidate.updates AS before,
         CASE
           WHEN jsonb_typeof(candidate.updates -> 'operations') = 'array' THEN
             jsonb_set(candidate.updates, '{operations}', (
               SELECT COALESCE(jsonb_agg(
                 CASE
                   WHEN op ->> 'op' = 'workItem.create' THEN
                     pg_temp.with_replacement_status(candidate.project_id,
                       COALESCE(NULLIF(op ->> 'type', ''), 'STANDARD'), op)
                   WHEN op ->> 'op' = 'workItem.update' AND op #>> '{ref,refType}' = 'temporary' THEN
                     pg_temp.with_replacement_status(candidate.project_id, (
                       SELECT COALESCE(NULLIF(created ->> 'type', ''), 'STANDARD')
                       FROM jsonb_array_elements(candidate.updates -> 'operations') AS c(created)
                       WHERE created ->> 'op' = 'workItem.create' AND created -> 'ref' = op -> 'ref'
                       LIMIT 1), op)
                   WHEN op ->> 'op' = 'workItem.update' THEN
                     pg_temp.with_replacement_status(candidate.project_id,
                       pg_temp.proposed_item_type(op #>> '{ref,id}'), op)
                   ELSE op
                 END ORDER BY position), '[]'::jsonb)
               FROM jsonb_array_elements(candidate.updates -> 'operations')
                 WITH ORDINALITY AS o(op, position)))
           ELSE
             pg_temp.with_replacement_status(candidate.project_id,
               CASE
                 WHEN NULLIF(candidate.updates ->> 'type', '') IS NOT NULL THEN candidate.updates ->> 'type'
                 WHEN candidate.action = 'CREATE' THEN 'STANDARD'
                 ELSE pg_temp.proposed_item_type(candidate.target_entity_id)
               END, candidate.updates)
         END AS after
  FROM proposals candidate
  WHERE candidate.status = 'DRAFT'
    AND candidate.target_entity_type = 'TASK'
    AND candidate.action IN ('CREATE', 'UPDATE')
    AND candidate.updates::text ~ '(REFINING|GENERATING)_';

  DELETE FROM changed_item_proposals WHERE before = after;

  UPDATE proposals p
  SET updates = changed.after
  FROM changed_item_proposals changed
  WHERE p.id = changed.id;
  GET DIAGNOSTICS touched = ROW_COUNT;
  RAISE NOTICE 'Refinement statuses: updated % pending Task or Bug proposal(s)', touched;

  -- The recorded result must agree with the proposal: a later merge starts from it.
  INSERT INTO proposal_reconciliation_revisions (
    proposal_id, previous_revision_id, source, bases, proposed_result, intent
  )
  SELECT latest.proposal_id, latest.id, latest.source, latest.bases,
         CASE
           WHEN changed.after ? 'operations' THEN COALESCE((
             SELECT jsonb_object_agg(target.key,
               CASE WHEN target.key LIKE 'TASK:%' THEN
                 pg_temp.with_replacement_status(changed.project_id,
                   COALESCE(NULLIF(target.value ->> 'type', ''),
                     pg_temp.proposed_item_type(substr(target.key, 6)), 'STANDARD'), target.value)
               ELSE target.value END)
             FROM jsonb_each(latest.proposed_result) AS target), latest.proposed_result)
           ELSE jsonb_set(latest.proposed_result, '{status}', changed.after -> 'status')
         END,
         latest.intent
  FROM changed_item_proposals changed
  JOIN LATERAL (
    SELECT r.* FROM proposal_reconciliation_revisions r
    WHERE r.proposal_id = changed.id
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT 1
  ) latest ON TRUE;
END
$migration$;
