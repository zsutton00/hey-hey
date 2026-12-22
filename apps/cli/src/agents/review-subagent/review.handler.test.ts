import { EntityContextApi, TasksApi } from '@hey-hey/contracts/api';
import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';

import { ReportAudience, ReportType } from '../../shared/api/index';
import type { AgenticSession } from '../../session/types';
import type { LocalCodeReviewPromptPayload } from '../../shared/agent-bridge-contract/index';
import type { PromptTypeHandlerContext, PromptTypeHandlerDeps } from '../prompt-type-handler';
import { REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS, reviewHandler } from './review.handler';
import { ReviewIntegrationContextResolver } from './review-integration-context';
import { resolveHintPromptAccess } from '../mcp-server-config';

const logger = () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn().mockReturnThis(),
});

const contextWithReplies = (
  recentUserReplies: PromptTypeHandlerContext['recentUserReplies'],
): PromptTypeHandlerContext => ({
  recentUserReplies,
  triggerParentMessageId: null,
});

describe('reviewHandler', () => {
  it('can read graph Hints where the legacy service-hint search was available', () => {
    expect(REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS).toContain('get_hints_for_items');
    expect(REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS).not.toContain('search_implementation_hints');
    expect(resolveHintPromptAccess(true, [...REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS])).toBe('read');
  });

  it('may correct or delete hints but create no others', () => {
    expect(REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS).toEqual(
      expect.arrayContaining(['get_hints_by_session', 'update_hint', 'delete_hint']),
    );
    expect(REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS).not.toContain('create_hint');
    expect(REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS).not.toContain('add_hint_connection');
  });

  it('can look up Diagram Elements for walkthrough parts without any editing tool', () => {
    expect(REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS).toEqual(
      expect.arrayContaining(['find_diagram_elements', 'get_diagram']),
    );
    expect(REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS).not.toContain('create_edge');
    expect(REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS).not.toContain('edit_work_item');
  });

  it('asks the reviewer to review the target session hints silently', () => {
    const prompt = reviewHandler.buildPrompt({
      _sessionId: '55555555-5555-4555-8555-555555555555',
    } as LocalCodeReviewPromptPayload);
    expect(prompt).toContain('get_hints_by_session');
    expect(prompt).toContain('55555555-5555-4555-8555-555555555555');
    expect(prompt).toContain('update_hint');
  });

  it('has no individual-file approval tool', () => {
    expect(reviewHandler.submissionTools?.map((tool) => tool.name)).toEqual([
      'read_requirement_tests',
    ]);
  });
  it('requires the change walkthrough and the REVIEW report', () => {
    expect(reviewHandler.reports).toEqual([
      {
        reportType: ReportType.ChangeWalkthrough,
        audience: ReportAudience.ProjectVisible,
        required: true,
      },
      { reportType: ReportType.Review, audience: ReportAudience.ProjectVisible, required: true },
    ]);
    expect(REVIEW_SUBAGENT_MCP_ALLOWED_TOOLS).toContain('get_report_schema');
  });

  it('accepts an empty Review payload scoped by the selected Agent Session', async () => {
    const reviewLogger = logger();
    const payload = {};

    await expect(
      reviewHandler.prepare!(
        { agentic_session_id: '55555555-5555-4555-8555-555555555555' } as AgenticSession,
        payload,
        { logger: reviewLogger } as unknown as PromptTypeHandlerDeps,
        contextWithReplies([]),
      ),
    ).resolves.toEqual({
      payload: { _recentUserReplies: [], _sessionId: '55555555-5555-4555-8555-555555555555' },
    });
    expect(reviewLogger.debug).toHaveBeenCalledWith('local.review.prepare.session_scoped', {
      runId: '55555555-5555-4555-8555-555555555555',
      hasFocusMessage: false,
      recentUserReplyCount: 0,
      serviceCount: 0,
      hasLaunchServiceId: false,
      worktreeServiceCount: 0,
      includeWalkthrough: true,
      integrationTrigger: null,
    });
  });

  it.each([{}, { includeWalkthrough: true }])(
    'asks for and requires the walkthrough for %o',
    async (payload) => {
      const prepared = await reviewHandler.prepare!(
        { agentic_session_id: '55555555-5555-4555-8555-555555555555' } as AgenticSession,
        payload,
        { logger: logger() } as unknown as PromptTypeHandlerDeps,
        contextWithReplies([]),
      );

      expect(reviewHandler.buildPrompt(prepared.payload)).toContain('## Guided change explanation');
      expect(reviewHandler.reportsForTurn!(prepared.payload)).toEqual(reviewHandler.reports);
    },
  );

  it('neither asks for nor requires the walkthrough when the Review opted out', async () => {
    const prepared = await reviewHandler.prepare!(
      { agentic_session_id: '55555555-5555-4555-8555-555555555555' } as AgenticSession,
      { includeWalkthrough: false },
      { logger: logger() } as unknown as PromptTypeHandlerDeps,
      contextWithReplies([]),
    );
    const prompt = reviewHandler.buildPrompt(prepared.payload);

    expect(prompt).not.toContain('## Guided change explanation');
    expect(prompt).not.toContain('required CHANGE_WALKTHROUGH');
    expect(prompt).toContain('No change walkthrough is requested for this run');
    expect(prompt).toContain('## Hint Review');
    expect(prompt).toContain('Do not edit code, tests, configuration or project artifacts');
    expect(reviewHandler.reportsForTurn!(prepared.payload)).toEqual([
      { reportType: ReportType.Review, audience: ReportAudience.ProjectVisible, required: true },
    ]);
  });

  it('loads designs on the item and nearest Feature while keeping other matches after a failed read', async () => {
    const run = {
      agentic_session_id: 'reviewed-run',
      entity: { entityType: 'TASK', entityId: 'focal' },
      contextMetadata: { organizationId: 'org', projectId: 'project' },
    } as AgenticSession;
    const log = logger();
    const deps = {
      logger: log,
      auth: { getAccessToken: async () => 'test-token' },
      apiBaseUrl: 'http://localhost',
    } as unknown as PromptTypeHandlerDeps;
    const requirements = vi
      .spyOn(
        TasksApi.prototype,
        'organizationsOrganizationIdProjectsProjectIdWorkItemsWorkItemIdFulfilledRequirementsGet',
      )
      .mockResolvedValue({ data: { data: { requirements: [], unreadableFeatures: [] } } } as never);
    const context = vi.spyOn(EntityContextApi.prototype, 'getEntityContext').mockResolvedValue({
      data: {
        data: {
          taskType: 'STANDARD',
          featureHierarchy: [
            { id: 'far', relationship: 'ancestor', relationshipType: 'structural', distance: 2 },
            { id: 'near', relationship: 'ancestor', relationshipType: 'structural', distance: 1 },
          ],
        },
      },
    } as never);
    const list = vi
      .spyOn(TasksApi.prototype, 'organizationsOrganizationIdProjectsProjectIdTasksGet')
      .mockImplementation(async (query) => {
        const design =
          query.type === 'DIAGRAM' && query.parentTaskId === 'focal'
            ? [{ id: 'd1', name: 'Import route', type: 'DIAGRAM' }]
            : [];
        return { data: { data: design } } as never;
      });
    const links = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
      const { variables } = body as { variables: { id: string; type: string } };
      if (variables.id === 'focal' && variables.type === 'mockup') {
        throw new Error('Graph temporarily unavailable');
      }
      const workItems =
        variables.id === 'near' && variables.type === 'mockup'
          ? [{ id: 'm2', name: 'Batch imports', type: 'mockup' }]
          : [];
      return { data: { data: { workItems } } };
    });
    try {
      const prepared = await reviewHandler.prepare!(run, {}, deps);
      const prompt = reviewHandler.buildPrompt(prepared.payload);
      expect(prompt.match(/Import route/g)).toHaveLength(1);
      expect(prompt).toContain('Batch imports');
      expect(prompt).toContain('Graph temporarily unavailable');
      expect(reviewHandler.reportsForTurn!(prepared.payload)).toEqual(reviewHandler.reports);
      expect(links).toHaveBeenCalledTimes(4);
      links.mockClear();
      list.mockClear();
      context.mockClear();
      await reviewHandler.prepare!(run, { includeWalkthrough: false }, deps);
      expect(links).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
      // Only Review's placement read remains; it runs with or without the walkthrough.
      expect(context).toHaveBeenCalledTimes(1);
      expect(context).toHaveBeenCalledWith(expect.objectContaining({ includePlan: true }));
    } finally {
      links.mockRestore();
      requirements.mockRestore();
      context.mockRestore();
      list.mockRestore();
    }
  });

  it('retains every recent user reply on the prepared payload for the subagent prompt', async () => {
    const recentUserReplies = [
      {
        messageId: 'message-later',
        text: 'Keep the renamed command.',
        createdAt: '2026-09-16T05:10:00.000Z',
      },
      {
        messageId: 'message-earlier',
        text: 'Rename the command.',
        createdAt: '2026-09-16T05:00:00.000Z',
      },
    ];
    const reviewLogger = logger();

    const prepared = await reviewHandler.prepare!(
      { agentic_session_id: '55555555-5555-4555-8555-555555555555' } as AgenticSession,
      {},
      { logger: reviewLogger } as unknown as PromptTypeHandlerDeps,
      contextWithReplies(recentUserReplies),
    );

    expect(prepared.payload).toMatchObject({ _recentUserReplies: recentUserReplies });
    const prompt = reviewHandler.buildPrompt(prepared.payload);
    expect(prompt.indexOf('Rename the command.')).toBeLessThan(
      prompt.indexOf('Keep the renamed command.'),
    );
    expect(reviewLogger.debug).toHaveBeenCalledWith(
      'local.review.prepare.session_scoped',
      expect.objectContaining({ recentUserReplyCount: 2 }),
    );
  });

  it('projects every selected Service onto its resolved worktree for Review', async () => {
    const payload = {};
    const prepared = await reviewHandler.prepare!(
      {
        agentic_session_id: '55555555-5555-4555-8555-555555555555',
        services: [
          { id: 'service-a', path: '/repos/service-a' },
          { id: 'service-b', path: '/repos/service-b' },
        ],
        launchServiceId: 'service-a',
        worktreeState: {
          'service-a': {
            repoPath: '/repos/service-a',
            worktreePath: '/worktrees/service-a',
            branch: 'review-branch',
          },
          'service-b': {
            repoPath: '/repos/service-b',
            worktreePath: '/worktrees/service-b',
            branch: 'review-branch',
          },
        },
      } as unknown as AgenticSession,
      payload,
      { logger: logger() } as unknown as PromptTypeHandlerDeps,
    );

    const prompt = reviewHandler.buildPrompt(prepared.payload);

    expect(prompt).toContain(
      '- Launch service `service-a`: worktree `/worktrees/service-a` on branch',
    );
    expect(prompt).toContain('- `service-b`: worktree `/worktrees/service-b`');
    expect(prompt).toContain(
      'Do not use a host checkout as a fallback location for edits or other mutations',
    );
    expect(prompt).not.toContain('/repos/service-a');
    expect(prompt).not.toContain('/repos/service-b');
    expect(prompt).toContain('## Cross-Service Integration Verification');
  });

  it('retains dependency-derived integration context on the prepared payload', async () => {
    const resolve = vi
      .spyOn(ReviewIntegrationContextResolver.prototype, 'resolve')
      .mockResolvedValueOnce({
        trigger: 'cross_service_dependency',
        selectedServiceIds: ['service-a'],
        originatingTaskId: 'task-a',
        originatingTaskServiceIds: ['service-a'],
        dependencyTaskIds: ['task-b'],
        dependencyServiceIds: ['service-b'],
      });

    const prepared = await reviewHandler.prepare!(
      {
        agentic_session_id: '55555555-5555-4555-8555-555555555555',
        services: [{ id: 'service-a', path: '/repos/service-a' }],
      } as unknown as AgenticSession,
      {},
      { logger: logger() } as unknown as PromptTypeHandlerDeps,
    );

    expect(prepared.payload).toMatchObject({
      _integrationContext: { trigger: 'cross_service_dependency' },
    });
    expect(reviewHandler.buildPrompt(prepared.payload)).toContain(
      '## Cross-Service Integration Verification',
    );
    resolve.mockRestore();
  });

  it('uses the same prompt path for an optional empty focus message', () => {
    const prompt = reviewHandler.buildPrompt({ userMessage: '' });
    expect(prompt).toContain('# Review');
    expect(prompt).not.toContain('Terminal Policy Context');
    expect(prompt).not.toContain('## User Focus');
  });

  it('ignores legacy file decisions when rendering current Service authority', () => {
    const prompt = reviewHandler.buildPrompt({
      _reviewFileScopeDecision: {
        requestId: 'request-1',
        decision: 'approve',
        files: [
          {
            serviceId: 'service-cli',
            filePath: 'src/run/run.ts',
            reason: 'Required repair.',
          },
        ],
      },
    } as LocalCodeReviewPromptPayload & {
      _reviewFileScopeDecision: {
        requestId: string;
        decision: 'approve';
        files: Array<{ serviceId: string; filePath: string; reason: string }>;
      };
    });

    expect(prompt).not.toContain('The user approved this one request');
    expect(prompt).toContain(
      'neither this list nor approved Service workspace roots authorize edits',
    );
  });
});
