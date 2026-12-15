import { generateKeyPairSync, randomUUID } from 'node:crypto';
import fs, { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  LocalPromptType,
  RunEntityReferenceEntityTypeEnum,
  SessionRole,
  type ReviewedCodingPlan,
} from '@hey-hey/contracts/agent-bridge';
import {
  ConversationWorkflowOwner,
  MessageStatus,
  WorkflowName,
  type AgentTrigger,
  type StartRunPromptPayload,
} from '@hey-hey/contracts/api/models';
import { TriggerEnvelopeSigner } from '../../../../api/src/core/websockets/trigger-envelope-signer.service';
import type { Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { featureSyncAnalyzeHandler } from '../../agents/feature-sync/analyze.handler';
import { implementHandler } from '../../agents/implement/implement.handler';
import {
  FEATURE_SYNC_ACTIONS,
  submitDiscrepanciesTool,
  submitReadinessTool,
  submitResolvedTool,
} from '../../agents/feature-sync/submission-tools';
import { homePageBlockedFinding } from '../../agents/implementation-readiness/__tests__/readiness-finding.fixture';
import type {
  AgentStartupPromptInputResult,
  PromptTypeHandler,
} from '../../agents/prompt-type-handler';
import { createPromptTypeHandlerTestDeps } from '../../agents/prompt-type-handler.test-support';
import { SubmissionToolsHttpController } from '../../agents/submission-tools/http-mcp';
import type { SubmissionToolDeclaration } from '../../agents/submission-tools/types';
import { createTestKeyPairStore } from '../../credentials/keypair.test-support';
import { toRepositoryPath } from '../../repo';
import {
  createTestMessagePoster,
  createTestMonitorProjectContext,
  createTestRepoMappingStore,
  createTestRunEventPublisher,
  createTestRunnerPicker,
  createTestRunOwnership,
  createTestRunStore,
  createTestSessionRunnerFacade,
} from '../../run/run.test-support';
import { RunRegistry } from '../../run/run-registry';
import type { InternalRunPromptRequest } from '../../shared/agent-bridge-contract/contract';
import type { RunnerContext } from '../../run/runners/types';
import type { RunStore } from '../../run-store/run-store';
import type { HostActionAdmission } from '../../server/controller-authorization/host-action-admission';
import { AdmittedHostAction } from '../../server/controller-authorization/types';
import { createTestLocalAgentService } from '../../server/local-agent-service.test-support';
import { NOOP_LOGGER } from '../../server/logger';
import { RunLifecycleEvents } from '../../server/run-lifecycle-events';
import { RunReadRestoreCoordinator } from '../../server/restore-persisted-runs';
import { createTestTaskMonitorStateMachineInputAdapter } from '../../server/state-machine-input-adapter.test-support';
import { TriggerFrameRouter } from '../../server/trigger-verification/dispatch';
import { TriggerVerifier } from '../../server/trigger-verification/verify';
import { toOpenApiMessageId } from '../../shared/api/identifierAdapters';
import { routeConversationWorkflowInput } from '../input-routing';
import { ConversationWorkflowRuntime } from '../runtime';
import { CONVERSATION_WORKFLOW_DATABASE_FILE } from '../store';
import { CODING_PLAN_STEPS, codingPlanWorkflow } from './coding-plan.workflow';

const RUN_ID = '70000000-0000-4000-8000-000000000001';
const CONVERSATION_ID = '70000000-0000-4000-8000-000000000002';
const TASK_ID = '70000000-0000-4000-8000-000000000003';
const LAUNCH_SERVICE_ID = '70000000-0000-4000-8000-000000000004';
const REQUIRED_SERVICE_ID = '70000000-0000-4000-8000-000000000005';
const PLAN_MESSAGE_ID = '70000000-0000-4000-8000-000000000006';
const LATER_PLAN_MESSAGE_ID = '70000000-0000-4000-8000-000000000007';
const PROJECT_ID = '70000000-0000-4000-8000-000000000008';
const ORGANIZATION_ID = '70000000-0000-4000-8000-000000000009';
const PROMPT = 'Add a weekly digest email';

/** The task's context as the platform returns it; loading it is the Hey Hey boundary. */
const startupPromptInput: AgentStartupPromptInputResult = {
  startupInput: {
    task: {
      id: TASK_ID,
      title: 'Weekly digest',
      taskType: 'STANDARD',
      description: 'Send a weekly digest email.',
    },
    focalEntity: { entityType: 'TASK', entityId: TASK_ID },
    adjacentScopeTasks: [],
    evidenceItems: [],
  },
  renderedInput: 'CURRENT ENTITY CONTEXT',
  loadedEntityContext: {
    kind: 'entity',
    focalEntity: { entityType: 'TASK', entityId: TASK_ID },
    entity: {
      id: TASK_ID,
      title: 'Weekly digest',
      type: 'STANDARD',
      summary: 'Send a weekly digest email.',
      sections: [],
    } as never,
    context: {
      entityId: TASK_ID,
      entityType: 'TASK',
      displayName: 'Weekly digest',
      taskType: 'STANDARD',
      content: {
        sections: { description: 'Send a weekly digest email.' },
        status: 'ACTIVE',
        priority: 'MEDIUM',
        assigneeId: null,
        dueDate: null,
      },
      featureHierarchy: [],
      relatedEntities: [],
      planContext: null,
    } as never,
  },
  provenance: {
    templateKey: 'task',
    ownershipSource: { scope: 'CANONICAL' },
    revisionId: 'template-revision-1',
    revisionNumber: 1,
  },
  template: {
    templateKey: 'task',
    selector: { entityType: 'WORK_ITEM', workItemTypeKey: 'STANDARD' },
    syntaxVersion: 'V1',
    content: 'CURRENT ENTITY CONTEXT',
    provenance: {
      templateKey: 'task',
      ownershipSource: { scope: 'CANONICAL' },
      revisionId: 'template-revision-1',
      revisionNumber: 1,
    },
  },
};

const clearReadiness = {
  state: 'CLEAR',
  sourceSnapshot: {
    runId: RUN_ID,
    focalEntityId: TASK_ID,
    focalEntityType: 'TASK',
    sourceRevision: 'revision-1',
    capturedAt: '2026-11-28T00:00:00.000Z',
  },
  finding: null,
  resolution: { kind: 'NONE' },
} as const;

/**
 * Stands in for the readiness tool, which needs the Context a real provider Turn
 * loads. It records the same typed action through the same submission endpoint.
 */
const submitReadinessClearTool: SubmissionToolDeclaration = {
  name: 'submit_test_readiness_clear',
  description: 'Records a clear task check.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  execute: () => ({
    action: FEATURE_SYNC_ACTIONS.READINESS_CLEAR,
    payload: { disposition: clearReadiness },
  }),
  hidden: true,
};

