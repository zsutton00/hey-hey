import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FullEntityContextDto } from '@hey-hey/contracts/api/models';
import type { ServerLogger } from '../../server/logger';
import type { AgenticSession } from '../../session/types';
import {
  createPromptTypeHandlerTestAuth,
  createPromptTypeHandlerTestDeps,
} from '../prompt-type-handler.test-support';
import { reviewHandler } from './review.handler';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const PLAN_ID = '22222222-2222-4222-8222-222222222222';
const FIRST_STAGE_ID = '33333333-3333-4333-8333-333333333331';
const STAGE_ID = '33333333-3333-4333-8333-333333333332';
const LAST_STAGE_ID = '33333333-3333-4333-8333-333333333333';
const FEATURE_ID = '44444444-4444-4444-8444-444444444441';
const PARENT_FEATURE_ID = '44444444-4444-4444-8444-444444444442';
const SIBLING_FEATURE_ID = '44444444-4444-4444-8444-444444444443';
const contextPath = (id: string) =>
  `/organizations/org-1/projects/project-1/entities/TASK/${id}/context`;

const stageEntry = (id: string, displayName: string) => ({
  id,
  entityType: 'TASK' as const,
  taskType: 'PLAN_STAGE' as const,
  displayName,
  status: 'ACTIVE',
});

/** A Standard Task two Features deep, in the second of three Plan stages. */
const taskInStage: FullEntityContextDto = {
  entityId: TASK_ID,
  entityType: 'TASK',
  taskType: 'STANDARD',
  displayName: 'Reuse page cursors',
  createdAt: '2026-12-01T00:00:00.000Z',
  featureHierarchy: [
    {
      id: PARENT_FEATURE_ID,
      name: 'Records',
      relationshipType: 'structural',
      relationship: 'ancestor',
      distance: 2,
    },
    {
      id: SIBLING_FEATURE_ID,
      name: 'Record Filters',
      relationshipType: 'structural',
      relationship: 'sibling',
      distance: 1,
    },
    {
      id: FEATURE_ID,
      name: 'Record Paging',
      description: 'People page through long record lists without losing their place.',
      descriptionFullLength: 66,
      relationshipType: 'structural',
      relationship: 'ancestor',
      distance: 1,
    },
  ],
  planContext: {
    parentPlan: {
      id: PLAN_ID,
      entityType: 'TASK',
      taskType: 'PLAN',
      displayName: 'Faster paging',
    },
    parentStage: stageEntry(STAGE_ID, 'Cheaper pages'),
    siblingStages: [
      stageEntry(FIRST_STAGE_ID, 'Measure page cost'),
      stageEntry(STAGE_ID, 'Cheaper pages'),
      stageEntry(LAST_STAGE_ID, 'Larger pages'),
    ],
  },
};

const stage: FullEntityContextDto = {
  entityId: STAGE_ID,
  entityType: 'TASK',
  taskType: 'PLAN_STAGE',
  displayName: 'Cheaper pages',
  createdAt: '2026-12-01T00:00:00.000Z',
  content: { sections: { description: 'Cut the reads each page costs.' } },
};

let server: Server | undefined;

afterEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

/** The prompt Review gets when the platform answers each context read as given; others are 404. */
const reviewPrompt = async (
  answers: Record<string, { status: number; data?: FullEntityContextDto }>,
  entity: AgenticSession['entity'] = { entityType: 'TASK', entityId: TASK_ID },
) => {
  const requested: string[] = [];
  server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    requested.push(path);
    const answer = answers[path] ?? { status: 404 };
    response.writeHead(answer.status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ success: answer.status === 200, data: answer.data }));
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const warn = vi.fn();
  const logger: ServerLogger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn,
    error: vi.fn(),
    child: () => logger,
  };
  const deps = createPromptTypeHandlerTestDeps({
    auth: createPromptTypeHandlerTestAuth('token'),
    apiBaseUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    logger,
  });

  if (!reviewHandler.prepare) {
    throw new Error('Review prepares its payload');
  }

  const prepared = await reviewHandler.prepare(
    {
      agentic_session_id: '55555555-5555-4555-8555-555555555555',
      entity,
      contextMetadata: { organizationId: 'org-1', projectId: 'project-1' },
    } as AgenticSession,
    { includeWalkthrough: false },
    deps,
  );

  const prompt = reviewHandler.buildPrompt(prepared.payload);
  const placement = /## Where This Fits\n([\s\S]*?)\n## /.exec(prompt)?.[1] ?? '';
  return { prompt, placement, requested, warn };
};

