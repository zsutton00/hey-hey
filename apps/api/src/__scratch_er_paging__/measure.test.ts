import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { startInMemoryPostgres } from 'src/__tests__/helpers/in-memory-postgres';
import { ExternalRecordService } from 'src/modules/external-records/external-record.service';

jest.setTimeout(300_000);

const GOOD = `'{"type":"GITHUB_PULL_REQUEST","repositoryName":"h/a","pullRequestNumber":1}'::jsonb`;

it('measures two consecutive pages across a long unreadable gap', async () => {
  const database = await startInMemoryPostgres();
  const db = new PrismaClient({
    datasources: { db: { url: database.url } },
    log: [{ emit: 'event', level: 'query' }],
  });
  await db.$connect();
  let statements: string[] = [];
  db.$on('query', (event) => statements.push(event.query));
  const service = new ExternalRecordService(
    { db } as never,
    undefined as never,
    undefined as never,
  );
  await db.$executeRawUnsafe(
    `ALTER TYPE external_record_type ADD VALUE 'FUTURE_TYPE'`,
  );
  await db.$executeRawUnsafe(`SET session_replication_role = replica`);

  const insert = (
    project: string,
    name: string,
    second: number,
    kind: 'good' | 'unknown' | 'locator',
  ) =>
    db.$executeRawUnsafe(
      `INSERT INTO external_records (id, organization_id, project_id, integration_id, provider, record_type, provider_external_id, source_url, display_label, observed_at, locator)
       VALUES ('${project}-${name}','o','${project}','i-${project}','GITHUB','${kind === 'unknown' ? 'FUTURE_TYPE' : 'GITHUB_PULL_REQUEST'}','${name}','u','l',
       timestamptz '2026-09-01' - interval '${second} seconds', ${kind === 'locator' ? `'{}'::jsonb` : GOOD})`,
    );

  // Newest first: A, 120 unreadable, B, 3 unreadable.
  for (const scenario of ['unknown', 'locator', 'mixed'] as const) {
    const kind = (index: number) =>
      scenario === 'mixed' ? (index % 2 ? 'unknown' : 'locator') : scenario;
    await insert(scenario, 'A', 0, 'good');
    for (let index = 0; index < 120; index += 1) {
      await insert(scenario, `gap-${index}`, index + 1, kind(index));
    }
    await insert(scenario, 'B', 500, 'good');
    for (let index = 0; index < 3; index += 1) {
      await insert(scenario, `tail-${index}`, 600 + index, kind(index));
    }
  }
  await db.$executeRawUnsafe(`ANALYZE external_records`);

  const rowsExamined = async () => {
    await db.$queryRawUnsafe(`SELECT pg_stat_force_next_flush()::text`);
    await db.$queryRawUnsafe(`SELECT pg_stat_clear_snapshot()::text`);
    const [row] = await db.$queryRawUnsafe<
      { read: bigint; seq: bigint; idx: bigint }[]
    >(
      `SELECT coalesce(seq_tup_read,0) AS seq, coalesce(idx_tup_fetch,0) AS idx, coalesce(seq_tup_read,0) + coalesce(idx_tup_fetch,0) AS read
       FROM pg_stat_user_tables WHERE relname = 'external_records'`,
    );
    return Number(row!.read);
  };

  const warnings = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);

  for (const scenario of ['unknown', 'locator', 'mixed'] as const) {
    for (const limit of [1, 25]) {
      let cursor: string | undefined;
      const logged: string[][] = [];
      for (const pageNumber of [1, 2]) {
        const before = await rowsExamined();
        statements = [];
        warnings.mockClear();
        const page = await service.list('o' as never, scenario as never, {
          limit,
          cursor,
        });
        const reads = statements.filter((sql) =>
          sql.includes('external_records'),
        ).length;
        const ids = warnings.mock.calls.map(
          (call) => (call[1] as { externalRecordId: string }).externalRecordId,
        );
        logged.push(ids);
        const examined = (await rowsExamined()) - before;
        process.stdout.write(
          `${scenario} limit=${limit} page=${pageNumber} reads=${reads} examined=${examined} warnings=${ids.length} records=${page.records.map((r) => r.id.split('-')[1]).join(',')} more=${page.nextCursor !== null}\n`,
        );
        cursor = page.nextCursor ?? undefined;
        if (!cursor) {
          break;
        }
      }
      const all = logged.flat();
      process.stdout.write(
        `${scenario} limit=${limit} total warnings=${all.length} distinct=${new Set(all).size}\n`,
      );
    }
  }

  // Search wildcard semantics, to be preserved.
  for (const query of ['%', '_', '\\', 'GAP-1', ' a ']) {
    try {
      const page = await service.list('o' as never, 'unknown' as never, {
        query,
        limit: 100,
      });
      process.stdout.write(
        `query ${JSON.stringify(query)} -> ${page.records.length}\n`,
      );
    } catch (error) {
      process.stdout.write(
        `query ${JSON.stringify(query)} threw ${(error as Error).message.slice(-200)}\n`,
      );
    }
  }
  const wildcard = await db.externalRecord.findMany({
    where: {
      projectId: 'locator',
      providerExternalId: { contains: 'g_p', mode: 'insensitive' },
    },
  });
  process.stdout.write(`prisma contains "g_p" -> ${wildcard.length}\n`);

  await db.$disconnect();
  await database.close();
});