const toolsFor = (promptType: LocalPromptType): SubmissionToolDeclaration[] => {
  switch (promptType) {
    case LocalPromptType.FeatureSyncAnalyze:
      return [submitReadinessClearTool, submitReadinessTool, submitDiscrepanciesTool];
    case LocalPromptType.FeatureSyncIterate:
      return [submitResolvedTool];
    default:
      return [];
  }
};

const handler = (promptType: LocalPromptType): PromptTypeHandler<unknown> => ({
  id: promptType,
  promptType,
  service: 'required',
  launchEntity: promptType === LocalPromptType.FeatureSyncAnalyze ? 'required' : 'none',
  // The planner is held to readiness, as the shipped Coding Plan handler is.
  implementationReadiness: promptType === LocalPromptType.StartupSession ? 'gated' : 'none',
  sessionRole: SessionRole.Implementation,
  runnerKind: 'provider_session',
  providerSessionCountsForContext: true,
  reports: [],
  buildPrompt: () => 'test system prompt',
  submissionTools: toolsFor(promptType),
  // The task check asks for the Project Assistant prelude exactly as the shipped handler does.
  ...(promptType === LocalPromptType.FeatureSyncAnalyze
    ? { projectAssistant: featureSyncAnalyzeHandler.projectAssistant }
    : {}),
  // Implement carries the approval-time runtime and prepares its prompt as shipped.
  ...(promptType === LocalPromptType.Implement
    ? {
        resolveRuntime: (payload: unknown) =>
          (payload as { runtime?: { provider: 'codex'; model: string } }).runtime,
        prepare: implementHandler.prepare,
        buildPrompt: implementHandler.buildPrompt,
        addUserMessage: implementHandler.addUserMessage,
      }
    : {}),
  // Code review runs beside the provider session, as the shipped handler does.
  ...(promptType === LocalPromptType.CodeReview ? { runnerKind: 'subagent' as const } : {}),
});

const approvedVersion = {
  responseType: 'coding_plan_version_v1',
  markdown: '## Plan\n1. Add the digest job.',
  requiredServiceIds: [LAUNCH_SERVICE_ID, REQUIRED_SERVICE_ID],
} satisfies ReviewedCodingPlan['approvedVersion'];

const reviewedPlan = (versionMessageId = PLAN_MESSAGE_ID): ReviewedCodingPlan => ({
  versionMessageId,
  approvedVersion,
  planningDiscussion: 'User: keep it weekly\n\nPlanner: weekly it is',
});

