import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalPromptType, SessionRole } from '@hey-hey/contracts/agent-bridge';
import type { Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assign } from 'xstate';

import type { PromptTypeHandler } from '../agents/prompt-type-handler';
import { submitVisualPreviewReadyTool } from '../agents/plan-shaping/visual-preview.submission-tools';
import { SubmissionToolsHttpController } from '../agents/submission-tools/http-mcp';
import {
  createTestMessagePoster,
  createTestMonitorProjectContext,
  createTestRepoMappingStore,
  createTestRunEventPublisher,
  createTestRunnerPicker,
  createTestRunOwnership,
  createTestRunStore,
  createTestSessionRunnerFacade,
} from '../run/run.test-support';
import { RunRegistry } from '../run/run-registry';
import type { RunnerContext } from '../run/runners/types';
import type { RunStore } from '../run-store/run-store';
import { NOOP_LOGGER, StructuredServerLogger, type ServerLogger } from '../server/logger';
import { RunLifecycleEvents } from '../server/run-lifecycle-events';
import { RunService } from '../server/services/run.service';
import { conversationWorkflowSetup, type ConversationWorkflowDefinition } from './definition';
import { ConversationWorkflowRuntime } from './runtime';
import { CONVERSATION_WORKFLOW_DATABASE_FILE, ConversationWorkflowStore } from './store';

const RUN_ID = 'run-workflow';
const CONVERSATION_ID = 'conversation-workflow';
const PROPOSAL_ID = '60000000-0000-4000-8000-000000000006';
const WORKFLOW_TYPE = 'test_review';

const reviewWorkflow: ConversationWorkflowDefinition = {
  workflowType: WORKFLOW_TYPE,
  decisionAnswers: {},
  machine: conversationWorkflowSetup.createMachine({
    context: {},
    initial: 'starting',
    states: {
      starting: {
        on: {
          launch: {
            target: 'drafting',
            actions: {
              type: 'requestTurn',
              params: ({ event }) => ({
                promptType: LocalPromptType.CodingFreeform,
                payload: {
                  promptType: LocalPromptType.CodingFreeform,
                  userMessage: event.type === 'launch' ? (event.kickoffText ?? '') : '',
                },
              }),
            },
          },
        },
      },
      drafting: {
        on: {
          turn_outcome: [
            {
              guard: ({ event }) => event.result?.action === 'READY',
              target: 'review',
              actions: assign(({ event }) => {
                const entries = event.result?.payload?.['entries'] as Array<{ proposalId: string }>;

                return { reviewRef: entries[0]!.proposalId };
              }),
            },
            // Asks for the draft again when it is cut short; a stop must overrule this.
            {
              guard: ({ event }) => event.terminalOutcome === 'ABORTED',
              target: 'drafting',
              reenter: true,
              actions: {
                type: 'requestTurn',
                params: {
                  promptType: LocalPromptType.Quick,
                  payload: { promptType: 'quick', userMessage: 'Draft again' },
                },
              },
            },
          ],
        },
      },
      review: {
        on: {
          review_answer: [
            {
              guard: ({ event }) => event.action === 'APPROVED',
              target: 'implementing',
              actions: {
                type: 'requestTurn',
                params: {
                  promptType: LocalPromptType.Quick,
                  payload: { promptType: 'quick', userMessage: 'Implement it' },
                },
              },
            },
            { guard: ({ event }) => event.action === 'DISMISSED', target: 'finished' },
          ],
        },
      },
      implementing: { on: { turn_outcome: { target: 'finished' } } },
      finished: { type: 'final' },
    },
  }),
};

const handler = (promptType: LocalPromptType): PromptTypeHandler<unknown> => ({
  id: promptType,
  promptType,
  service: 'required',
  launchEntity: 'none',
  implementationReadiness: 'none',
  sessionRole: SessionRole.Implementation,
  runnerKind: 'provider_session',
  providerSessionCountsForContext: true,
  reports: [],
  buildPrompt: () => 'test system prompt',
  ...(promptType === LocalPromptType.CodingFreeform
    ? { submissionTools: [submitVisualPreviewReadyTool] }
    : {}),
});

