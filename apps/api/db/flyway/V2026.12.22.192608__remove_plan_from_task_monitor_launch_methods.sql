-- Task Monitor cannot run a Plan session, so no monitor kind offers it: not on
-- the canonical TASK_MONITOR type and not on any project's own copy, archived
-- ones included. Saved monitors that already chose Plan are left as they are.
-- Everything else in a definition is preserved, so a copy stays customised.
DO $migration$
DECLARE
  target text;
  definition record;
  declared record;
  kind jsonb;
  kinds jsonb;
  methods jsonb;
  settings jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM work_item_type_template WHERE type_key = 'TASK_MONITOR'
  ) THEN
    RAISE EXCEPTION 'Cannot remove Plan from Task Monitor: canonical TASK_MONITOR template is missing';
  END IF;

  FOREACH target IN ARRAY ARRAY['work_item_type_template', 'work_item_type'] LOOP
    FOR definition IN EXECUTE format(
      'SELECT id, capabilities FROM %I WHERE type_key = $1
         AND jsonb_typeof(capabilities -> ''monitorKinds'') = ''array''',
      target
    ) USING 'TASK_MONITOR' LOOP
      kinds := '[]'::jsonb;
      FOR declared IN
        SELECT value, ordinality
        FROM jsonb_array_elements(definition.capabilities -> 'monitorKinds')
          WITH ORDINALITY
        ORDER BY ordinality
      LOOP
        kind := declared.value;

        IF kind -> 'allowedLaunchMethods' ? 'plan' THEN
          methods := (kind -> 'allowedLaunchMethods') - 'plan';
          -- A kind with no launch method is invalid.
          IF methods = '[]'::jsonb THEN
            methods := '["open", "quick"]'::jsonb;
          END IF;
          kind := jsonb_set(kind, '{allowedLaunchMethods}', methods);
        END IF;

        -- A method setting may not name a method its kind no longer allows.
        IF jsonb_typeof(kind -> 'setupSettings') = 'array' THEN
          SELECT COALESCE(jsonb_agg(
            CASE
              WHEN entry.value ->> 'setting' IN ('nodeMethod', 'runMethod') THEN
                (entry.value
                  - CASE WHEN entry.value ->> 'default' = 'plan'
                      THEN 'default' ELSE '' END
                  - CASE WHEN entry.value -> 'allowedValues' ? 'plan'
                      THEN 'allowedValues' ELSE '' END)
                || CASE
                  WHEN entry.value -> 'allowedValues' ? 'plan'
                    AND (entry.value -> 'allowedValues') - 'plan' <> '[]'::jsonb
                  THEN jsonb_build_object(
                    'allowedValues', (entry.value -> 'allowedValues') - 'plan')
                  ELSE '{}'::jsonb
                END
              ELSE entry.value
            END
            ORDER BY entry.ordinality
          ), '[]'::jsonb)
          INTO settings
          FROM jsonb_array_elements(kind -> 'setupSettings')
            WITH ORDINALITY AS entry;
          kind := jsonb_set(kind, '{setupSettings}', settings);
        END IF;

        kinds := kinds || jsonb_build_array(kind);
      END LOOP;

      IF kinds <> definition.capabilities -> 'monitorKinds' THEN
        EXECUTE format(
          'UPDATE %I SET capabilities = jsonb_set(capabilities, ''{monitorKinds}'', $1)
             WHERE id = $2',
          target
        ) USING kinds, definition.id;
      END IF;
    END LOOP;

    EXECUTE format(
      'SELECT EXISTS (
         SELECT 1 FROM %I AS stored,
           jsonb_array_elements(
             CASE WHEN jsonb_typeof(stored.capabilities -> ''monitorKinds'') = ''array''
               THEN stored.capabilities -> ''monitorKinds'' ELSE ''[]''::jsonb END
           ) AS declared(kind)
         WHERE stored.type_key = $1
           AND declared.kind -> ''allowedLaunchMethods'' ? ''plan''
       )',
      target
    ) INTO definition USING 'TASK_MONITOR';
    IF definition.exists THEN
      RAISE EXCEPTION 'A TASK_MONITOR kind in % still allows Plan', target;
    END IF;
  END LOOP;
END
$migration$;