const approval = (
  messageId: string,
  options: {
    versionMessageId?: string;
    reviewed?: ReviewedCodingPlan;
    keepCurrentRuntime?: boolean;
  } = {},
) => ({
  type: 'review_answer' as const,
  messageId,
  step: CODING_PLAN_STEPS.PLANNER,
  action: 'APPROVED',
  payload: {
    responseType: 'coding_plan_version_approval_v1',
    versionMessageId: options.versionMessageId ?? PLAN_MESSAGE_ID,
    feedback: 'Ship it behind a flag',
    ...(options.keepCurrentRuntime
      ? {}
      : { runtime: { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' } }),
  },
  reviewedCodingPlan: options.reviewed ?? reviewedPlan(),
});

let dataDirectory: string;
let launchRepository: string;
let requiredRepository: string;
let runStore: RunStore;
const openRouters: TriggerFrameRouter[] = [];
const openRuntimes: ConversationWorkflowRuntime[] = [];

/** One CLI process with no workflow service: the workflow runtime, a Run registry and the tool endpoint. */
const startCli = async (
  options: {
    requiredServiceHasFolder?: boolean;
    seedRun?: boolean;
  } = {},
) => {
  if (options.seedRun !== false) {
    await seedRun();
  }

  const ownership = createTestRunOwnership((promptType) =>
    promptType ? handler(promptType as LocalPromptType) : undefined,
  );
  const poster = createTestMessagePoster();
  const turns: RunnerContext[] = [];
  const finishers: Array<() => void> = [];
  const turnStarted: Array<() => void> = [];
  const runnerPicker = createTestRunnerPicker((context) => {
    turns.push(context);

    return {
      run: () =>
        new Promise<void>((resolve) => {
          finishers.push(resolve);
          turnStarted.splice(0).forEach((notify) => notify());
        }),
    };
  });
  const repoStore = createTestRepoMappingStore(async (serviceId) => {
    const folder =
      serviceId === LAUNCH_SERVICE_ID
        ? launchRepository
        : options.requiredServiceHasFolder === false
          ? null
          : requiredRepository;

    return folder
      ? {
          serviceId,
          repositoryPath: toRepositoryPath(folder),
          createdAt: '2026-11-28T00:00:00.000Z',
          updatedAt: '2026-11-28T00:00:00.000Z',
        }
      : null;
  });
  const runRegistry = new RunRegistry({
    runCollaborators: {
      runStore,
      repoStore,
      poster,
      broadcaster: createTestRunEventPublisher(),
      handlerDeps: createPromptTypeHandlerTestDeps({
        runStore,
        startupPromptInput: { resolve: vi.fn().mockResolvedValue(startupPromptInput) } as never,
        // The platform has nothing to add to a reply.
        fetchImpl: vi.fn(async () => Response.json({ success: true, data: [] })),
      }),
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
    definitions: [codingPlanWorkflow],
    runRegistry,
    runStore,
    logger: NOOP_LOGGER,
  });
  openRuntimes.push(workflows);
  const tools = new SubmissionToolsHttpController(
    ownership.submissionToolRegistry,
    runRegistry,
    poster,
    NOOP_LOGGER,
  );

  /** The agent calls one of its submission tools through the real endpoint. */
  const callTool = async (name: string, args: Record<string, unknown> = {}): Promise<void> => {
    const registration = ownership.submissionToolRegistry.getByRunId(RUN_ID)!;
    const response = { status: () => response, json: vi.fn() };
    await tools.handle(
      {
        params: { token: registration.token },
        body: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        },
      } as unknown as Request,
      response as unknown as Response,
    );
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ result: expect.not.objectContaining({ isError: true }) }),
    );
  };

  /** Ends the open Turn, then waits until the Run is idle or the workflow's next Turn has started. */
  const finishTurn = async (): Promise<void> => {
    await vi.waitFor(() => expect(finishers).not.toHaveLength(0));
    const nextTurn = new Promise<void>((resolve) => {
      turnStarted.push(resolve);
    });
    finishers.shift()!();
    await Promise.race([runRegistry.get(RUN_ID)!.awaitIdle(), nextTurn]);
  };

  const launch = (entityType: string = RunEntityReferenceEntityTypeEnum.Task) =>
    workflows.create({
      workflowType: codingPlanWorkflow.workflowType,
      conversationId: CONVERSATION_ID,
      agentSessionId: RUN_ID,
      runId: RUN_ID,
      kickoffText: PROMPT,
      entity: { entityType, entityId: TASK_ID },
    });

  const step = async (): Promise<string> => {
    const lookup = await workflows.findByConversation(CONVERSATION_ID, RUN_ID);

    return lookup.status === 'found' ? lookup.workflow.routing.step : lookup.status;
  };

  /** A person's input, through the same routing a verified workflow-input frame uses. */
  const send = (event: Parameters<typeof routeConversationWorkflowInput>[1]['event']) =>
    routeConversationWorkflowInput(
      workflows,
      {
        conversationId: CONVERSATION_ID,
        agentSessionId: RUN_ID,
        operation: { operationId: randomUUID(), operationFingerprint: 'f'.repeat(64) },
        event,
      },
      NOOP_LOGGER,
    );

  const notices = (): string[] =>
    vi
      .mocked(poster.createOutOfBand)
      .mock.calls.map(([call]) => (call.dto.data as { response?: string }).response ?? '');

  const startSignedIngress = () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const machineId = randomUUID();
    const userId = randomUUID();
    const authorization = { kind: 'bounded_grant', grantId: randomUUID() } as const;
    const signer = new TriggerEnvelopeSigner({
      getPrivateKey: () => privateKey,
    } as ConstructorParameters<typeof TriggerEnvelopeSigner>[0]);
    const verifier = new TriggerVerifier({
      serverSigningPublicKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32),
      expectedMachineId: machineId,
      expectedUserId: userId,
      expectedOrganizationId: ORGANIZATION_ID,
      requireProtocolVersion2: true,
      logger: NOOP_LOGGER,
    });

    const agentService = createTestLocalAgentService({ runStore, repoStore });
    agentService.bindConversationWorkflows(workflows);
    const admitInput = vi.fn().mockResolvedValue({
      record: { admissionDisposition: 'immediate' },
      replayed: false,
    });
    vi.spyOn(agentService, 'inputAdmission', 'get').mockReturnValue({
      admitInput,
    } as unknown as typeof agentService.inputAdmission);
    const capability = new (class extends AdmittedHostAction {
      constructor() {
        super('CONVERSATION_TRIGGER', authorization.grantId, 'test-nonce');
      }
    })();
    const router = new TriggerFrameRouter({
      verifier,
      runStore,
      runRegistry,
      agentService,
      promptTypeRegistry: ownership.promptTypeRegistry,
      servicesApi: { getService: vi.fn() },
      machinesApi: {} as ConstructorParameters<typeof TriggerFrameRouter>[0]['machinesApi'],
      keyPairStore: createTestKeyPairStore(),
      continuationStartup: { confirm: vi.fn() },
      runRestoreCoordinator: new RunReadRestoreCoordinator({
        runRegistry,
        runStore,
        logger: NOOP_LOGGER,
      }),
      permissionDecisionAuditFilePath: path.join(dataDirectory, 'permission-audit'),
      taskMonitorStateMachineInputAdapter:
        createTestTaskMonitorStateMachineInputAdapter(NOOP_LOGGER),
      hostActionAdmission: {
        admit: vi.fn().mockResolvedValue({ admitted: true, capability }),
      } as unknown as HostActionAdmission,
      dropSurfacing: {
        poster,
        initialMachineId: machineId,
        projectContext: createTestMonitorProjectContext(),
      },
      logger: NOOP_LOGGER,
    });
    openRouters.push(router);

    const deliver = (event: AgentTrigger) => {
      const envelope = signer.signConversationTriggerAuthorized(
        event,
        machineId as Parameters<typeof signer.signConversationTriggerAuthorized>[1],
        userId as Parameters<typeof signer.signConversationTriggerAuthorized>[2],
        authorization,
      );
      return router.handlePlatformEvent({
        type: 'trigger.conversation',
        timestamp: new Date().toISOString(),
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        conversationId: CONVERSATION_ID,
        userId,
        envelope,
      });
    };

    return { deliver, admitInput };
  };

  return {
    workflows,
    runRegistry,
    poster,
    turns,
    callTool,
    finishTurn,
    launch,
    step,
    send,
    notices,
    startSignedIngress,
  };
};

