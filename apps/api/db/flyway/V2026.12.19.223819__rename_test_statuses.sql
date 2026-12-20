-- Rename the built-in Test statuses: BACKLOG becomes Draft, ACTIVE becomes
-- Ready and ON_HOLD becomes Paused. The type, the existing Tests and the events
-- that tell search and the graph about them change in one transaction.
-- Only the canonical template changes. Projects that own a complete Test
-- definition keep it, and their Tests keep their statuses.
-- ARCHIVED is universal, so it is agent-settable but not stored in `statuses`.
DO $migration$
DECLARE
  skipped RECORD;
  moved RECORD;
BEGIN
  UPDATE work_item_type_template
  SET statuses = $statuses$ [
        {"name":"Draft","meaning":{"kind":"CUSTOM","text":"Still being written"}},
        {"name":"Ready","meaning":{"kind":"CUSTOM","text":"Ready to run"}},
        {"name":"Paused","meaning":{"kind":"CUSTOM","text":"Not being run for now"}}
      ] $statuses$::jsonb,
      agent_settable_statuses = '["Draft","Ready","Paused","ARCHIVED"]'::jsonb,
      updated_at = CURRENT_TIMESTAMP
  WHERE type_key = 'TEST';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot rename Test statuses; the canonical TEST template is missing';
  END IF;

  FOR skipped IN
    SELECT CASE
             WHEN t.status = 'ARCHIVED' OR t.archived_at IS NOT NULL THEN 'archived'
             WHEN EXISTS (
               SELECT 1 FROM work_item_type d
               WHERE d.project_id = t.project_id AND d.type_key = 'TEST'
             ) THEN 'project-owned definition'
             ELSE 'left as ' || t.status
           END AS reason,
           count(*) AS items
    FROM tasks t
    WHERE t.type = 'TEST'
      AND (
        t.status NOT IN ('BACKLOG', 'ACTIVE', 'ON_HOLD')
        OR t.archived_at IS NOT NULL
        OR EXISTS (
          SELECT 1 FROM work_item_type d
          WHERE d.project_id = t.project_id AND d.type_key = 'TEST'
        )
      )
    GROUP BY 1
    ORDER BY 1
  LOOP
    RAISE NOTICE 'Test statuses: % Test(s) not moved: %', skipped.items, skipped.reason;
  END LOOP;

  -- tasks.updated_at stays as it is: runs record it as the Test's version, so
  -- changing it would label every past run as made with an older version.
  FOR moved IN
    WITH renamed (previous_status, new_status) AS (
      VALUES ('BACKLOG', 'Draft'), ('ACTIVE', 'Ready'), ('ON_HOLD', 'Paused')
    ),
    updated AS (
      UPDATE tasks t
      SET status = renamed.new_status
      FROM renamed
      WHERE t.type = 'TEST'
        AND t.status = renamed.previous_status
        AND t.archived_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM work_item_type d
          WHERE d.project_id = t.project_id AND d.type_key = 'TEST'
        )
      RETURNING t.id, t.organization_id, t.project_id, t.initiative_id,
                renamed.previous_status, renamed.new_status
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
             'rename_test_statuses',
             organization_id,
             project_id
      FROM identified
    )
    SELECT previous_status, new_status, count(*) AS items
    FROM identified
    GROUP BY previous_status, new_status
    ORDER BY previous_status
  LOOP
    RAISE NOTICE 'Test statuses: moved % Test(s) from % to %', moved.items, moved.previous_status, moved.new_status;
  END LOOP;
END
$migration$;