describe('Review receives where the originating task fits', () => {
  it('gives the Plan, the stage position and goal, every stage in order and the owning Feature', async () => {
    const { placement } = await reviewPrompt({
      [contextPath(TASK_ID)]: { status: 200, data: taskInStage },
      [contextPath(STAGE_ID)]: { status: 200, data: stage },
    });

    expect(placement).toContain(
      `Plan: "Faster paging" (\`${PLAN_ID}\`). Stage: "Cheaper pages" (\`${STAGE_ID}\`), stage 2 of 3.`,
    );
    expect(placement).toContain('Stage goal: "Cut the reads each page costs."');
    expect(placement).toContain(
      [
        `1. "Measure page cost" (\`${FIRST_STAGE_ID}\`)`,
        `2. "Cheaper pages" (\`${STAGE_ID}\`) (this stage)`,
        `3. "Larger pages" (\`${LAST_STAGE_ID}\`)`,
      ].join('\n'),
    );
    expect(placement).toContain(`Feature: "Record Paging" (\`${FEATURE_ID}\`)`);
    expect(placement).not.toContain('Records"');
    expect(placement).not.toContain('could not be loaded');
  });

  it('gives a task outside any Plan its Feature and no Plan line', async () => {
    const { placement } = await reviewPrompt({
      [contextPath(TASK_ID)]: { status: 200, data: { ...taskInStage, planContext: {} } },
    });

    expect(placement).toContain(`Feature: "Record Paging" (\`${FEATURE_ID}\`)`);
    expect(placement).toContain('in no Plan stage: leave `plan` out');
    expect(placement).not.toContain('Plan: "');
  });

  it('keeps the Plan when only the stage goal cannot be read, and logs why', async () => {
    const { placement, warn } = await reviewPrompt({
      [contextPath(TASK_ID)]: { status: 200, data: taskInStage },
      [contextPath(STAGE_ID)]: { status: 500 },
    });

    expect(placement).toContain('stage 2 of 3');
    expect(placement).not.toContain('Stage goal:');
    expect(placement).toContain('Plan stage goal could not be loaded (HTTP 500)');
    expect(warn).toHaveBeenCalledWith(
      'local.review.placement.unavailable',
      expect.objectContaining({
        originatingTaskId: TASK_ID,
        part: 'Plan stage goal',
        cause: 'HTTP 500',
      }),
    );
  });

  it('still asks for the REVIEW report when the placement read fails', async () => {
    const { prompt, placement, warn } = await reviewPrompt({
      [contextPath(TASK_ID)]: { status: 503 },
    });

    expect(placement).toContain('Plan and Feature could not be loaded (HTTP 503)');
    expect(placement).not.toContain('leave `plan` out');
    expect(prompt).toContain('as a REVIEW report');
    expect(warn).toHaveBeenCalledWith(
      'local.review.placement.unavailable',
      expect.objectContaining({ part: 'Plan and Feature', cause: 'HTTP 503' }),
    );
  });

  it('asks a session with no originating task for its goal and reads no placement', async () => {
    const { placement, requested } = await reviewPrompt({}, null);

    expect(placement).toContain('no originating task');
    expect(placement).toContain('Save `goal`');
    expect(requested.filter((path) => path.endsWith('/context'))).toEqual([]);
  });
});