/** Launches Plan Mode and takes the clean task check into planning. */
const reachPlanning = async (cli: Awaited<ReturnType<typeof startCli>>): Promise<void> => {
  await cli.launch();
  await cli.callTool(submitReadinessClearTool.name);
  await cli.finishTurn();
  await cli.finishTurn();
};

const launchContext = () => ({
  capturedAt: new Date().toISOString(),
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  agentSessionId: RUN_ID,
  userComments: [],
  fileReferences: { resolved: [], unresolved: [] },
});

const seedRun = async () => {
  await runStore.createRun({
    entity: { entityType: RunEntityReferenceEntityTypeEnum.Task, entityId: TASK_ID },
    agentic_session_id: RUN_ID,
    provider: 'claude',
    model: 'claude-opus',
    provider_session_id: 'provider-session',
    reasoningEffort: 'medium',
    fastMode: false,
    conversationId: CONVERSATION_ID,
    services: [{ id: LAUNCH_SERVICE_ID, path: launchRepository }],
    launchServiceId: LAUNCH_SERVICE_ID,
    contextMetadata: launchContext(),
  });
  // The Project Assistant prelude has its own coverage; here it has already run.
  await runStore.updateRunProjectAssistantDone(RUN_ID, true);
};

beforeEach(async () => {
  dataDirectory = await mkdtemp(path.join(tmpdir(), 'heyhey-coding-plan-'));
  launchRepository = await mkdtemp(path.join(tmpdir(), 'heyhey-coding-plan-launch-'));
  requiredRepository = await mkdtemp(path.join(tmpdir(), 'heyhey-coding-plan-required-'));
  runStore = createTestRunStore();
  await runStore.initialize();
});

