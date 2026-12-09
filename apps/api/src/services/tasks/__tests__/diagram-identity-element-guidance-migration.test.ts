import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const testPostgres =
  process.env.RUN_DIAGRAM_MIGRATION_TESTS === '1' ? it : it.skip;
const migrationsDir = resolve(process.cwd(), 'db/flyway');
const read = (file: string) =>
  readFileSync(resolve(migrationsDir, file), 'utf8');
// The shipped role guidance, as the UX flow migration left it.
const uxFlow = read('V2026.10.29.002902__teach_diagram_ux_flow_kind.sql');
const shippedSemantics = uxFlow.slice(
  0,
  uxFlow.indexOf('UPDATE work_item_type_template'),
);
const startEnd = read(
  'V2026.11.29.072127__teach_diagram_start_end_markers.sql',
);
const migration = read(
  'V2026.12.06.212231__teach_diagram_identity_elements.sql',
);

describe('Diagram identity element guidance migration', () => {
  testPostgres(
    'teaches the identity element rule and example once in canonical and project standards, leaving edited project wording alone',
    () => {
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
          writing_standards jsonb,
          updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TEMP TABLE work_item_type (
          id serial PRIMARY KEY,
          type_key text NOT NULL,
          writing_standards jsonb,
          updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        ${shippedSemantics}
        INSERT INTO work_item_type_template (type_key, writing_standards) VALUES
          ('DIAGRAM', jsonb_build_object(
            'create', pg_temp.ux_flow_updated_diagram_semantics(),
            'edit', pg_temp.ux_flow_updated_diagram_semantics())),
          ('DIAGRAM_ELEMENT', jsonb_build_object(
            'create', pg_temp.ux_flow_updated_diagram_semantics(),
            'edit', pg_temp.ux_flow_updated_diagram_semantics()));
        ${startEnd}
        INSERT INTO work_item_type (type_key, writing_standards)
          SELECT type_key, writing_standards FROM work_item_type_template;
        INSERT INTO work_item_type (type_key, writing_standards) VALUES
          ('DIAGRAM', '{"create":"Our own Diagram wording.","edit":"Our own edit wording."}');
        ${migration}
        ${migration}
        DO $test$
        DECLARE standards jsonb; field text;
        BEGIN
          SELECT writing_standards INTO standards FROM work_item_type_template
            WHERE type_key = 'DIAGRAM_ELEMENT';
          FOREACH field IN ARRAY ARRAY['create', 'edit'] LOOP
            IF (length(standards->>field) - length(replace(standards->>field,
                '**Shared part.**', ''))) / length('**Shared part.**') <> 1
              OR (length(standards->>field) - length(replace(standards->>field,
                'Set the canonical reference to its identity element', '')))
                / length('Set the canonical reference to its identity element') <> 1 THEN
              RAISE EXCEPTION 'Canonical % standards must teach identity elements exactly once', field;
            END IF;
            IF standards->>field NOT LIKE '%START marks entry into the depicted process%' THEN
              RAISE EXCEPTION 'Earlier guidance must be kept in %', field;
            END IF;
          END LOOP;
          IF EXISTS (
            SELECT 1 FROM work_item_type p JOIN work_item_type_template t USING (type_key)
            WHERE p.writing_standards->>'create' <> 'Our own Diagram wording.'
              AND p.writing_standards <> t.writing_standards
          ) THEN
            RAISE EXCEPTION 'Project copies of the canonical standards must be taught too';
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM work_item_type
            WHERE writing_standards = '{"create":"Our own Diagram wording.","edit":"Our own edit wording."}'
          ) THEN
            RAISE EXCEPTION 'Edited project wording must be left alone';
          END IF;
        END
        $test$;
        ROLLBACK;
        SELECT 'Identity element guidance migration invariants passed';
      `,
        },
      );
      expect(output).toContain(
        'Identity element guidance migration invariants passed',
      );
    },
  );
});