interface SavedRow {
  step: string;
  awaitedTurnRequestId: string | null;
  unstartedTurnRequest: object | null;
  routing: string;
}

let dataDirectory: string;
let runStore: RunStore;
const openRuntimes: ConversationWorkflowRuntime[] = [];

const databasePath = (): string => path.join(dataDirectory, CONVERSATION_WORKFLOW_DATABASE_FILE);

const queryDatabase = <T>(sql: string, ...values: string[]): T[] => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const database = new DatabaseSync(databasePath());
  try {
    return database.prepare(sql).all(...values) as T[];
  } finally {
    database.close();
  }
};

async function reopenAtLayoutTwo(): Promise<void> {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const legacyPath = path.join(dataDirectory, 'version-two.sqlite');
  const legacy = new DatabaseSync(legacyPath);
  try {
    const schema = queryDatabase<{ sql: string }>(
      `SELECT sql FROM sqlite_schema
       WHERE name IN ('workflows', 'consumed_inputs', 'workflows_active_conversation')
       ORDER BY type DESC`,
    );
    legacy.exec(schema.map(({ sql }) => sql).join(';\n'));
    legacy.prepare('ATTACH DATABASE ? AS current_store').run(databasePath());
    legacy.exec(`
      INSERT INTO workflows SELECT * FROM current_store.workflows;
      ALTER TABLE consumed_inputs DROP COLUMN refusal_reason;
      INSERT INTO consumed_inputs
      SELECT workflow_id, input_id, input_kind, applied_at, operation_id, operation_fingerprint
      FROM current_store.consumed_inputs;
      PRAGMA user_version = 2;
    `);
  } finally {
    legacy.close();
  }
  await rename(legacyPath, databasePath());
}

const savedRow = (conversationId = CONVERSATION_ID): SavedRow | undefined => {
  const [row] = queryDatabase<{ routing: string }>(
    'SELECT routing FROM workflows WHERE conversation_id = ?',
    conversationId,
  );
  if (!row) {
    return undefined;
  }

  const saved = JSON.parse(row.routing) as { routing: Omit<SavedRow, 'routing'> };

  return { ...saved.routing, routing: row.routing };
};

/**
 * One CLI process: a Run registry and workflow runtime over the same saved data.
 * Each provider Turn is held open until the test ends it, and calls the shipped
 * Visual Preview READY tool through the real submission-tool endpoint.
 */
