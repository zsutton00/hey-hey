/**
 * Task-scoped report reader. Fetches every report attached to a task
 * (workflow-only included, via the agent-only report-chain read) and
 * maps each entry into a `ReportChainEntry` so the active Run can seed
 * its in-memory chain at construction. Mirrors the fetch + auth pattern used
 * by `rehydrate-index.ts`; see `Run`'s seed path for how the entries are
 * threaded onto the chain.
 *
 * `WORKFLOW_ONLY` collapses to `INTERNAL`, everything else to `EXTERNAL`.
 *
 * Seeded entries do not belong to any in-Run handler span, so their `phase`
 * is the sentinel `seeded` (display-only in the renderer).
 */

import type { ReportChainEntry } from '../../run/types';
import type { ReportType } from '../../shared/api/index';
import type { LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import type { ServerLogger } from '../logger';

/** Sentinel phase value for entries seeded from a prior task scope. */
const SEEDED_PHASE = 'seeded' as LocalPromptType;

export interface FetchTaskReportChainDeps {
  organizationId: string;
  projectId: string;
  accessToken: string;
  apiBaseUrl: string;
  fetchImpl: typeof fetch;
  logger: ServerLogger;
}

interface ApiChainEntry {
  id: string;
  reportType: string;
  audience: string;
  createdAt: string;
  summary: string;
}

const collapseAudience = (raw: string): 'EXTERNAL' | 'INTERNAL' =>
  raw === 'WORKFLOW_ONLY' ? 'INTERNAL' : 'EXTERNAL';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isApiChainEntry = (value: unknown): value is ApiChainEntry =>
  isRecord(value) &&
  typeof value['id'] === 'string' &&
  typeof value['reportType'] === 'string' &&
  typeof value['audience'] === 'string' &&
  typeof value['createdAt'] === 'string' &&
  typeof value['summary'] === 'string';

export const fetchTaskReportChain = async (
  deps: FetchTaskReportChainDeps,
  taskId: string,
): Promise<ReportChainEntry[]> => {
  const url = `${deps.apiBaseUrl}/organizations/${encodeURIComponent(deps.organizationId)}/projects/${encodeURIComponent(deps.projectId)}/reports/task-chain/${encodeURIComponent(taskId)}`;

  const response = await deps.fetchImpl(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${deps.accessToken}` },
  });

  if (!response.ok) {
    const body = await response.text();
    deps.logger.warn('report-chain.seed.list-failed', {
      taskId,
      status: response.status,
      body: body.slice(0, 500),
    });
    return [];
  }

  const json: unknown = await response.json();
  const data = isRecord(json) ? json['data'] : undefined;
  if (!Array.isArray(data)) return [];

  return data.filter(isApiChainEntry).map(
    (entry): ReportChainEntry => ({
      createdAt: entry.createdAt,
      phase: SEEDED_PHASE,
      reportId: entry.id,
      reportType: entry.reportType as ReportType,
      summary: entry.summary,
      audience: collapseAudience(entry.audience),
    }),
  );
};
