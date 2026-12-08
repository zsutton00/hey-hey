import { PrismaClient } from '@prisma/client';
import { startInMemoryPostgres } from 'src/__tests__/helpers/in-memory-postgres';
import { ExternalRecordService } from 'src/modules/external-records/external-record.service';

jest.setTimeout(300_000);

it('checks plans, timezones and filters', async () => {
  const database = await startInMemoryPostgres();
  const db = new PrismaClient({ datasources: { db: { url: database.url } } });
  await db.$connect();
  const service = new ExternalRecordService(
    { db } as never,
    undefined as never,
    undefined as never,
  );
  await db.$executeRawUnsafe(`SET session_replication_role = replica`);
  await db.$executeRawUnsafe(
    `INSERT INTO external_records (id, organization_id, project_id, integration_id, provider, record_type, provider_external_id, source_url, display_label, observed_at, locator)
     SELECT p || '-' || lpad(n::text, 6, '0'), 'o', p, 'i-' || p, 'GITHUB', 'GITHUB_PULL_REQUEST', n::text, 'u', 'label ' || n,
            timestamptz '2026-09-01 00:00:00.123+00' - n * interval '1 second',
            '{"type":"GITHUB_PULL_REQUEST","repositoryName":"h/a","pullRequestNumber":1}'::jsonb
     FROM generate_series(0, 19999) n, unnest(array['p1','p2','p3']) p`,
  );
  await db.$executeRawUnsafe(`ANALYZE external_records`);

  for (const extra of [
    '',
    `AND (observed_at, id) < (timestamptz '2026-08-31 20:00:00+00', 'p1-014400')`,
  ]) {
    const plan = await db.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
      `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) SELECT id, provider::text, locator FROM external_records
       WHERE organization_id = 'o' AND project_id = 'p1' ${extra}
       ORDER BY observed_at DESC, id DESC LIMIT 100`,
    );
    process.stdout.write(plan.map((r) => r['QUERY PLAN']).join('\n') + '\n');
  }

  for (const zone of ['UTC', 'Pacific/Auckland']) {
    await db.$executeRawUnsafe(`SET TIME ZONE '${zone}'`);
    const at = (n: number) =>
      new Date(Date.parse('2026-09-01T00:00:00.123Z') - n * 1000).toISOString();
    const filters = {
      provider: 'GITHUB' as const,
      recordType: 'GITHUB_PULL_REQUEST' as const,
      startDate: at(5),
      endDate: at(2),
      query: 'LABEL',
      limit: 3,
    };
    const first = await service.list('o' as never, 'p1' as never, filters);
    const second = await service.list('o' as never, 'p1' as never, {
      ...filters,
      cursor: first.nextCursor!,
    });
    process.stdout.write(
      `${zone}: ${first.records.map((r) => r.externalIdentity)} | ${second.records.map((r) => r.externalIdentity)} next=${second.nextCursor} observed=${first.records[0]!.observedAt} locator=${JSON.stringify(first.records[0]!.locator)} revision=${first.records[0]!.revision}\n`,
    );
  }

  await db.$disconnect();
  await database.close();
});
