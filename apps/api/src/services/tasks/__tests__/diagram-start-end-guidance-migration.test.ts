import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const testPostgres =
  process.env.RUN_DIAGRAM_MIGRATION_TESTS === '1' ? it : it.skip;
const migrationsDir = resolve(process.cwd(), 'db/flyway');
const read = (file: string) =>
  readFileSync(resolve(migrationsDir, file), 'utf8');
// The shipped role guidance, as the UX flow and UI Start migrations left it.
const uxFlow = read('V2026.10.29.002902__teach_diagram_ux_flow_kind.sql');
const shippedSemantics = uxFlow.slice(
  0,
  uxFlow.indexOf('UPDATE work_item_type_template'),
);
const uiStart = read(
  'V2026.11.12.020000__add_canonical_diagram_ui_start_role.sql',
);
const teachUiStart = uiStart.slice(
  uiStart.indexOf('CREATE FUNCTION pg_temp.teach_ui_start'),
  uiStart.indexOf('UPDATE work_item_type_template\nSET writing_standards'),
);
const migration = read(
  'V2026.11.29.072127__teach_diagram_start_end_markers.sql',
);

describe('Diagram Start and End guidance migration', () => {
  testPostgres(
    'teaches START, END and the PROCESS rule once in canonical and project standards, leaving edited project wording alone',
    () => {
      // The shipped guidance migrations seed realistic standards into
      // session-local tables; nothing outside this transaction changes.
      const output = execFileSync(
        'psql',
        ['-X', '--dbname=postgres', '--set=ON_ERROR_STOP=1', '--quiet'],
        {
          encoding: 'utf8',
          input: `
        BEGIN;
        SET LOCAL search_path = pg_temp;
        CREATE TEMP TABLE work_item_type_template (
          type_key text PRIMARY KEY,
          section_definitions jsonb NOT NULL DEFAULT '[]',
          writing_standards jsonb,
          updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TEMP TABLE work_item_type (
          id serial PRIMARY KEY,
          type_key text NOT NULL,
          section_definitions jsonb NOT NULL DEFAULT '[]',
          writing_standards jsonb,
          updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ${shippedSemantics}
        ${teachUiStart}
        INSERT INTO work_item_type_template (type_key, writing_standards) VALUES
          ('DIAGRAM', jsonb_build_object(
            'create', 'Reuse first.' || chr(10) || chr(10)
              || pg_temp.teach_ui_start(pg_temp.ux_flow_updated_diagram_semantics()),
            'edit', 'Edit an existing Diagram.' || chr(10) || chr(10)
              || pg_temp.teach_ui_start(pg_temp.ux_flow_updated_diagram_semantics()))),
          ('OTHER', '{"create":"DIAGRAM_REFERENCE for an element that summarizes another Diagram.","edit":"x"}');
        INSERT INTO work_item_type (type_key, writing_standards)
          SELECT type_key, writing_standards FROM work_item_type_template;
        INSERT INTO work_item_type (type_key, writing_standards) VALUES
          ('DIAGRAM', '{"create":"Our own Diagram wording.","edit":"Our own edit wording."}');
        CREATE TEMP TABLE original_projects AS SELECT * FROM work_item_type;
        CREATE TEMP TABLE original_templates AS SELECT * FROM work_item_type_template;
        ${migration}
        ${migration}
        DO $test$
        DECLARE standards jsonb; field text;
        BEGIN
          SELECT writing_standards INTO standards FROM work_item_type_template
            WHERE type_key = 'DIAGRAM';
          FOREACH field IN ARRAY ARRAY['create', 'edit'] LOOP
            IF (length(standards->>field) - length(replace(standards->>field,
                'START marks entry into the depicted process', ''))) /
                length('START marks entry into the depicted process') <> 1 THEN
              RAISE EXCEPTION 'Canonical % standards must teach START exactly once', field;
            END IF;
            IF standards->>field NOT LIKE '%END marks where one path of the process ends%'
              OR standards->>field NOT LIKE '%several START or END elements%'
              OR standards->>field NOT LIKE '%A PROCESS Diagram needs at least one START and at least one END%'
              OR standards->>field NOT LIKE '%Other kinds may use either role or neither.%' THEN
              RAISE EXCEPTION 'Canonical % standards must state START, END and the PROCESS rule', field;
            END IF;
            IF standards->>field NOT LIKE '%UI_START instead for the entrance%' THEN
              RAISE EXCEPTION 'UI_START guidance must be kept in %', field;
            END IF;
          END LOOP;
          IF (SELECT writing_standards FROM work_item_type WHERE id = 1)
            <> standards THEN
            RAISE EXCEPTION 'Project copy of the canonical standards must be taught too';
          END IF;
          IF EXISTS (
            SELECT 1 FROM work_item_type p JOIN original_projects o USING (id)
            WHERE p.writing_standards->>'create' = 'Our own Diagram wording.'
              AND p.writing_standards <> o.writing_standards
          ) OR NOT EXISTS (
            SELECT 1 FROM work_item_type
            WHERE writing_standards = '{"create":"Our own Diagram wording.","edit":"Our own edit wording."}'
          ) THEN
            RAISE EXCEPTION 'Edited project wording must be left alone';
          END IF;
          IF (SELECT writing_standards FROM work_item_type_template WHERE type_key = 'OTHER')
            <> (SELECT writing_standards FROM original_templates WHERE type_key = 'OTHER') THEN
            RAISE EXCEPTION 'Other work-item types must not change';
          END IF;
        END
        $test$;
        ROLLBACK;
        SELECT 'Start and End guidance migration invariants passed';
      `,
        },
      );
      expect(output).toContain(
        'Start and End guidance migration invariants passed',
      );
    },
  );
});
