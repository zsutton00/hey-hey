import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FEATURE_REQUIREMENT_VISUALS_GUIDANCE } from '../../../mcp/tools/tool-guidance';

const sql = readFileSync(
  resolve(
    process.cwd(),
    'db/flyway/V2026.12.21.234900__teach_feature_requirement_visuals.sql',
  ),
  'utf8',
);

it('appends the exact guidance block to canonical FEATURE create and edit standards only', () => {
  // Any drift from the code block would show the advice twice.
  expect(sql).toContain(
    `$visuals$${FEATURE_REQUIREMENT_VISUALS_GUIDANCE}$visuals$`,
  );
  for (const operation of ['create', 'edit']) {
    expect(sql).toContain(`'{${operation}}'`);
    expect(sql).toContain(`template."writing_standards"->>'${operation}'`);
  }
  expect(sql.match(/\|\| visuals_guidance.value/g)).toHaveLength(2);
  expect(sql).toContain(`WHERE template."type_key" = 'FEATURE'`);
  expect(sql).not.toMatch(/work_item_type_definition|project_work_item_type/i);
});
