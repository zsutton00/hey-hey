import { z } from 'zod/v4';
import {
  LocalPromptType,
  SessionRole,
  type RunCreatePayloadTestAuthoring,
} from '@hey-hey/contracts/agent-bridge';
import type { AgenticSession } from '../../session/types';
import {
  defaultAddUserMessage,
  type PrepareResult,
  type PromptTypeHandlerContext,
  type PromptTypeHandlerDeps,
  type UserLaunchablePromptTypeHandler,
} from '../prompt-type-handler';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';
import { CHECK_TEST_DRAFTS_TOOL_NAME, buildTestAuthoringPrompt } from './prompt';
import {
  TestAuthoringContextReader,
  type TestAuthoringContext,
  type TestAuthoringScope,
} from './test-authoring-context';
import { checkTestDrafts, checkTestDraftsInput } from './test-drafts';

interface PreparedAuthoring {
  reader: TestAuthoringContextReader;
  context: TestAuthoringContext;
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
  public readonly eligibleWorkItemTypeKeys = ['FEATURE'] as const;
  public readonly allowsEmptyUserMessage = true;
  public readonly runnerKind = 'provider_session' as const;
  public readonly providerSessionCountsForContext = true;
  public readonly reports = [];
  public readonly mcpToolUseCase = 'test_authoring' as const;
  /** Expected outcomes come from requirement wording, so the session gets no code or shell. */
  public readonly builtinTools: readonly string[] = [];
  public readonly addUserMessage = defaultAddUserMessage;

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
  ];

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
      const context = await reader.read();
      signal.throwIfAborted();
      this.prepared.set(signal, { reader, context });
      deps.logger.debug('test_authoring.prepared', {
        runId: run.agentic_session_id,
        featureId: context.feature.id,
        requirementCount: context.feature.requirements.length,
        existingTestCount: context.existingTests.length,
        unreadableTestCount: context.unreadableTests.length,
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
    const prepared = signal && !signal.aborted ? this.prepared.get(signal) : undefined;
    if (!prepared) {
      throw new Error('The Test authoring prompt needs a prepared Feature.');
    }
    return buildTestAuthoringPrompt(prepared.context);
  }

  public buildStartingMessage(): string {
    return 'Reading the Feature’s requirements and existing Tests…';
  }
}