const startCli = (logger: ServerLogger = NOOP_LOGGER) => {
  const unregistered = new Set<LocalPromptType>();
  const ownership = createTestRunOwnership((promptType) => {
    const requested = promptType as LocalPromptType | undefined;

    return requested && !unregistered.has(requested) ? handler(requested) : undefined;
  });
  const poster = createTestMessagePoster();
  const turns: Array<{ context: RunnerContext; savedAtStart: SavedRow | undefined }> = [];
  const finishers: Array<() => void> = [];
  const runnerPicker = createTestRunnerPicker((context) => {
    turns.push({ context, savedAtStart: savedRow() });

    return {
      run: () =>
        new Promise<void>((resolve) => {
          finishers.push(resolve);
        }),
    };
  });
  const runRegistry = new RunRegistry({
    runCollaborators: {
      runStore,
      repoStore: createTestRepoMappingStore(),
      poster,
      broadcaster: createTestRunEventPublisher(),
      handlerDeps: {} as never,
      promptTypeRegistry: ownership.promptTypeRegistry,
      submissionToolRegistry: ownership.submissionToolRegistry,
      runFollowUpAdmission: ownership.runFollowUpAdmission,
      runnerPicker,
      logger: NOOP_LOGGER,
    },
    submissionToolRegistry: ownership.submissionToolRegistry,
    sessionRunnerFacade: createTestSessionRunnerFacade(),
    monitorProjectContext: createTestMonitorProjectContext(),
    runLifecycleEvents: new RunLifecycleEvents(),
  });
  const workflows = new ConversationWorkflowRuntime({
    dataDirectory,
    definitions: [reviewWorkflow],
    runRegistry,
    runStore,
    logger,
  });
  openRuntimes.push(workflows);
  const tools = new SubmissionToolsHttpController(
    ownership.submissionToolRegistry,
    runRegistry,
    poster,
    NOOP_LOGGER,
  );

  const submitReady = async (): Promise<void> => {
    const registration = ownership.submissionToolRegistry.getByRunId(RUN_ID)!;
    const response = { status: () => response, json: vi.fn() };
    await tools.handle(
      {
        params: { token: registration.token },
        body: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: submitVisualPreviewReadyTool.name,
            arguments: {
              refinementRound: 0,
              setComplete: true,
              entries: [
                { proposalId: PROPOSAL_ID, artifactFamily: 'mockup', presentationOrder: 0 },
              ],
            },
          },
        },
      } as unknown as Request,
      response as unknown as Response,
    );
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ result: expect.not.objectContaining({ isError: true }) }),
    );
  };

  const finishTurn = async (): Promise<void> => {
    const run = runRegistry.get(RUN_ID)!;
    finishers.shift()!();
    await run.awaitIdle();
  };

  const create = () =>
    workflows.create({
      workflowType: WORKFLOW_TYPE,
      conversationId: CONVERSATION_ID,
      agentSessionId: RUN_ID,
      runId: RUN_ID,
      kickoffText: 'Plan the settings page',
    });

  const find = async () => {
    const lookup = await workflows.findByConversation(CONVERSATION_ID, RUN_ID);
    if (lookup.status !== 'found') {
      throw new Error(`Expected an active workflow, got ${lookup.status}.`);
    }

    return lookup.workflow;
  };

  const runService = new RunService({
    runStore,
    repoStore: createTestRepoMappingStore(),
    logger: NOOP_LOGGER,
    runRegistry,
    promptTypeRegistry: ownership.promptTypeRegistry,
  });
  runService.bindConversationWorkflows(workflows);
  /** The stop a person sends, through the same service the signed envelope reaches. */
  const stop = () => runService.stopRun(RUN_ID);

  return {
    workflows,
    stop,
    runRegistry,
    unregistered,
    poster,
    turns,
    submitReady,
    finishTurn,
    create,
    find,
  };
};

const approve = (messageId: string) =>
  ({ type: 'review_answer', messageId, step: 'review', action: 'APPROVED' }) as const;

beforeEach(async () => {
  dataDirectory = await mkdtemp(path.join(tmpdir(), 'heyhey-conversation-workflow-'));
  runStore = createTestRunStore();
  await runStore.initialize();
  await runStore.createRun({
    entity: null,
    agentic_session_id: RUN_ID,
    provider: 'claude',
    provider_session_id: 'provider-session',
    conversationId: CONVERSATION_ID,
    services: [{ id: 'service-1', path: '/tmp/repo' }],
    launchServiceId: 'service-1',
    contextMetadata: {
      capturedAt: new Date().toISOString(),
      organizationId: 'org-1',
      projectId: 'project-1',
      agentSessionId: RUN_ID,
      userComments: [],
      fileReferences: { resolved: [], unresolved: [] },
    },
  });
});

afterEach(async () => {
  openRuntimes.splice(0).forEach((runtime) => runtime.close());
  await rm(dataDirectory, { recursive: true, force: true });
});

