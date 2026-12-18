import { requestAgentSessionServiceScopeTool } from '../service-scope-request/service-scope-tool';
import { z } from 'zod/v4';
import {
  LocalPromptType,
  SessionRole,
  type RunCreatePayloadTestAuthoring,
} from '@hey-hey/contracts/agent-bridge';
import { RequirementTestSetupChoice } from '@hey-hey/contracts/api/models';
import type { AgenticSession } from '../../session/types';
import {
  defaultAddUserMessage,
  type PromptTypeHandler,
  type PrepareResult,
  type ResolveAdditionalAllowedToolsArgs,
  type PromptTypeHandlerContext,
  type PromptTypeHandlerDeps,
  type UserLaunchablePromptTypeHandler,
} from '../prompt-type-handler';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';
import { offerTestSetupTool, recordTestSetupTool } from '../test-setup/test-setup';
import {
  CHECK_TEST_DRAFTS_TOOL_NAME,
  PROVE_TEST_SETUP_TOOL_NAME,
  buildTestAuthoringPrompt,
} from './prompt';
import {
  TestAuthoringContextReader,
  type InvolvedService,
  type TestAuthoringContext,
  type TestAuthoringScope,
} from './test-authoring-context';
import { checkTestDrafts, checkTestDraftsInput } from './test-drafts';

const proveSetupInput = z.strictObject({
  requestId: z.string().trim().min(1),
  testId: z.uuid(),
  testingServiceId: z.uuid().optional(),
  description: z.string().trim().min(1).optional(),
});

const setupInput = z.strictObject({
  serviceId: z.string().trim().min(1),
  editInstructions: z.string().trim().min(1),
});

export const runnerSetupHandler: PromptTypeHandler<z.infer<typeof setupInput>> = {
  id: 'setup_test_runner',
  sessionRole: SessionRole.Implementation,
  promptType: LocalPromptType.TestAuthoring,
  service: 'required',
  launchEntity: 'none',
  implementationReadiness: 'none',
  runnerKind: 'provider_session',
  providerSessionCountsForContext: false,
  reports: [],
  replaceProviderSystemPrompt: true,
  childConfig: {
    adapterId: 'test-runner-setup',
    mcpAllowedTools: [],
    builtinAllowedTools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
    submissionTools: 'none',
    codexSandboxMode: 'workspace-write',
    includePriorReports: false,
  },
  buildPrompt: ({ serviceId, editInstructions }) =>
    `Set up the project test runner only in the current repository (Service ${serviceId}). Make only the file changes requested below. Leave Test drafts and Service relationships to the authoring agent. Report changes and any remaining setup.
${editInstructions}`,
};

interface PreparedAuthoring {
  reader: TestAuthoringContextReader;
  context: TestAuthoringContext;
  /** Read once at the start; null when they could not be read. */
  services: InvolvedService[] | null;
}

const scopeOf = (run: AgenticSession): TestAuthoringScope => {
  const { organizationId, projectId } = run.contextMetadata;
  const entity = run.entity;
  if (!entity || entity.entityType !== 'TASK') {
    throw new Error('Test authoring starts on a Feature.');
  }
  return {
    runId: run.agentic_session_id,
    organizationId,
    projectId,
    featureId: entity.entityId,
  };
};

/**
 * Drafts Tests from one Feature's requirements and proposes them for review.
 * Its draft check reads the Feature and existing Tests fresh on every call.
 */
export class TestAuthoringHandler implements UserLaunchablePromptTypeHandler<RunCreatePayloadTestAuthoring> {
  public readonly id = 'test_authoring';
  public readonly sessionRole = SessionRole.Planning;
  public readonly promptType = LocalPromptType.TestAuthoring;
  public readonly service = 'optional';
  public readonly launchEntity = 'required';
  public readonly implementationReadiness = 'none';
  public readonly eligibleWorkItemTypeKeys = ['FEATURE', 'TEST'] as const;
  public readonly allowsEmptyUserMessage = true;
  public readonly runnerKind = 'provider_session' as const;
  public readonly providerSessionCountsForContext = true;
  public readonly reports = [];
  public readonly mcpToolUseCase = 'test_authoring' as const;
  /** Expected outcomes come from requirement wording, so the session gets no code or shell. */
  public readonly builtinTools: readonly string[] = [];
  public readonly addUserMessage = defaultAddUserMessage;

