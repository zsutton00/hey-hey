import { describe, expect, it, vi } from 'vitest';

import { fetchTaskReportChain } from './fetch-task-report-chain';

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn().mockReturnThis(),
};

const deps = (data: unknown) => ({
  organizationId: 'org-1',
  projectId: 'project-1',
  accessToken: 'token',
  apiBaseUrl: 'https://api.example.test',
  fetchImpl: vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  ) as typeof fetch,
  logger: logger as never,
});

describe('fetchTaskReportChain', () => {
  it('drops malformed report records at the REST boundary', async () => {
    const reports = await fetchTaskReportChain(
      deps([
        { id: 'missing-required-fields' },
        {
          id: 'bad-summary',
          reportType: 'IMPLEMENT',
          audience: 'PROJECT_VISIBLE',
          createdAt: '2026-07-17T00:00:00.000Z',
          summary: 42,
        },
      ]),
      'task-1',
    );

    expect(reports).toEqual([]);
  });

  it('seeds workflow-only reports as internal with their summaries', async () => {
    const reports = await fetchTaskReportChain(
      deps([
        {
          id: 'visible',
          reportType: 'CODING_RESEARCH',
          audience: 'PROJECT_VISIBLE',
          createdAt: '2026-07-17T00:00:00.000Z',
          summary: 'research',
        },
        {
          id: 'hidden',
          reportType: 'FEATURE_SYNC',
          audience: 'WORKFLOW_ONLY',
          createdAt: '2026-07-18T00:00:00.000Z',
          summary: 'final sync',
        },
      ]),
      'task-1',
    );

    expect(reports.map((r) => [r.reportId, r.audience, r.summary])).toEqual([
      ['visible', 'EXTERNAL', 'research'],
      ['hidden', 'INTERNAL', 'final sync'],
    ]);
  });

  it('logs the cause and seeds an empty chain when the read fails', async () => {
    const failing = {
      ...deps([]),
      fetchImpl: vi.fn().mockResolvedValue(new Response('boom', { status: 500 })) as typeof fetch,
    };

    expect(await fetchTaskReportChain(failing, 'task-1')).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      'report-chain.seed.list-failed',
      expect.objectContaining({ status: 500 }),
    );
  });
});
