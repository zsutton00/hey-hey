import { ReportType } from '@hey-hey/contracts/api/models';
import { SCHEMAS, attemptFix } from '../event-replay-repair.registry';

function reportCreatedPayload(reportType: string) {
  return {
    payloadType: 'report.created',
    shouldProcess: true,
    organizationId: 'org-1',
    report: {
      id: 'report-1',
      organizationId: 'org-1',
      projectId: 'project-1',
      reportType,
      audience: 'PROJECT_VISIBLE',
      title: 'Replayed report',
      payload: {},
      version: 1,
      schemaVersion: 1,
      createdAt: '2026-10-15T00:00:00.000Z',
      expiresAt: '2026-11-15T00:00:00.000Z',
      entities: [],
    },
  };
}

describe('report.created replay schema', () => {
  it('restores persisted exclusion when an older report event lacks its flags', async () => {
    const raw = reportCreatedPayload('SNAPSHOT');
    const validation = SCHEMAS['report.created']!.safeParse({
      ...raw,
      shouldProcess: undefined,
    });
    if (validation.success) throw new Error('Fixture must need replay repair.');
    const repaired = await attemptFix(
      {
        report: {
          findUnique: jest.fn().mockResolvedValue({ ragEnabled: false }),
        },
      },
      { eventType: 'report.created', aggregateId: raw.report.id },
      { ...raw, shouldProcess: undefined },
      validation.error,
    );
    expect(repaired).toMatchObject({
      shouldProcess: false,
      report: { ragEnabled: false },
    });
    expect(SCHEMAS['report.created']!.safeParse(repaired).success).toBe(true);
  });

  it('accepts retained excluded reports without expiration', () => {
    const raw = reportCreatedPayload('SNAPSHOT');
    expect(
      SCHEMAS['report.created']!.safeParse({
        ...raw,
        shouldProcess: false,
        report: { ...raw.report, ragEnabled: false, expiresAt: null },
      }).success,
    ).toBe(true);
  });

  it.each(Object.values(ReportType))('accepts report type %s', (reportType) => {
    expect(
      SCHEMAS['report.created']!.safeParse(reportCreatedPayload(reportType))
        .success,
    ).toBe(true);
  });

  it('rejects a report type outside the generated contract', () => {
    expect(
      SCHEMAS['report.created']!.safeParse(
        reportCreatedPayload('NOT_A_REPORT_TYPE'),
      ).success,
    ).toBe(false);
  });
});

describe('task event status names', () => {
  const statusChanged = (previousStatus: string, newStatus: string) => ({
    payloadType: 'task.status_changed',
    organizationId: '0b9f6c1e-3a52-4d17-9c88-5f2e7a1d4b60',
    projectId: '7e4d2a90-61bc-4f35-8a0d-c93b5e6f1827',
    previousStatus,
    newStatus,
  });

  it('accepts the status names a work-item type defines', () => {
    const schema = SCHEMAS['task.status_changed']!;

    expect(schema.safeParse(statusChanged('BACKLOG', 'Draft')).success).toBe(
      true,
    );
    expect(schema.safeParse(statusChanged('Draft', 'Ready')).success).toBe(
      true,
    );
    expect(schema.safeParse(statusChanged('Ready', '')).success).toBe(false);
    expect(
      SCHEMAS['task.updated']!.safeParse({
        payloadType: 'task.updated',
        organizationId: '0b9f6c1e-3a52-4d17-9c88-5f2e7a1d4b60',
        projectId: '7e4d2a90-61bc-4f35-8a0d-c93b5e6f1827',
        update: { description: 'Pay for a basket.', status: 'Paused' },
      }).success,
    ).toBe(true);
  });
});