  private readonly updateTurns = new WeakMap<AgenticSession, AbortSignal>();
  private readonly updates = new WeakMap<AbortSignal, string>();
  private readonly prepared = new WeakMap<AbortSignal, PreparedAuthoring>();

  public readonly submissionTools: PassThroughSubmissionToolDeclaration[] = [
    {
      kind: 'pass_through',
      name: CHECK_TEST_DRAFTS_TOOL_NAME,
      description:
        "Check drafted Tests against this Feature's requirements and the Tests that already exist. Returns the problems to fix, or the exact proposals to submit in order.",
      inputSchema: z.toJSONSchema(checkTestDraftsInput),
      execute: async (ctx) => {
        const signal = ctx.run?.abortSignal;
        const prepared = signal && !signal.aborted ? this.prepared.get(signal) : undefined;
        if (!prepared) {
          throw new Error('Test drafts can only be checked in a prepared Test authoring session.');
        }
        const input = checkTestDraftsInput.parse(ctx.args);
        const { feature, existingTests } = await prepared.reader.read();
        const result = checkTestDrafts(feature, existingTests, input);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      },
    },
    offerTestSetupTool((run) => run.taskId, {
      lead: (serviceName) => `Nothing is recorded as testing ${serviceName} yet.`,
    }),
    {
      kind: 'pass_through',
      name: PROVE_TEST_SETUP_TOOL_NAME,
      description:
        'After the person answers a test setup card, run one approved leaf Test with that setup using the general Test runner. Supply the card requestId and the Test. When they asked for help, also supply the testing Service and how its tests run. Finish your turn without writing anything about the run.',
      inputSchema: z.toJSONSchema(proveSetupInput),
      execute: async ({ run, args }) => {
        if (!run?.requirementTestSetup) {
          throw new Error('Running a Test requires an active authoring Run.');
        }
        const input = proveSetupInput.parse(args);
        const selection = await run.requirementTestSetup.selection(input.requestId);
        if (!selection?.userId) {
          throw new Error('That card has no chosen setup to run.');
        }
        const { answer, services } = selection;
        const setup = answer.choice === RequirementTestSetupChoice.Existing ? answer : input;
        const testingService = services.find(({ id }) => id === setup.testingServiceId);
        if (!testingService || !setup.description) {
          throw new Error('Name the testing Service in this project and how its tests run.');
        }
        await run.admitTestSetupRun({
          requestId: input.requestId,
          userId: selection.userId,
          round: selection.round,
          testId: input.testId,
          guidance: `Use the tests in Service "${testingService.name}" (${testingService.id}): ${setup.description}`,
        });
        return {
          content: [{ type: 'text', text: 'The Test runs next. Finish your turn now.' }],
        };
      },
    },
    // A Try again on a setup proven in this session comes back to this agent.
    recordTestSetupTool,
    requestAgentSessionServiceScopeTool,
    {
      kind: 'pass_through',
      name: runnerSetupHandler.id,
      description:
        'Hand off runner setup only after the person explicitly requests file edits in the chosen testing Service. Supply their edit instructions.',
      inputSchema: z.toJSONSchema(setupInput),
      execute: async ({ run, args }) => {
        const signal = run?.abortSignal;
        if (!run || !signal || signal.aborted) {
          throw new Error('Runner setup requires an active authoring turn.');
        }
        const payload = setupInput.parse(args);
        const { serviceId } = payload;
        const session = run.session;
        const service = session.services.find(({ id }) => id === serviceId);
        if (!service) {
          throw new Error('Runner setup requires approved access to the chosen Service.');
        }

        // Resolve the admitted place even when the testing Service is not the launch Service.
        const worktree = session.worktreeState?.[serviceId];
        const parentSession = {
          ...session,
          services: [service],
          launchServiceId: serviceId,
        };
        if (session.servicePlaceChoices) {
          parentSession.servicePlaceChoices = session.servicePlaceChoices.filter(
            (choice) => choice.serviceId === serviceId,
          );
        }
        if (worktree) {
          parentSession.worktreeState = { [serviceId]: worktree };
        } else {
          delete parentSession.worktreeState;
        }
        delete parentSession.scope;
        const result = await run.childAgentLauncher.launchRegistered(runnerSetupHandler.id, {
          parentSession,
          payload,
          signal,
        });
        if (!result.assistantCompleted) {
          throw new Error('Runner setup interrupted. Check for partial changes before retrying.');
        }
        return {
          content: [
            {
              type: 'text',
              text:
                result.outputText ||
                'No setup report returned. Verify runner setup before recording it.',
            },
          ],
        };
      },
    },
  ];

