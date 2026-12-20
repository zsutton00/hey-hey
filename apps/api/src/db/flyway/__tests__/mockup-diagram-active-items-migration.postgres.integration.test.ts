import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Run through worktree:exec against its isolated local database.
const databaseTests =
  process.env.RUN_STATUS_MIGRATION_DB_TESTS === '1' ? describe : describe.skip;
const migration = readFileSync(
  resolve(
    process.cwd(),
    'db/flyway/V2026.12.14.001100__move_mockups_and_diagrams_to_active.sql',
  ),
  'utf8',
);
const begin = '-- BEGIN move live items to active\n';
const sql = migration.slice(
  migration.indexOf(begin) + begin.length,
  migration.indexOf('-- END move live items to active'),
);

databaseTests('Mockup and Diagram item status migration', () => {
  it('moves only live, non-overridden Mockups and Diagrams to ACTIVE', async () => {
    const prisma = new PrismaClient();
    try {
      await prisma.$transaction(async (tx) => {
        // Temp tables shadow the real ones so the shipped SQL runs without touching live data.
        await tx.$executeRawUnsafe(
          'CREATE TEMP TABLE tasks (id TEXT, type TEXT, status TEXT, project_id TEXT, updated_at TIMESTAMP) ON COMMIT DROP',
        );
        await tx.$executeRawUnsafe(
          'CREATE TEMP TABLE work_item_type (project_id TEXT, type_key TEXT) ON COMMIT DROP',
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO work_item_type VALUES ('overridden', 'DIAGRAM')`,
        );
        const rows: Array<[string, string, string, string]> = [
          ['m-backlog', 'mockup', 'BACKLOG', 'p'],
          ['m-ready', 'mockup', 'READY', 'p'],
          ['m-active', 'mockup', 'ACTIVE', 'p'],
          ['d-backlog', 'DIAGRAM', 'BACKLOG', 'p'],
          ['d-verifying', 'DIAGRAM', 'VERIFYING', 'p'],
          ['m-archived', 'mockup', 'ARCHIVED', 'p'],
          ['d-superseded', 'DIAGRAM', 'SUPERSEDED', 'p'],
          ['d-completed', 'DIAGRAM', 'COMPLETED', 'p'],
          ['d-cancelled', 'DIAGRAM', 'CANCELLED', 'p'],
          ['d-overridden', 'DIAGRAM', 'BACKLOG', 'overridden'],
          ['m-same-project-no-override', 'mockup', 'BACKLOG', 'overridden'],
          ['task-backlog', 'STANDARD', 'BACKLOG', 'p'],
          ['task-ready', 'STANDARD', 'READY', 'p'],
        ];
        for (const [id, type, status, project] of rows) {
          await tx.$executeRaw`INSERT INTO tasks (id, type, status, project_id) VALUES (${id}, ${type}, ${status}, ${project})`;
        }

        await tx.$executeRawUnsafe(`DO $m$ BEGIN\n${sql}\nEND; $m$;`);

        const after = await tx.$queryRaw<Array<{ id: string; status: string }>>`
          SELECT id, status FROM tasks`;
        const statusById = Object.fromEntries(
          after.map((row) => [row.id, row.status]),
        );
        expect(statusById).toEqual({
          'm-backlog': 'ACTIVE',
          'm-ready': 'ACTIVE',
          'm-active': 'ACTIVE',
          'd-backlog': 'ACTIVE',
          'd-verifying': 'ACTIVE',
          'm-archived': 'ARCHIVED',
          'd-superseded': 'SUPERSEDED',
          'd-completed': 'COMPLETED',
          'd-cancelled': 'CANCELLED',
          'd-overridden': 'BACKLOG',
          'm-same-project-no-override': 'ACTIVE',
          'task-backlog': 'BACKLOG',
          'task-ready': 'READY',
        });
      });
    } finally {
      await prisma.$disconnect();
    }
  });
});
