import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { startInMemoryPostgres } from 'src/__tests__/helpers/in-memory-postgres';
import { ExternalRecordService } from 'src/modules/external-records/external-record.service';
import { ExternalRecordService as OldService } from './old-service';

jest.setTimeout(300_000);

const GOOD = `'{"type":"GITHUB_PULL_REQUEST","repositoryName":"h/a","pullRequestNumber":1}'::jsonb`;
const T = `timestamptz '2026-09-01 00:00:00+00'`;
const SCENARIOS = ['unknown', 'locator', 'mixed'] as const;

it('compares before and after at volume', async () => {
  const database = await startInMemoryPostgres();
  const db = new PrismaClient({
    datasources: { db: { url: database.url } },
    log: [{ emit: 'event', level: 'query' }],
  });
  await db.$connect();
  let statements: string[] = [];
  db.$on('query', (event) => statements.push(event.query));
  await db.$executeRawUnsafe(
    `ALTER TYPE external_record_type ADD VALUE 'FUTURE_TYPE'`,
  );
  await db.$executeRawUnsafe(`SET session_replication_role = replica`);

  // Per project, newest first: 2000 readable, A, 120 unreadable, B, 3 unreadable, 10000 readable.
  for (const p of SCENARIOS) {
    const unreadable = (n: string) =>
      p === 'unknown' ? 'true' : p === 'locator' ? 'false' : `${n} % 2 = 1`;
    const insert = (select: string) =>
      db.$executeRawUnsafe(
        `INSERT INTO external_records (id, organization_id, project_id, integration_id, provider, record_type, provider_external_id, source_url, display_label, observed_at, locator)
         SELECT '${p}-' || name, 'o', '${p}', 'i-${p}', 'GITHUB', (CASE WHEN unknown THEN 'FUTURE_TYPE' ELSE 'GITHUB_PULL_REQUEST' END)::external_record_type,
                name, 'u', 'l', ${T} - second * interval '1 second', CASE WHEN good THEN ${GOOD} ELSE '{}'::jsonb END
         FROM (${select}) s`,
      );
    await insert(
      `SELECT 'new-' || n AS name, n AS second, false AS unknown, true AS good FROM generate_series(0, 1999) n`,
    );
    await insert(
      `SELECT 'A' AS name, 3000 AS second, false AS unknown, true AS good`,
    );
    await insert(
      `SELECT 'gap-' || n AS name, 3001 + n AS second, ${unreadable('n')} AS unknown, ${p === 'unknown' ? 'true' : p === 'locator' ? 'false' : 'n % 2 = 1'} AS good FROM generate_series(0, 119) n`,
    );
    await insert(
      `SELECT 'B' AS name, 4000 AS second, false AS unknown, true AS good`,
    );
    await insert(
      `SELECT 'tail-' || n AS name, 4001 + n AS second, ${unreadable('n')} AS unknown, ${p === 'unknown' ? 'true' : p === 'locator' ? 'false' : 'n % 2 = 1'} AS good FROM generate_series(0, 2) n`,
    );
    await insert(
      `SELECT 'old-' || n AS name, 5000 + n AS second, false AS unknown, true AS good FROM generate_series(0, 9999) n`,
    );
  }
  await db.$executeRawUnsafe(`ANALYZE external_records`);

  const rowsExamined = async () => {
    await db.$queryRawUnsafe(`SELECT pg_stat_force_next_flush()::text`);
    await db.$queryRawUnsafe(`SELECT pg_stat_clear_snapshot()::text`);
    const [row] = await db.$queryRawUnsafe<{ read: bigint }[]>(
      `SELECT coalesce(s.seq_tup_read,0) + coalesce((SELECT sum(idx_tup_read) FROM pg_stat_user_indexes WHERE relname = 'external_records'),0)::bigint AS read
       FROM pg_stat_user_tables s WHERE relname = 'external_records'`,
    );
    return Number(row!.read);
  };
  const warnings = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  const beforeA = Buffer.from(
    JSON.stringify({ observedAt: '2026-08-31T23:10:01.000Z', id: 'z' }),
  ).toString('base64url');

  for (const [label, Service] of [
    ['before', OldService],
    ['after', ExternalRecordService],
  ] as const) {
    const service = new Service(
      { db } as never,
      undefined as never,
      undefined as never,
    );
    for (const scenario of SCENARIOS) {
      for (const limit of [1, 25]) {
        let cursor: string | undefined = beforeA;
        const logged: string[] = [];
        for (const pageNumber of [1, 2]) {
          const start = await rowsExamined();
          statements = [];
          warnings.mockClear();
          const page = await service.list('o' as never, scenario as never, {
            limit,
            cursor,
          });
          const reads = statements.filter(
            (sql) =>
              sql.includes('external_records') && !sql.includes('pg_stat'),
          ).length;
          logged.push(
            ...warnings.mock.calls.map(
              (call) =>
                (call[1] as { externalRecordId: string }).externalRecordId,
            ),
          );
          const examined = (await rowsExamined()) - start;
          process.stdout.write(
            `${label} ${scenario} limit=${limit} page=${pageNumber} reads=${reads} examined=${examined} warnings=${warnings.mock.calls.length} first=${page.records[0]!.externalIdentity} last=${page.records.at(-1)!.externalIdentity}\n`,
          );
          cursor = page.nextCursor!;
        }
        process.stdout.write(
          `${label} ${scenario} limit=${limit} total=${logged.length} distinct=${new Set(logged).size}\n`,
        );
      }
    }
  }

  await db.$disconnect();
  await database.close();
});