  public resolveAdditionalAllowedTools({
    session,
  }: Pick<
    ResolveAdditionalAllowedToolsArgs<RunCreatePayloadTestAuthoring>,
    'session'
  >): readonly string[] {
    const turn = this.updateTurns.get(session);
    return turn && !turn.aborted ? ['edit_work_item'] : [];
  }

  public async prepare(
    run: AgenticSession,
    payload: RunCreatePayloadTestAuthoring,
    deps: PromptTypeHandlerDeps,
    ctx?: PromptTypeHandlerContext,
  ): Promise<PrepareResult<RunCreatePayloadTestAuthoring>> {
    try {
      const signal = ctx?.abortSignal?.();
      if (!signal) {
        throw new Error('Test authoring requires an active Turn.');
      }
      const reader = new TestAuthoringContextReader(scopeOf(run), deps);
      const target = await reader.readTarget();
      if (target.isTestSuite === false) {
        const sections = target.sections?.map(({ key, materializedMarkdown }) => ({
          key,
          content: materializedMarkdown,
        }));
        this.updateTurns.set(run, signal);
        this.updates.set(
          signal,
          [
            'Review and update this single existing Test. Read the current content of the items it checks, compare with its steps and expected outcome, and propose the smallest necessary edit with edit_work_item. Keep its identity and checked items unless the evidence calls for a change. Follow project authoring guidance.',
            JSON.stringify({
              id: target.id,
              name: target.name,
              sections,
              reviewedChanges: payload.userMessage,
            }),
          ].join('\n'),
        );
        return { payload };
      }
      const context = await reader.read(target);
      const services = await reader.readInvolvedServices(context.feature);
      signal.throwIfAborted();
      this.prepared.set(signal, { reader, context, services });
      deps.logger.debug('test_authoring.prepared', {
        runId: run.agentic_session_id,
        featureId: context.feature.id,
        requirementCount: context.feature.requirements.length,
        existingTestCount: context.existingTests.length,
        unreadableTestCount: context.unreadableTests.length,
        involvedServiceCount: services?.length ?? null,
      });
      return { payload };
    } catch (error) {
      deps.logger.error('test_authoring.prepare.failed', {
        runId: run.agentic_session_id,
        featureId: run.entity?.entityId,
        reason: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  public buildPrompt(
    _payload: RunCreatePayloadTestAuthoring,
    ctx?: PromptTypeHandlerContext,
  ): string {
    const signal = ctx?.abortSignal?.();
    const update = signal && !signal.aborted ? this.updates.get(signal) : undefined;
    if (update) {
      return update;
    }
    const prepared = signal && !signal.aborted ? this.prepared.get(signal) : undefined;
    if (!prepared) {
      throw new Error('The Test authoring prompt needs a prepared Feature.');
    }
    return buildTestAuthoringPrompt(prepared.context, prepared.services);
  }

  public buildStartingMessage(): string {
    return 'Reading the Feature’s requirements and existing Tests…';
  }
}
