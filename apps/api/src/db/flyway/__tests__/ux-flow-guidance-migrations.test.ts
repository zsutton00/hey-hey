import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function migration(name: string) {
  return readFileSync(resolve(process.cwd(), 'db/flyway', name), 'utf8');
}

const mockup = migration(
  'V2026.10.29.002901__teach_mockup_ux_flow_grouping.sql',
);
const diagram = migration('V2026.10.29.002902__teach_diagram_ux_flow_kind.sql');
const role = migration(
  'V2026.10.29.002903__add_mockup_ux_flow_role_advice.sql',
);

it('appends the same grouping guidance to canonical Mockup create and edit only', () => {
  for (const operation of ['create', 'edit']) {
    expect(mockup).toContain(`'{${operation}}'`);
    expect(mockup).toContain(`template."writing_standards"->>'${operation}'`);
  }
  expect(mockup.match(/\|\| ux_flow_guidance.value/g)).toHaveLength(2);
  expect(mockup).toContain(`WHERE template."type_key" = 'mockup'`);
  expect(mockup).toContain('RAISE EXCEPTION');
  for (const rule of [
    'UX_FLOW',
    'OVERVIEW',
    'actionLabel',
    'reservedEntityId',
    'one proposal group',
    'a substantial state gets its own Mockup',
    'A single screen with no conditions needs no flow',
    'keep the accepted screens',
    'new group for full review',
  ]) {
    expect(mockup).toContain(rule);
  }
});

it('chains exactly on the shipped screen-reference passage and teaches screen transitions', () => {
  const predecessor = migration(
    'V2026.10.27.194014__teach_diagram_mockup_screen_references.sql',
  );
  const old = diagram.match(/SELECT \$old\$([\s\S]*?)\$old\$/)![1];
  expect(old).toBe(predecessor.match(/SELECT \$new\$([\s\S]*?)\$new\$/)![1]);
  const text = diagram.match(/SELECT \$new\$([\s\S]*?)\$new\$/)![1]!;
  for (const rule of [
    'UX_FLOW at OVERVIEW level only',
    'reservedEntityId',
    'For other kinds, a same-round Mockup',
    '**UX flow transition.** Good:',
    'actionLabel',
    'Bad: a GENERIC "Request access" element',
    'left out if it leads nowhere new',
  ]) {
    expect(text).toContain(rule);
  }
  expect(diagram).toContain("WHERE type_key IN ('DIAGRAM', 'DIAGRAM_ELEMENT')");
  for (const operation of ['create', 'edit']) {
    expect(diagram).toContain(
      `position(pg_temp.ux_flow_previous_diagram_semantics() IN writing_standards->>'${operation}') > 0`,
    );
  }
});

it('appends journey advice to the three canonical Mockup roles without replacing other advice', () => {
  const advice = JSON.parse(role.match(/\$advice\$([\s\S]*?)\$advice\$/)![1]!);
  expect(Object.keys(advice).sort()).toEqual([
    'implementation',
    'planning',
    'review',
  ]);
  expect(advice.implementation).toContain(
    'raise any departure before making it',
  );
  expect(advice.planning).toContain('scope and verification');
  expect(advice.review).toContain('delivered journey follows its transitions');
  for (const key of Object.keys(advice)) {
    expect(role).toContain(
      `COALESCE(session_role_guidance->>'${key}', '') || ' ' || (advice.value->>'${key}')`,
    );
  }
  expect(role).toContain("WHERE type_key = 'mockup'");
  expect(role).toContain('RAISE EXCEPTION');
});

it('never rewrites project types or existing diagrams', () => {
  for (const sql of [mockup, diagram, role]) {
    expect(sql).not.toMatch(/UPDATE\s+"?work_item_type"?(?:\s|$)/i);
    expect(sql).not.toMatch(/UPDATE\s+"?task"?(?:\s|$)/i);
  }
});

it('does not reuse temporary function names from earlier migrations in the same connection', () => {
  const predecessor = migration(
    'V2026.10.27.194014__teach_diagram_mockup_screen_references.sql',
  );
  const names = (sql: string) =>
    [...sql.matchAll(/CREATE FUNCTION pg_temp\.(\w+)\(/g)].map(
      (match) => match[1],
    );
  expect(names(diagram)).toHaveLength(2);
  for (const name of names(diagram)) {
    expect(names(predecessor)).not.toContain(name);
  }
});

it('keeps JSON dollar quotes from forming Flyway placeholders', () => {
  for (const sql of [mockup, diagram, role]) {
    expect(sql).not.toMatch(/\$\{/);
  }
});

it('replaces the shipped size test with the cause rule in canonical Mockup and Diagram standards only', () => {
  const stateCause = migration(
    'V2026.12.23.071031__decide_user_flow_states_by_cause.sql',
  );
  const shipped =
    mockup + migration('V2026.12.17.000948__teach_user_flow_steps.sql');
  const pairs = [
    ...stateCause.matchAll(
      /\$old\$([\s\S]*?)\$old\$,\s*\$new\$([\s\S]*?)\$new\$/g,
    ),
  ].map(([, old, replacement]) => ({ old: old!, replacement: replacement! }));

  expect(pairs).toHaveLength(4);
  for (const { old } of pairs) {
    expect(shipped).toContain(old);
  }

  const replacements = pairs.map(({ replacement }) => replacement).join('\n');
  expect(replacements).not.toMatch(
    /substantial state|small state variation|Judge states by size/,
  );
  for (const rule of [
    'Decide states by cause, not size',
    'even when the screen barely changes',
    'hover, focus, pressed',
    'Never stack before-and-after states in one Mockup',
    'only hover-style variations, needs no flow',
  ]) {
    expect(replacements).toContain(rule);
  }

  expect(stateCause).toContain("WHERE type_key IN ('DIAGRAM', 'mockup')");
  expect(stateCause).not.toMatch(/UPDATE\s+"?work_item_type"?(?:\s|$)/i);
  expect(stateCause).not.toMatch(/UPDATE\s+"?task"?(?:\s|$)/i);
  expect(stateCause).not.toMatch(/\$\{/);
});

it('appends transition role guidance once to canonical Diagram standards and canonical-derived project copies', () => {
  const transitionRoles = migration(
    'V2026.11.03.224337__teach_diagram_transition_roles.sql',
  );
  for (const rule of [
    'PRIMARY_PROGRESSION',
    'ERROR_PATH',
    'RECOVERY',
    'RETURN',
    '"transitionRole": null',
    'leave `transitionRole` out',
    'Never infer it from a label',
    'several `PRIMARY_PROGRESSION` transitions',
    'In a `UX_FLOW` Diagram every transition must declare a role',
    'Every UX flow transition also needs a `transitionRole`',
  ]) {
    expect(transitionRoles).toContain(rule);
  }
  expect(transitionRoles).toContain('UPDATE work_item_type_template');
  expect(transitionRoles).toContain('UPDATE work_item_type\n');
  expect(
    transitionRoles.match(/position\('## Transition roles' IN/g),
  ).toHaveLength(4);
  expect(transitionRoles).toContain(
    "position('## Connecting elements to the project' IN writing_standards->>'create') > 0",
  );
});