afterEach(async () => {
  openRouters.splice(0).forEach((router) => router.dispose());
  openRuntimes.splice(0).forEach((runtime) => runtime.close());
  await Promise.all(
    [dataDirectory, launchRepository, requiredRepository].map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('Coding Plan on the CLI workflow', () => {
  it('runs a clean task check into planning, replies to the planner, and implements the approved plan in the same Run', async () => {
    const cli = await startCli();

    await cli.launch();
    expect(cli.turns[0]!.handler.promptType).toBe(LocalPromptType.FeatureSyncAnalyze);
    expect(cli.turns[0]!.input.payload).toMatchObject({ taskId: TASK_ID, userMessage: PROMPT });

    await cli.callTool(submitReadinessClearTool.name);
    await cli.finishTurn();

    expect(await cli.step()).toBe(CODING_PLAN_STEPS.PLANNER);
    expect(cli.turns[1]!.handler.promptType).toBe(LocalPromptType.StartupSession);
    expect(cli.turns[1]!.input.payload).toMatchObject({
      entity: { entityType: 'TASK', entityId: TASK_ID },
      implementationReadiness: { state: 'CLEAR' },
    });
    await cli.finishTurn();

    // A reply is planning input and never an approval.
    await expect(
      cli.send({ type: 'text_reply', messageId: randomUUID(), text: 'Make it weekly' }),
    ).resolves.toEqual({ status: 'delivered', replayed: false });
    expect(cli.turns[2]!.handler.promptType).toBe(LocalPromptType.StartupSession);
    expect(cli.turns[2]!.input.payload).toMatchObject({ userMessage: 'Make it weekly' });
    await cli.finishTurn();
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.PLANNER);

    await expect(cli.send(approval(randomUUID()))).resolves.toEqual({
      status: 'delivered',
      replayed: false,
    });

    const implement = cli.turns[3]!;
    expect(implement.handler.promptType).toBe(LocalPromptType.Implement);
    expect(implement.input.payload).toMatchObject({
      approvedVersion,
      versionMessageId: PLAN_MESSAGE_ID,
      planningDiscussion: reviewedPlan().planningDiscussion,
      approvalFeedback: 'Ship it behind a flag',
      runtime: { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' },
    });
    // Same Run, now on the chosen runtime, with the plan's Services and the launch anchor.
    expect(cli.runRegistry.get(RUN_ID)).toBeDefined();
    const saved = await runStore.getRun(RUN_ID);
    expect(saved).toMatchObject({
      provider: 'codex',
      model: 'gpt-5-codex',
      launchServiceId: LAUNCH_SERVICE_ID,
    });
    expect(saved?.services.map(({ id }) => id)).toEqual([LAUNCH_SERVICE_ID, REQUIRED_SERVICE_ID]);

    implement.run.setHasProviderSession(true, 'test-session-mint');
    await cli.finishTurn();
    expect(await cli.step()).toBe('not_found');

    // A review, then an ordinary reply: it reaches Implement without a plan being looked up.
    const run = cli.runRegistry.get(RUN_ID)!;
    const message = (promptType: LocalPromptType, userMessage: string) =>
      ({
        promptType,
        payload: { promptType, userMessage },
        references: { resolved: [], unresolved: [] },
        triggerContext: null,
      }) as InternalRunPromptRequest;
    await run.handleMessage(message(LocalPromptType.CodeReview, 'Review it'));
    await cli.finishTurn();
    await run.handleMessage(message(LocalPromptType.CodingFreeform, 'Also log the count'));
    await vi.waitFor(() => expect(cli.turns).toHaveLength(6));

    const reply = cli.turns[5]!;
    expect(reply.handler.promptType).toBe(LocalPromptType.Implement);
    expect(reply.input.payload).toMatchObject({ userMessage: 'Also log the count' });
    expect(cli.poster.postFailureMessage).not.toHaveBeenCalled();
    const afterReply = await runStore.getRun(RUN_ID);
    expect(afterReply?.launchServiceId).toBe(LAUNCH_SERVICE_ID);
    expect(afterReply?.services).toEqual(saved?.services);
    await cli.finishTurn();
  });

  it('gives the planner a decision report answer as the same reply the report used to send', async () => {
    const cli = await startCli();
    await reachPlanning(cli);

    await expect(
      cli.send({
        type: 'decision_report_answer',
        messageId: randomUUID(),
        answer: {
          reportId: randomUUID(),
          notes: '  Keep exports admin-only.  ',
          selections: [
            {
              groupId: 'schedule-scope',
              groupTitle: 'Schedule scope',
              choiceId: 'weekly',
              choiceLabel: 'Weekly digest',
              choiceDescription: 'One email every Monday',
              isNoChange: false,
            },
            {
              groupId: 'retention-wording',
              groupTitle: 'Retention wording',
              choiceId: 'keep',
              choiceLabel: 'Keep current wording',
              isNoChange: true,
            },
          ],
        },
      }),
    ).resolves.toEqual({ status: 'delivered', replayed: false });

    expect(cli.turns[2]!.input.payload).toMatchObject({
      userMessage:
        'Schedule scope: Weekly digest\nRetention wording: Keep current wording\n\nGeneral notes:\nKeep exports admin-only.',
    });
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.PLANNER);
  });

  const operation = () => ({
    operationId: randomUUID(),
    triggerMessageId: randomUUID(),
    sourceUserMessageId: toOpenApiMessageId(randomUUID()),
    operationFingerprint: 'f'.repeat(64),
  });

  const signedApproval = (answer = approval(randomUUID())) =>
    ({
      ...operation(),
      promptType: 'workflow_input',
      payload: {
        agentSessionId: RUN_ID,
        workflowName: WorkflowName.FeatureSync,
        input: {
          kind: 'review_answer',
          nodeId: answer.step,
          action: answer.action,
          payload: answer.payload,
          reviewedCodingPlan: answer.reviewedCodingPlan,
        },
      },
    }) satisfies AgentTrigger;

  const composerReply = (userMessage: string): AgentTrigger => ({
    ...operation(),
    promptType: 'user_message',
    payload: {
      handlerPromptType: LocalPromptType.WorkflowDefined,
      userMessage,
      attachments: [],
    },
  });

  const launchPayload = (): StartRunPromptPayload => ({
    agentSessionId: RUN_ID,
    contextMetadata: launchContext(),
    serviceIds: [LAUNCH_SERVICE_ID],
    launchServiceId: LAUNCH_SERVICE_ID,
    provider: 'claude',
    model: 'claude-opus',
  });

  it('takes a signed Plan Mode launch, composer reply and approval through CLI ingress without Temporal', async () => {
    const cli = await startCli({ seedRun: false });
    const { deliver, admitInput } = cli.startSignedIngress();
    await expect(
      deliver({
        ...operation(),
        promptType: 'start_run',
        workflowOwner: ConversationWorkflowOwner.Cli,
        payload: {
          ...launchPayload(),
          workflowName: WorkflowName.FeatureSync,
          payload: {
            promptType: 'workflow_kickoff',
            entity: { entityType: 'TASK', entityId: TASK_ID },
            userMessage: PROMPT,
          },
        },
      }),
    ).resolves.toMatchObject({ status: 'ACCEPTED' });
    expect(cli.turns[0]?.handler.promptType).toBe(LocalPromptType.ProjectAssistant);
    await cli.finishTurn();
    expect(cli.turns[1]?.input.payload).toMatchObject({ taskId: TASK_ID, userMessage: PROMPT });
    await cli.callTool(submitReadinessTool.name, { disposition: clearReadiness });
    await cli.finishTurn();
    await cli.finishTurn();

    await expect(deliver(composerReply('Make it weekly'))).resolves.toMatchObject({
      status: 'ACCEPTED',
    });
    expect(cli.turns[3]?.handler.promptType).toBe(LocalPromptType.StartupSession);
    expect(cli.turns[3]?.input.payload).toMatchObject({ userMessage: 'Make it weekly' });
    await cli.finishTurn();

    const answer = approval(randomUUID());
    const trigger = signedApproval(answer);
    await expect(deliver(trigger)).resolves.toMatchObject({ status: 'ACCEPTED' });
    await expect(deliver(trigger)).resolves.toMatchObject({
      status: 'ACCEPTED',
      replayed: true,
    });
    expect(cli.turns).toHaveLength(5);
    expect(cli.turns[4]?.handler.promptType).toBe(LocalPromptType.Implement);
    expect(cli.turns[4]?.input.payload).toMatchObject({
      ...reviewedPlan(),
      approvalFeedback: answer.payload.feedback,
      runtime: answer.payload.runtime,
    });
    expect(cli.runRegistry.get(RUN_ID)?.session).toMatchObject({ provider: 'codex' });
    expect(admitInput).not.toHaveBeenCalled();
    await cli.finishTurn();
  });

  it('keeps the existing Run runtime when a signed approval supplies no selection', async () => {
    const cli = await startCli();
    await reachPlanning(cli);
    const { deliver } = cli.startSignedIngress();
    const answer = approval(randomUUID(), { keepCurrentRuntime: true });
    const approvedRoots = await Promise.all(
      [launchRepository, requiredRepository].map((root) => fs.realpath(root)),
    );

    await expect(deliver(signedApproval(answer))).resolves.toMatchObject({ status: 'ACCEPTED' });
    await vi.waitFor(() =>
      expect(cli.turns.at(-1)).toMatchObject({
        handler: { promptType: LocalPromptType.Implement },
        effectiveModel: 'claude-opus',
        cwd: launchRepository,
        workspaceWriteBoundary: {
          allowedRepositoryRoots: approvedRoots,
        },
      }),
    );
    expect(await runStore.getRun(RUN_ID)).toMatchObject({
      provider: 'claude',
      model: 'claude-opus',
    });
    await cli.finishTurn();
  });

  it('sends a signed ordinary coding launch to Run admission', async () => {
    const cli = await startCli();
    const { deliver, admitInput } = cli.startSignedIngress();

    await expect(
      deliver({
        ...operation(),
        promptType: 'start_run',
        payload: {
          ...launchPayload(),
          handlerPromptType: LocalPromptType.FreeForm,
          payload: {
            promptType: LocalPromptType.FreeForm,
            entity: { entityType: 'TASK', entityId: TASK_ID },
            userMessage: PROMPT,
          },
        },
      }),
    ).resolves.toMatchObject({ status: 'ACCEPTED' });
    expect(admitInput).toHaveBeenCalledWith(
      expect.objectContaining({ runId: RUN_ID }),
      expect.objectContaining({ kind: 'trigger_frame' }),
    );
    expect(await cli.step()).toBe('not_found');
  });

  it('runs the Project Assistant prelude first when it is configured, then the task check', async () => {
    const cli = await startCli();
    await runStore.updateRunProjectAssistantDone(RUN_ID, false);

    await cli.launch();
    expect(cli.turns[0]!.handler.promptType).toBe(LocalPromptType.ProjectAssistant);
    expect(cli.turns[0]!.input.payload).toMatchObject({
      entity: { entityType: 'TASK', entityId: TASK_ID },
      userMessage: PROMPT,
    });

    await cli.finishTurn();
    expect(cli.turns[1]!.handler.promptType).toBe(LocalPromptType.FeatureSyncAnalyze);
    expect(cli.turns[1]!.input.payload).toMatchObject({ taskId: TASK_ID, userMessage: PROMPT });
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.ANALYZE);
  });

  it('works through discrepancies and checks the task again before planning', async () => {
    const cli = await startCli();
    await cli.launch();
    const discrepancies = [{ summary: 'Digest is not a feature yet', rationale: 'No owner' }];

    await cli.callTool(submitDiscrepanciesTool.name, { discrepancies });
    await cli.finishTurn();

    expect(await cli.step()).toBe(CODING_PLAN_STEPS.ITERATE);
    expect(cli.turns[1]!.handler.promptType).toBe(LocalPromptType.FeatureSyncIterate);
    expect(cli.turns[1]!.input.payload).toMatchObject({ discrepancies });
    // The iteration proposed changes and waits for the person to review them.
    await cli.finishTurn();
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.ITERATE);

    await cli.send({
      type: 'text_reply',
      messageId: randomUUID(),
      text: 'All proposals approved, ready for the next phase',
    });
    expect(cli.turns[2]!.input.payload).toMatchObject({
      discrepancies,
      userMessage: 'All proposals approved, ready for the next phase',
    });
    await cli.callTool(submitResolvedTool.name);
    await cli.finishTurn();

    expect(await cli.step()).toBe(CODING_PLAN_STEPS.ANALYZE);
    expect(cli.turns[3]!.handler.promptType).toBe(LocalPromptType.FeatureSyncAnalyze);
    expect(cli.turns[3]!.input.payload).toMatchObject({ taskId: TASK_ID, userMessage: PROMPT });

    await cli.callTool(submitReadinessClearTool.name);
    await cli.finishTurn();
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.PLANNER);
  });

  const reviewRequired = {
    ...clearReadiness,
    state: 'REVIEW_REQUIRED',
    finding: homePageBlockedFinding,
  };

  /** The open readiness review cards the workflow has posted, oldest first. */
  const readinessCards = (cli: Awaited<ReturnType<typeof startCli>>) =>
    vi
      .mocked(cli.poster.createOutOfBand)
      .mock.calls.map(([call]) => call.dto)
      .filter((dto) => dto.data.detectedIntent === 'implementation_readiness_review');

  const signedDismiss = (
    sourceRevision: string,
    step: string = CODING_PLAN_STEPS.READINESS_REVIEW,
  ) =>
    ({
      ...operation(),
      promptType: 'workflow_input',
      payload: {
        agentSessionId: RUN_ID,
        workflowName: WorkflowName.FeatureSync,
        input: {
          kind: 'review_answer',
          nodeId: step,
          action: 'implementation_readiness_dismiss',
          payload: { runId: RUN_ID, sourceRevision, confirmed: true },
        },
      },
    }) satisfies AgentTrigger;

  it('shows the readiness card and rechecks the task with a composer reply', async () => {
    const cli = await startCli();
    await cli.launch();
    await cli.callTool(submitReadinessTool.name, { disposition: reviewRequired });
    await cli.finishTurn();

    expect(await cli.step()).toBe(CODING_PLAN_STEPS.READINESS_REVIEW);
    expect(cli.turns).toHaveLength(1);
    const [card] = readinessCards(cli);
    expect(card).toMatchObject({
      status: MessageStatus.Open,
      data: {
        type: 'QUESTIONS',
        nodeId: CODING_PLAN_STEPS.READINESS_REVIEW,
        uiElements: [
          {
            type: 'implementation_readiness',
            payload: {
              disposition: {
                state: 'REVIEW_REQUIRED',
                finding: homePageBlockedFinding,
                sourceSnapshot: { runId: RUN_ID },
              },
            },
          },
        ],
        secondaryActions: [
          { label: 'Clarify', handler: 'implementation_readiness_reply' },
          {
            label: 'Dismiss',
            handler: 'implementation_readiness_dismiss',
            payload: { runId: RUN_ID, confirmed: true },
          },
        ],
      },
    });

    const userMessage = 'Use the same browser-recognition method as the login page.';
    const { deliver } = cli.startSignedIngress();
    await expect(deliver(composerReply(userMessage))).resolves.toMatchObject({
      status: 'ACCEPTED',
    });
    expect(cli.turns[1]!.handler.promptType).toBe(LocalPromptType.FeatureSyncAnalyze);
    expect(cli.turns[1]!.input.payload).toMatchObject({ taskId: TASK_ID, userMessage });
    await cli.callTool(submitReadinessTool.name, { disposition: clearReadiness });
    await cli.finishTurn();
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.PLANNER);
  });

  it('plans after a confirmed Dismiss of the shown finding, once, across a restart, and refuses one for an older finding', async () => {
    const first = await startCli();
    await first.launch();
    await first.callTool(submitReadinessTool.name, { disposition: reviewRequired });
    await first.finishTurn();
    const shownRevision = readinessCards(first)[0]!.data.uiElements![0]!.payload as {
      disposition: { sourceSnapshot: { sourceRevision: string } };
    };
    const { sourceRevision } = shownRevision.disposition.sourceSnapshot;

    // While it waits, the workflow saves which card is open, never the finding.
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(path.join(dataDirectory, CONVERSATION_WORKFLOW_DATABASE_FILE));
    const saved = JSON.stringify(db.prepare('SELECT * FROM workflows').all());
    db.close();
    expect(saved).toContain(sourceRevision);
    expect(saved).not.toContain(homePageBlockedFinding.requestedOutcome);

    first.workflows.close();
    const cli = await startCli({ seedRun: false });
    const { deliver } = cli.startSignedIngress();
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.READINESS_REVIEW);

    // A Dismiss for another source revision changes nothing and starts nothing.
    await deliver(signedDismiss(`${sourceRevision}-older`));
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.READINESS_REVIEW);
    expect(cli.turns).toHaveLength(0);
    expect(
      (await runStore.getRun(RUN_ID))?.sessionContext?.['implementationReadiness'],
    ).toMatchObject({ state: 'REVIEW_REQUIRED' });

    const dismiss = signedDismiss(sourceRevision);
    await expect(deliver(dismiss)).resolves.toMatchObject({ status: 'ACCEPTED' });
    await expect(deliver(dismiss)).resolves.toMatchObject({ status: 'ACCEPTED', replayed: true });

    expect(await cli.step()).toBe(CODING_PLAN_STEPS.PLANNER);
    expect(cli.turns).toHaveLength(1);
    expect(cli.turns[0]!.handler.promptType).toBe(LocalPromptType.StartupSession);
    await vi.waitFor(async () =>
      expect(
        (await runStore.getRun(RUN_ID))?.sessionContext?.['implementationReadiness'],
      ).toMatchObject({
        state: 'DISMISSED',
        resolution: { kind: 'DISMISSED', runId: RUN_ID, sourceRevision },
      }),
    );
    await cli.finishTurn();
  });

  it('never starts Implement from an approval that names a different plan version', async () => {
    const cli = await startCli();
    await cli.launch();

    // Before a plan exists, an approval belongs to no waiting step.
    await expect(cli.send(approval(randomUUID()))).resolves.toEqual({ status: 'step_mismatch' });

    await cli.callTool(submitReadinessClearTool.name);
    await cli.finishTurn();
    await cli.finishTurn();
    const turnsBefore = cli.turns.length;

    await cli.send(
      approval(randomUUID(), {
        versionMessageId: PLAN_MESSAGE_ID,
        reviewed: reviewedPlan(LATER_PLAN_MESSAGE_ID),
      }),
    );

    expect(cli.turns).toHaveLength(turnsBefore);
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.PLANNER);
    expect(cli.notices().some((text) => text.includes('different plan version'))).toBe(true);
    expect(await runStore.getRun(RUN_ID)).toMatchObject({ provider: 'claude' });
  });

  it('refuses an approval whose required Service has no folder here, and starts nothing', async () => {
    const cli = await startCli({ requiredServiceHasFolder: false });
    await reachPlanning(cli);
    const turnsBefore = cli.turns.length;
    const answer = approval(randomUUID());

    await expect(cli.send(answer)).resolves.toEqual({ status: 'refused' });

    expect(cli.turns).toHaveLength(turnsBefore);
    expect(await cli.step()).toBe(CODING_PLAN_STEPS.PLANNER);
    expect(await runStore.getRun(RUN_ID)).toMatchObject({ provider: 'claude' });
    expect(cli.notices().some((text) => text.includes('approval was not accepted'))).toBe(true);
  });

  it.each(['before', 'after', 'commit'] as const)(
    'recovers one Implement Turn after interrupting approval at %s',
    async (point) => {
      const cli = await startCli();
      await reachPlanning(cli);
      const answer = approval(randomUUID());
      const trigger = signedApproval(answer);
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const db = new DatabaseSync(path.join(dataDirectory, CONVERSATION_WORKFLOW_DATABASE_FILE));
      if (point === 'commit') {
        db.exec(
          "CREATE TRIGGER interrupt_approval BEFORE DELETE ON pending_approvals BEGIN SELECT RAISE(ABORT, 'interrupted commit'); END",
        );
      }
      const rename = fs.rename;
      const interrupted = vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
        if (
          point !== 'commit' &&
          path.basename(String(target)) === 'metadata.data' &&
          JSON.parse(await fs.readFile(source, 'utf8')).provider === 'codex'
        ) {
          if (point === 'after') {
            await rename(source, target);
          }
          throw new Error('Interrupted approval');
        }
        await rename(source, target);
      });
      try {
        expect(await cli.startSignedIngress().deliver(trigger)).toBeUndefined();
      } finally {
        interrupted.mockRestore();
        db.exec('DROP TRIGGER IF EXISTS interrupt_approval');
        db.close();
      }
      expect(await cli.step()).toBe(CODING_PLAN_STEPS.PLANNER);
      expect((await runStore.getRun(RUN_ID))?.provider).toBe(
        point === 'before' ? 'claude' : 'codex',
      );
      const run = cli.runRegistry.get(RUN_ID)!;
      expect(run.canAcceptDurableInput).toBe(false);
      await run.handleMessage({
        triggerContext: null,
        promptType: LocalPromptType.FreeForm,
        payload: { promptType: LocalPromptType.FreeForm, userMessage: 'Review the implementation' },
        references: { resolved: [], unresolved: [] },
      });
      expect(cli.turns).toHaveLength(2);
      expect(run.queueLength).toBe(1);
      cli.workflows.close();
      const reopened = await startCli({ seedRun: false });
      await reopened.workflows.sendUnstartedTurns();
      expect(await reopened.startSignedIngress().deliver(trigger)).toMatchObject({
        status: 'ACCEPTED',
        replayed: true,
      });
      expect(reopened.turns).toHaveLength(1);
      expect(reopened.turns[0]).toMatchObject({
        handler: { promptType: LocalPromptType.Implement },
        cwd: launchRepository,
        effectiveModel: 'gpt-5-codex',
        input: { payload: { ...reviewedPlan(), runtime: answer.payload.runtime } },
      });
      expect(await runStore.getRun(RUN_ID)).toMatchObject({
        approvalOperationId: trigger.operationId,
        launchServiceId: LAUNCH_SERVICE_ID,
        services: [
          { id: LAUNCH_SERVICE_ID, path: launchRepository },
          { id: REQUIRED_SERVICE_ID, path: requiredRepository },
        ],
      });
      await reopened.finishTurn();
    },
  );

  it('refuses a reserved approval if its repository was unbound before recovery', async () => {
    const cli = await startCli();
    await reachPlanning(cli);
    const trigger = signedApproval();
    const rename = fs.rename;
    const interrupted = vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
      if (
        path.basename(String(target)) === 'metadata.data' &&
        JSON.parse(await fs.readFile(source, 'utf8')).approvalOperationId === trigger.operationId
      ) {
        throw new Error('Interrupted before saving approved Run settings');
      }
      await rename(source, target);
    });
    try {
      expect(await cli.startSignedIngress().deliver(trigger)).toBeUndefined();
    } finally {
      interrupted.mockRestore();
    }
    expect(cli.runRegistry.get(RUN_ID)?.canAcceptDurableInput).toBe(false);
    cli.workflows.close();

    const bindings = { seedRun: false, requiredServiceHasFolder: false };
    const reopened = await startCli(bindings);
    await reopened.workflows.sendUnstartedTurns();
    expect(await reopened.step()).toBe(CODING_PLAN_STEPS.PLANNER);
    expect(reopened.turns).toHaveLength(0);
    expect(reopened.notices().join('\n')).toContain(REQUIRED_SERVICE_ID);
    expect(reopened.runRegistry.get(RUN_ID)?.canAcceptDurableInput).toBe(true);
    expect(await runStore.getRun(RUN_ID)).toMatchObject({
      provider: 'claude',
      services: [{ id: LAUNCH_SERVICE_ID }],
    });

    bindings.requiredServiceHasFolder = true;
    const { deliver } = reopened.startSignedIngress();
    const refusal = { status: 'REJECTED', stage: 'EXECUTION', reason: 'EXECUTION_FAILED' };
    await expect(deliver(trigger)).resolves.toEqual(refusal);
    expect(reopened.turns).toHaveLength(0);

    await expect(deliver(signedApproval())).resolves.toMatchObject({ status: 'ACCEPTED' });
    expect(reopened.turns.map(({ handler }) => handler.promptType)).toEqual([
      LocalPromptType.Implement,
    ]);
    await reopened.finishTurn();
    await expect(deliver(trigger)).resolves.toEqual(refusal);
  });

  it('refuses a launch that is not about a task', async () => {
    const cli = await startCli();

    await expect(cli.launch(RunEntityReferenceEntityTypeEnum.DesignDoc)).rejects.toThrow();

    expect(cli.turns).toHaveLength(0);
  });
});
