import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const migrationSql = readFileSync(
  resolve(
    process.cwd(),
    'db/flyway/V2026.12.14.001000__reduce_mockup_and_diagram_lifecycle.sql',
  ),
  'utf8',
);

describe('canonical Mockup and Diagram lifecycle migration', () => {
  it('stores Active as the only ordinary status, and agents may set Active and Archived', () => {
    const statuses = migrationSql.match(
      /SET statuses = \$statuses\$([\s\S]*?)\$statuses\$/,
    )?.[1];
    expect(JSON.parse(statuses ?? 'null')).toEqual([
      { name: 'ACTIVE', meaning: { kind: 'CUSTOM', text: 'Live and current' } },
    ]);
    expect(migrationSql).toContain(
      `agent_settable_statuses = '["ACTIVE","ARCHIVED"]'::jsonb`,
    );
    expect(migrationSql).toContain(`WHERE type_key IN ('mockup', 'DIAGRAM');`);
  });

  it('writes only canonical templates, never project-owned definitions or items', () => {
    expect(migrationSql.match(/UPDATE\s+\w+/g)).toEqual([
      'UPDATE work_item_type_template',
      'UPDATE work_item_type_template',
      'UPDATE work_item_type_template',
    ]);
    expect(migrationSql).not.toMatch(/\b(?:INSERT|DELETE|ALTER)\b/i);
    expect(migrationSql).not.toMatch(/work_item_type\b(?!_template)/);
  });
});
