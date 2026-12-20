-- Move existing live Mockups and Diagrams to ACTIVE, the only live status now.
-- Left unchanged: ARCHIVED, SUPERSEDED (successor lineage), COMPLETED and
-- CANCELLED (reported for the user to decide), and items in projects that own a
-- complete definition of the type (their definition is authoritative).
-- BEGIN move live items to active
DO $move$
DECLARE
  skipped RECORD;
  moved RECORD;
BEGIN
  FOR skipped IN
    SELECT t.type AS type_key,
           CASE
             WHEN t.status IN ('COMPLETED', 'CANCELLED') THEN 'finished status ' || t.status
             WHEN t.status IN ('ARCHIVED', 'SUPERSEDED') THEN 'left as ' || t.status
             ELSE 'project-owned definition'
           END AS reason,
           count(*) AS items
    FROM tasks t
    WHERE t.type IN ('mockup', 'DIAGRAM')
      AND t.status <> 'ACTIVE'
      AND (
        t.status IN ('COMPLETED', 'CANCELLED', 'ARCHIVED', 'SUPERSEDED')
        OR EXISTS (
          SELECT 1 FROM work_item_type d
          WHERE d.project_id = t.project_id AND d.type_key = t.type
        )
      )
    GROUP BY 1, 2
    ORDER BY 1, 2
  LOOP
    RAISE NOTICE 'Active lifecycle: % % item(s) of type % not moved', skipped.items, skipped.reason, skipped.type_key;
  END LOOP;

  FOR moved IN
    WITH updated AS (
      UPDATE tasks t
      SET status = 'ACTIVE', updated_at = CURRENT_TIMESTAMP
      WHERE t.type IN ('mockup', 'DIAGRAM')
        AND t.status NOT IN ('ACTIVE', 'ARCHIVED', 'SUPERSEDED', 'COMPLETED', 'CANCELLED')
        AND NOT EXISTS (
          SELECT 1 FROM work_item_type d
          WHERE d.project_id = t.project_id AND d.type_key = t.type
        )
      RETURNING t.type
    )
    SELECT type AS type_key, count(*) AS items FROM updated GROUP BY type
  LOOP
    RAISE NOTICE 'Active lifecycle: moved % item(s) of type % to ACTIVE', moved.items, moved.type_key;
  END LOOP;
END
$move$;
-- END move live items to active
