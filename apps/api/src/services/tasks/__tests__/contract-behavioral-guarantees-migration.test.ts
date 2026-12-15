import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function migration(file: string) {
  return readFileSync(resolve('db/flyway', file), 'utf8');
}

function literal(sql: string, tag: string) {
  return sql.split('$' + tag + '$')[1]!;
}

const sql = migration(
  'V2026.12.15.065941__teach_contract_behavioral_guarantees.sql',
);
const purpose = `A Contract records one durable agreement the project deliberately recognizes between features or other participating entities. It identifies the provider, the interaction it owns, the conditions that trigger its obligation and the observable effect a consumer can rely on. Consumers can rely on that effect without knowing how the provider achieves it.

Code, schemas, tests and current usage can reveal a candidate or demonstrate fulfillment or breach. They cannot establish project intent on their own. Always raise a breach with the user as high priority.

For example, the marketing-start interface defines the accepted request. The project guarantees that accepting it starts the marketing workflow. Draining a queue during startup is an internal detail unless the project deliberately promises an observable outcome at that boundary.`;
const guidance = `## Behavioral guarantees

What effect has the project agreed one participant can rely on another to provide? Imagine two implementations that satisfy the same interface definition. What observable difference would make one fail the agreement? Use that difference to describe the promise. An effect can still matter to the project when code enforces it.

Cite the authoritative interface for exact representation. Include a representation constraint only when the project deliberately guarantees it. A list of current options does not establish that the set is closed.

When assessing a change, identify the previously accepted condition that would cease to be honored or the guaranteed outcome a conforming consumer would lose. A representation change alone does not establish a breach. An unchanged representation does not establish continued fulfillment.`;

it('publishes the approved purpose and introduces both guides without the purpose example', () => {
  expect(literal(sql, 'contract_description')).toBe(purpose);
  const section = literal(sql, 'behavioral_guarantees');
  expect(section).toBe(guidance);
  expect(section).not.toMatch(/marketing-start|Draining a queue/);
  expect(sql).toContain("ARRAY['create', 'edit']");
  expect(sql).toContain(String.raw`guidance || E'\n\n' || original`);
});

it('requires the canonical Contract and limits changes to its purpose, standards and timestamp', () => {
  expect(sql).toMatch(
    /IF NOT FOUND THEN\s+RAISE EXCEPTION '.*canonical Contract template is missing'/,
  );
  expect(sql.match(/UPDATE\s+\w+\s+SET/gi)).toEqual([
    expect.stringMatching(/^UPDATE work_item_type_template\s+SET$/),
  ]);
  expect(sql).toContain("WHERE type_key = 'CONTRACT';");
  for (const column of [
    'name',
    'section_definitions',
    'allowed_parent_types',
    'allowed_child_types',
    'edge_targets',
    'allowed_statuses',
    'required_scalars',
    'forbidden_scalars',
    'parentage',
    'tracking',
    'agent_settable_statuses',
    'anchorable_report_types',
    'capabilities',
    'graph_configuration',
    'agent_guidance',
  ]) {
    expect(sql).not.toMatch(new RegExp('\\b' + column + '"?\\s*=', 'i'));
  }
});

const postgresTest =
  process.env.RUN_CONTRACT_MIGRATION_TESTS === '1' ? it : it.skip;
postgresTest(
  'preserves both existing guides, project overrides, other types and saved Contracts on replay',
  () => {
    const previous = migration(
      'V2026.08.27.2__harden_contract_single_promise_authoring.sql',
    );
    const example = migration(
      'V2026.09.03.1__move_contract_example_into_canonical_definition.sql',
    );
    const output = execFileSync(
      'psql',
      ['-X', '-qAt', '--dbname=postgres', '--set=ON_ERROR_STOP=1'],
      {
        encoding: 'utf8',
        input: `
    BEGIN;
    SET LOCAL search_path = pg_temp;
    CREATE TEMP TABLE work_item_type_template(type_key text PRIMARY KEY, description text, writing_standards jsonb, updated_at timestamptz);
    CREATE TEMP TABLE work_item_type(project_id text, type_key text, description text, writing_standards jsonb);
    CREATE TEMP TABLE tasks(type text, name text, description text);
    INSERT INTO work_item_type_template VALUES
      ('CONTRACT',$old$${literal(example, 'contract_description')}$old$,jsonb_build_object(
        'create',$old$${literal(previous, 'contract_create')}$old$,
        'edit',$old$${literal(previous, 'contract_edit')}$old$,
        'other','retain'),now()),
      ('BUG','Product defect','{"create":"Describe impact","edit":"Keep reproduction steps"}',now());
    INSERT INTO work_item_type VALUES ('billing','CONTRACT','Partner agreement','{"create":"Identify both parties","edit":"Preserve commitments"}');
    INSERT INTO tasks VALUES ('CONTRACT','Payment receipt','Every captured payment produces a receipt for the buyer.');
    CREATE TEMP VIEW protected_data AS
      SELECT to_jsonb(t) AS value FROM work_item_type_template t WHERE type_key='BUG'
      UNION ALL SELECT to_jsonb(o) FROM work_item_type o
      UNION ALL SELECT to_jsonb(c) FROM tasks c;
    CREATE TEMP TABLE original_data AS SELECT * FROM protected_data;
    ${sql}
    ${sql}
    SELECT description = $expected$${purpose}$expected$
      AND writing_standards = jsonb_build_object(
        'create',$expected$${guidance}\n\n${literal(previous, 'contract_create')}$expected$,
        'edit',$expected$${guidance}\n\n${literal(previous, 'contract_edit')}$expected$,
        'other','retain')
      AND NOT EXISTS (TABLE original_data EXCEPT ALL TABLE protected_data)
      AND NOT EXISTS (TABLE protected_data EXCEPT ALL TABLE original_data)
    FROM work_item_type_template WHERE type_key='CONTRACT';
    ROLLBACK;`,
      },
    );
    expect(output.trim()).toBe('t');
  },
);