describe('CLI conversation workflows', () => {
  it('saves the binding before the first Turn, then advances on that Turn’s own typed result', async () => {
    const cli = startCli();

    const created = await cli.create();

    expect(cli.turns).toHaveLength(1);
    const [first] = cli.turns;
    expect(first!.context.handler.promptType).toBe(LocalPromptType.CodingFreeform);
    expect(first!.context.input.payload).toMatchObject({ userMessage: 'Plan the settings page' });
    expect(first!.savedAtStart).toMatchObject({ step: 'drafting' });
    expect(first!.savedAtStart?.awaitedTurnRequestId).toEqual(expect.any(String));

    await expect(
      cli.workflows.deliver(created.workflowId, {
        type: 'turn_outcome',
        turnRequestId: randomUUID(),
        turnId: randomUUID(),
        terminalOutcome: 'COMPLETED',
        result: { action: 'READY', payload: { entries: [{ proposalId: PROPOSAL_ID }] } },
      }),
    ).resolves.toBe('ignored_foreign_turn');
    expect((await cli.find()).routing.step).toBe('drafting');

    await cli.submitReady();
    await cli.finishTurn();

    expect((await cli.find()).routing).toEqual({
      step: 'review',
      awaitedTurnRequestId: null,
      unstartedTurnRequest: null,
      references: { reviewRef: PROPOSAL_ID },
    });
    // The result stayed on this machine: nothing was posted to the API's workflow endpoint.
    expect(cli.poster.submitExternalAgentCompletion).not.toHaveBeenCalled();
  });

  it('reopens at the same review, ignores repeats, and takes the accepted answer onward', async () => {
    const before = startCli();
    const { workflowId } = await before.create();
    await before.submitReady();
    await before.finishTurn();
    const [consumed] = queryDatabase<{ input_id: string }>(
      'SELECT input_id FROM consumed_inputs WHERE workflow_id = ?',
      workflowId,
    );
    const turnOutcome = {
      type: 'turn_outcome',
      turnRequestId: before.turns[0]!.savedAtStart!.awaitedTurnRequestId!,
      turnId: consumed!.input_id,
      terminalOutcome: 'COMPLETED',
      result: { action: 'READY', payload: { entries: [{ proposalId: PROPOSAL_ID }] } },
    } as const;
    await expect(before.workflows.deliver(workflowId, turnOutcome)).resolves.toBe(
      'ignored_duplicate',
    );
    before.workflows.close();

    const after = startCli();
    expect((await after.find()).routing.step).toBe('review');
    expect(after.turns).toHaveLength(0);
    await expect(after.create()).resolves.toEqual({ status: 'already_created', workflowId });
    await expect(after.workflows.deliver(workflowId, turnOutcome)).resolves.toBe(
      'ignored_duplicate',
    );

    // The Run is activated again from its saved session to take the next Turn.
    await expect(after.workflows.deliver(workflowId, approve('answer-1'))).resolves.toBe('applied');
    expect(after.turns.map((turn) => turn.context.handler.promptType)).toEqual([
      LocalPromptType.Quick,
    ]);
    await expect(after.workflows.deliver(workflowId, approve('answer-1'))).resolves.toBe(
      'ignored_duplicate',
    );
    expect((await after.find()).routing.step).toBe('implementing');
    expect(after.turns).toHaveLength(1);

    await after.finishTurn();

    await expect(after.workflows.findByConversation(CONVERSATION_ID, RUN_ID)).resolves.toEqual({
      status: 'not_found',
    });
    await expect(after.workflows.deliver(workflowId, approve('answer-1'))).resolves.toBe(
      'ignored_duplicate',
    );
    expect(savedRow()?.step).toBe('finished');
  });

  it('finishes on a dismissal and refuses another Agent Session', async () => {
    const cli = startCli();
    const { workflowId } = await cli.create();
    await expect(cli.workflows.deliver(workflowId, approve('too-early'))).resolves.toBe(
      'ignored_not_accepted',
    );
    await cli.submitReady();
    await cli.finishTurn();

    await expect(
      cli.workflows.findByConversation(CONVERSATION_ID, 'another-session'),
    ).resolves.toEqual({ status: 'different_owner' });
    await expect(
      cli.workflows.deliver(workflowId, {
        type: 'review_answer',
        messageId: 'answer-dismiss',
        step: 'review',
        action: 'DISMISSED',
      }),
    ).resolves.toBe('applied');

    expect(savedRow()?.step).toBe('finished');
    expect(cli.turns).toHaveLength(1);
  });

  it('queues the next Turn behind the one still settling', async () => {
    const cli = startCli();
    const { workflowId } = await cli.create();
    await cli.submitReady();
    await cli.finishTurn();
    // An ordinary Turn occupies the Run when the review is approved.
    await cli.runRegistry.get(RUN_ID)!.handleMessage({
      promptType: LocalPromptType.Quick,
      payload: { promptType: 'quick', userMessage: 'An ordinary request' },
      references: { resolved: [], unresolved: [] },
      triggerContext: null,
    });

    await cli.workflows.deliver(workflowId, approve('answer-queued'));
    expect(cli.turns).toHaveLength(2);
    // The ordinary Turn's end is not the workflow's outcome.
    const settled = cli.finishTurn();
    await vi.waitFor(() => expect(cli.turns).toHaveLength(3));
    expect((await cli.find()).routing.step).toBe('implementing');
    await cli.finishTurn();
    await settled;

    expect(savedRow()?.step).toBe('finished');
  });

  it('takes the outcome from the continuation when a Turn pauses for Service approval', async () => {
    const cli = startCli();
    await cli.create();
    const run = cli.runRegistry.get(RUN_ID)!;

    await run.serviceScope.pauseForServiceScopeRequest('scope-request', 'human');
    await cli.finishTurn();
    expect((await cli.find()).routing.step).toBe('drafting');
    expect(queryDatabase('SELECT input_id FROM consumed_inputs')).toHaveLength(0);

    run.serviceScope.settleServiceScopeApprovalWait('scope-request', 'starting');
    await run.serviceScope.resumeAfterServiceScopeApproval();
    await vi.waitFor(() => expect(cli.turns).toHaveLength(2));
    await cli.submitReady();
    await cli.finishTurn();

    expect((await cli.find()).routing.step).toBe('review');
    expect(cli.poster.submitExternalAgentCompletion).not.toHaveBeenCalled();
  });

  it('takes the paused Turn’s outcome when its Service request is not approved', async () => {
    const cli = startCli();
    const { workflowId } = await cli.create();
    await cli.submitReady();
    await cli.finishTurn();
    await cli.workflows.deliver(workflowId, approve('answer-1'));
    const run = cli.runRegistry.get(RUN_ID)!;

    await run.serviceScope.pauseForServiceScopeRequest('scope-request', 'human');
    await cli.finishTurn();
    expect(savedRow()?.step).toBe('implementing');
    run.serviceScope.settleServiceScopeApprovalWait('scope-request', 'idle');
    await run.serviceScope.clearServiceScopeContinuation();

    expect(savedRow()?.step).toBe('finished');
    expect(cli.turns).toHaveLength(2);
  });

  it.each([0, 1000])(
    'recovers one request from a legacy store with %i idle workflows',
    async (idleCount) => {
      const before = startCli();
      const { workflowId } = await before.create();
      await before.submitReady();
      await before.finishTurn();
      // Other work occupies the Run, so the approved work is still queued when the CLI quits.
      await before.runRegistry.get(RUN_ID)!.handleMessage({
        promptType: LocalPromptType.Quick,
        payload: { promptType: 'quick', userMessage: 'Other work' },
        references: { resolved: [], unresolved: [] },
        triggerContext: null,
      });
      await before.workflows.deliver(workflowId, approve('answer-1'));
      const queued = savedRow()!;
      expect(queued.unstartedTurnRequest).toMatchObject({
        payload: { userMessage: 'Implement it' },
      });
      before.workflows.close();

      // Layout 2 stored the binding and consumed inputs, before the recovery index.
      await reopenAtLayoutTwo();
      queryDatabase(
        `WITH RECURSIVE idle(n) AS (
         SELECT 1 WHERE 1 <= CAST(? AS INTEGER)
         UNION ALL SELECT n + 1 FROM idle WHERE n < CAST(? AS INTEGER)
       )
       INSERT INTO workflows
       SELECT 'idle-' || n, workflow_type, 'conversation-idle-' || n, agent_session_id,
              run_id, active, revision,
              json_set(routing, '$.routing.step', 'review',
                       '$.routing.awaitedTurnRequestId', NULL, '$.routing.unstartedTurnRequest', NULL)
       FROM workflows CROSS JOIN idle WHERE workflow_id = ?`,
        String(idleCount),
        String(idleCount),
        workflowId,
      );

      const after = startCli();
      const read = vi.spyOn(ConversationWorkflowStore.prototype, 'read');
      try {
        await after.workflows.sendUnstartedTurns();
        // One routing read to recover the request and one to record that it started.
        expect(read.mock.calls).toEqual([[workflowId], [workflowId]]);
      } finally {
        read.mockRestore();
      }
      await expect(after.workflows.deliver(workflowId, approve('answer-1'))).resolves.toBe(
        'ignored_duplicate',
      );

      expect(after.turns.map((turn) => turn.context.input.payload)).toEqual([
        { promptType: 'quick', userMessage: 'Implement it' },
      ]);
      expect(savedRow()).toMatchObject({
        awaitedTurnRequestId: queued.awaitedTurnRequestId,
        unstartedTurnRequest: null,
      });
      after.workflows.close();
      const later = startCli();
      await later.workflows.sendUnstartedTurns();
      expect(later.turns).toHaveLength(0);
    },
  );

  it('keeps work the Run could not take, for a repeated input or the next start', async () => {
    const cli = startCli();
    const lookup = vi.spyOn(runStore, 'getRun').mockResolvedValueOnce(null);
    await expect(cli.create()).rejects.toThrow(/no saved session/u);
    await expect(cli.create()).resolves.toMatchObject({ status: 'already_created' });
    await cli.create();
    expect(cli.turns).toHaveLength(1);
    await cli.submitReady();
    await cli.finishTurn();
    cli.workflows.close();

    const reopened = startCli();
    const { workflowId } = await reopened.find();
    lookup.mockResolvedValueOnce(null);
    await expect(reopened.workflows.deliver(workflowId, approve('answer-1'))).rejects.toThrow(
      /no saved session/u,
    );
    expect(reopened.turns).toHaveLength(0);
    reopened.workflows.close();

    const again = startCli();
    await again.workflows.sendUnstartedTurns();
    expect(again.turns).toHaveLength(1);
  });

  it('never starts queued work after a stop, in this process or the next', async () => {
    const cli = startCli();
    const { workflowId } = await cli.create();
    await cli.submitReady();
    await cli.finishTurn();
    await cli.runRegistry.get(RUN_ID)!.handleMessage({
      promptType: LocalPromptType.Quick,
      payload: { promptType: 'quick', userMessage: 'Other work' },
      references: { resolved: [], unresolved: [] },
      triggerContext: null,
    });
    await cli.workflows.deliver(workflowId, approve('answer-1'));

    await cli.stop();
    await cli.finishTurn();
    await cli.workflows.deliver(workflowId, approve('answer-1'));

    expect(cli.turns).toHaveLength(2);
    expect(savedRow()?.unstartedTurnRequest ?? null).toBeNull();
    cli.workflows.close();
    const after = startCli();
    await after.workflows.sendUnstartedTurns();
    expect(after.turns).toHaveLength(0);
  });

  it('asks for nothing more when running work is stopped, even if the step would retry', async () => {
    const cli = startCli();
    await cli.create();

    await cli.stop();
    await cli.finishTurn();

    expect(cli.turns).toHaveLength(1);
    expect(savedRow()).toMatchObject({ awaitedTurnRequestId: null, unstartedTurnRequest: null });
  });

  it('forgets work the Run never took when stopped after a restart', async () => {
    const before = startCli();
    vi.spyOn(runStore, 'getRun').mockResolvedValueOnce(null);
    await expect(before.create()).rejects.toThrow(/no saved session/u);
    before.workflows.close();

    const after = startCli();
    await after.stop();
    await after.workflows.sendUnstartedTurns();
    await after.create();

    expect(after.turns).toHaveLength(0);
    expect(savedRow()).toMatchObject({ awaitedTurnRequestId: null, unstartedTurnRequest: null });
  });

  it.each(['while the CLI is running', 'after a restart'])(
    'never resumes work paused for Service approval once stopped %s',
    async (when) => {
      vi.mocked(runStore.updateRunServiceScopeContinuation).mockRestore();
      const before = startCli();
      await before.create();
      const paused = before.runRegistry.get(RUN_ID)!;
      await paused.serviceScope.pauseForServiceScopeRequest('scope-request', 'human');
      await before.finishTurn();
      const cli = when === 'after a restart' ? startCli() : before;

      await cli.stop();
      // A late approval finds nothing to resume.
      const run = cli.runRegistry.get(RUN_ID);
      run?.serviceScope.settleServiceScopeApprovalWait('scope-request', 'starting');
      await run?.serviceScope.resumeAfterServiceScopeApproval();

      expect((await runStore.getRun(RUN_ID))?.serviceScopeContinuation).toBeUndefined();
      expect(before.turns).toHaveLength(1);
      expect(cli.turns).toHaveLength(when === 'after a restart' ? 0 : 1);
    },
  );

  it('does not rerun work that had started before a restart', async () => {
    const before = startCli();
    const { workflowId } = await before.create();
    const turnRequestId = savedRow()!.awaitedTurnRequestId!;
    before.workflows.close();

    const after = startCli();
    await after.workflows.sendUnstartedTurns();
    expect((await after.find()).routing).toMatchObject({
      step: 'drafting',
      awaitedTurnRequestId: turnRequestId,
    });
    expect(after.turns).toHaveLength(0);

    // A matching outcome delivered later still advances it.
    await expect(
      after.workflows.deliver(workflowId, {
        type: 'turn_outcome',
        turnRequestId,
        turnId: randomUUID(),
        terminalOutcome: 'COMPLETED',
        result: { action: 'READY', payload: { entries: [{ proposalId: PROPOSAL_ID }] } },
      }),
    ).resolves.toBe('applied');
    expect(savedRow()?.step).toBe('review');
  });

  it('returns a Turn that could not start to its workflow', async () => {
    const cli = startCli();
    const { workflowId } = await cli.create();
    await cli.submitReady();
    await cli.finishTurn();
    cli.unregistered.add(LocalPromptType.Quick);

    await cli.workflows.deliver(workflowId, approve('answer-1'));

    // The test workflow finishes on any outcome of its second Turn, including a failed start.
    expect(savedRow()?.step).toBe('finished');
    expect(cli.turns).toHaveLength(1);
  });

  it('leaves a row written by a newer CLI untouched while other workflows still open', async () => {
    const cli = startCli();
    const { workflowId } = await cli.create();
    await cli.submitReady();
    await cli.finishTurn();
    await cli.workflows.create({
      workflowType: WORKFLOW_TYPE,
      conversationId: 'other-conversation',
      agentSessionId: RUN_ID,
      runId: RUN_ID,
    });
    cli.workflows.close();
    const newer = JSON.stringify({
      ...(JSON.parse(savedRow()!.routing) as object),
      schemaVersion: 2,
    });
    queryDatabase('UPDATE workflows SET routing = ? WHERE workflow_id = ?', newer, workflowId);
    const logger = new StructuredServerLogger({ writeLine: () => undefined });
    const error = vi.spyOn(logger, 'error');
    const reopened = startCli(logger);

    await expect(reopened.workflows.findByConversation(CONVERSATION_ID, RUN_ID)).resolves.toEqual({
      status: 'unavailable',
      workflowId,
      reason: 'unsupported_newer_schema',
    });
    await expect(reopened.workflows.deliver(workflowId, approve('answer-1'))).resolves.toBe(
      'unavailable',
    );
    expect(savedRow()?.routing).toBe(newer);
    expect(error).toHaveBeenCalledWith(
      'local.conversation_workflow.incompatible',
      expect.objectContaining({ workflowId, conversationId: CONVERSATION_ID }),
    );
    await expect(
      reopened.workflows.findByConversation('other-conversation', RUN_ID),
    ).resolves.toMatchObject({ status: 'found' });
  });

  it('leaves a database from a newer CLI byte-for-byte unchanged', async () => {
    const cli = startCli();
    await cli.create();
    await cli.finishTurn();
    cli.workflows.close();
    queryDatabase('PRAGMA user_version = 99');
    const bytes = await readFile(databasePath());

    await expect(startCli().workflows.findByConversation(CONVERSATION_ID, RUN_ID)).rejects.toThrow(
      /newer Hey Hey CLI/u,
    );

    await expect(readFile(databasePath())).resolves.toEqual(bytes);
  });
});
