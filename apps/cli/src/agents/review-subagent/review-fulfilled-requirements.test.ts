import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FulfilledRequirementsResponseDto } from '@hey-hey/contracts/api/models';
import type { ServerLogger } from '../../server/logger';
import type { AgenticSession } from '../../session/types';
import {
  createPromptTypeHandlerTestAuth,
  createPromptTypeHandlerTestDeps,
} from '../prompt-type-handler.test-support';
import { reviewHandler } from './review.handler';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TASK_ID = '22222222-2222-4222-8222-222222222222';
const FULFILLED_PATH = `/organizations/org-1/projects/project-1/work-items/${TASK_ID}/fulfilled-requirements`;

const citation = (entityId: string, entityTitle: string) => ({
  entityType: 'TASK' as const,
  entityId,
  entityTitle,
});

const requirement = (featureName: string, suffix: string, statement: string) => ({
  featureId: `33333333-3333-4333-8333-33333333333${suffix}`,
  featureName,
  requirement: {
    id: `44444444-4444-4444-8444-44444444444${suffix}`,
    statement,
    designedBy: [],
    fulfilledBy: [citation(TASK_ID, 'Page records'), citation(OTHER_TASK_ID, 'Filter controls')],
    contracts: [],
  },
});

let server: Server | undefined;

afterEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

/** The prompt Review gets when the platform answers the lookup as given. */
const reviewPrompt = async (
  answer: { status: number; data?: FulfilledRequirementsResponseDto },
  entity: AgenticSession['entity'] = { entityType: 'TASK', entityId: TASK_ID },
) => {
  const requested: string[] = [];
  server = createServer((request, response) => {
    requested.push(request.url ?? '');
    const found = request.url === FULFILLED_PATH;
    response.writeHead(found ? answer.status : 404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(found ? { success: true, data: answer.data } : {}));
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

  const prepared = await reviewHandler.prepare!(
    {
      agentic_session_id: '55555555-5555-4555-8555-555555555555',
      entity,
      contextMetadata: { organizationId: 'org-1', projectId: 'project-1' },
    } as AgenticSession,
    {},
    deps,
  );

  return { prompt: reviewHandler.buildPrompt(prepared.payload), requested, warn };
};

describe('Review requirements the originating task fulfills', () => {
  it('lists each cited requirement across Features with its other fulfillers', async () => {
    const data = {
      requirements: [
        requirement('Exports', '1', 'Exports keep the paging order'),
        requirement('Records', '2', 'Loaded records stay visible'),
      ],
      unreadableFeatures: [],
    };

    const { prompt } = await reviewPrompt({ status: 200, data });

    const listed = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(prompt)?.[1] ?? 'null') as unknown;
    expect(listed).toEqual(
      data.requirements.map(({ featureId, featureName, requirement: record }) => ({
        featureId,
        featureName,
        requirementId: record.id,
        requirement: record.statement,
        otherFulfillers: [citation(OTHER_TASK_ID, 'Filter controls')],
        designedBy: [],
        contracts: [],
      })),
    );
    expect(prompt).toContain("Judge this task's contribution");
    expect(prompt).toContain('whether or not it cites the task');
  });

  it('asks for no rows when nothing names the task, still checking other requirements', async () => {
    const { prompt } = await reviewPrompt({
      status: 200,
      data: { requirements: [], unreadableFeatures: [] },
    });

    expect(prompt).toContain('No current Feature requirement names the originating task');
    expect(prompt).toContain('as an empty array');
    expect(prompt).toContain('whether or not it cites the task');
  });

  it('names an unreadable Feature instead of reporting that nothing cites the task', async () => {
    const { prompt } = await reviewPrompt({
      status: 200,
      data: {
        requirements: [],
        unreadableFeatures: [
          { featureId: OTHER_TASK_ID, featureName: 'Imported', reason: 'invalid_content: bad' },
        ],
      },
    });

    expect(prompt).toContain(`"Imported" (\`${OTHER_TASK_ID}\`): invalid_content: bad`);
    expect(prompt).not.toContain('No current Feature requirement names');
  });

  it('continues when the list cannot be loaded and says the cause', async () => {
    const { prompt, warn } = await reviewPrompt({ status: 500 });

    expect(prompt).toContain('could not list the requirements');
    expect(prompt).toContain('HTTP 500');
    expect(prompt).not.toContain('No current Feature requirement names');
    expect(warn).toHaveBeenCalledWith(
      'local.review.fulfilled_requirements.unavailable',
      expect.objectContaining({ originatingTaskId: TASK_ID, cause: 'HTTP 500' }),
    );
  });

  it('reads nothing for a session with no originating task', async () => {
    const { prompt, requested } = await reviewPrompt({ status: 200 }, null);

    expect(prompt).toContain('This session has no originating task');
    expect(requested).toEqual([]);
  });
});
