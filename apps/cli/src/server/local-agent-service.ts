import { version as cliVersion } from '../../package.json';
import type { InputAdmissionLifecycle } from './input-admission/admission-lifecycle';
import type { OperationTimelineRegistry } from './input-admission/operation-timeline';
import { WorkspaceSkillsReadHandler } from './workspace-skills-read-handler';
import type {
  CliReadWorkspaceSkillsListEnvelopeBody,
  CliReadResponseDto,
} from '@hey-hey/contracts/agent-bridge';
import {
  routeConversationWorkflowInput,
  type ConversationWorkflowInput,
  type ConversationWorkflowInputConsumer,
  type ConversationWorkflowInputRouting,
  type ConversationWorkflowRuntime,
  type CreateConversationWorkflowInput,
  type CreateConversationWorkflowResult,
} from '../conversation-workflow';
import type { PromptTypeRegistry } from '../agents/prompt-type-registry';
import type { RepoMappingStore } from '../repo/index';
import type { RunRegistry } from '../run/run-registry';
import type { RunStore } from '../run-store/run-store';
import type {
  LocalCreateRunRequest,
  LocalCreateRunResponse,
  MonitorRunEnsuredResponse,
  LocalRunPromptRequest,
  LocalSubmitPromptResponse,
  SendMessageOptions,
  CliReadProjectSessionCostsListEnvelopeBody,
  CliReadProjectSessionCostsResult,
  CliReadRunContextUsageResult,
} from '../shared/agent-bridge-contract/contract';
import type {
  CliReadProviderUsageResult,
  CliReadRuntimeModelCatalogResult,
} from '@hey-hey/contracts/agent-bridge';
import { ServicePlacesReader } from './service-places-reader';
import type {
  CliReadServicePlacesEntry,
  CliReadWorkspaceServicePlacesListEnvelopeBody,
} from '@hey-hey/contracts/agent-bridge';
import { readRuntimeModelCatalogResult } from './model-catalog/runtime-model-catalog-result';
import type { CatalogAvailability } from './runtime-capability-catalog';
import type { ServerLogger } from './logger';
import {
  MonitorRunIdentityService,
  type EnsureRunForMonitorInput,
} from './services/monitor-run-identity.service';
import {
  MessageService,
  type MessagesGetMessageApiClient,
  type WorkflowsPromptTypeApiClient,
} from './services/message.service';
import { RunCreationCoordinator } from './services/run-creation-coordinator';
import { RunService } from './services/run.service';
import { ProjectSessionCostsService } from './services/project-session-costs.service';
import type { CcusageSessionJsonReader } from './services/session-cost-adapter';
import {
  SessionCostAdapter,
  unavailableProviderSessionCost,
} from './services/session-cost-adapter';
import type { SessionRunnerFacade } from './runtime/providers/select';
import type { Run } from '../run/run';
import type { AgentSkillCatalog } from '../agents/providers/agent-skills';
import { SubagentRunner } from '../run/runners/subagent-runner';
import { resolveAgentProviderId } from '../agents/providers/provider-config';
import type { AgenticSession } from '../session/types';
import { listModels } from '../shared/runtime/components/AgentSession/capabilityCatalog';
import { AgentSessionRunnerError } from '../agents/providers/session-runner';
import type {
  WorkflowDispatchIdentity,
  WorkflowDispatchVerdict,
} from './services/workflow-dispatch-verdict';
import type { AdmittedHostAction } from './controller-authorization/types';
import { ProjectModeBundleMaterializer } from '../agents/project-mode';
import type { RunTabs } from '../browser/run-tabs';
import type { StagedBrowserTabReference } from '@hey-hey/contracts/agent-bridge';
import { RunAttachmentStore } from './run-attachment-store';
import { AntigravityUsagePoller } from '../provider-usage/antigravity-usage';
import { ProviderUsageStore } from '../provider-usage/provider-usage-store';
import { providers } from '../provider-usage/provider-usage';
import { readClaudeUsage } from '../provider-usage/claude-usage';
import { requestClaudeUsageByControl } from '../agents/providers/claude/session-runner-claude';

export interface LocalAgentServiceDependencies {
  invocationConfigPath?: string;
  runStore: RunStore;
  repoStore: RepoMappingStore;
  runRegistry: RunRegistry;
  promptTypeRegistry: PromptTypeRegistry;
  logger: ServerLogger;
  workflowsApi: WorkflowsPromptTypeApiClient;
  messagesApi: MessagesGetMessageApiClient;
  apiBaseUrl: string;
  fetchImpl?: typeof fetch;
  readCcusageSessionJson?: CcusageSessionJsonReader;
  sessionRunnerFacade?: SessionRunnerFacade;
  projectModeBundleMaterializer?: ProjectModeBundleMaterializer;
  operationTimeline?: OperationTimelineRegistry;
  capabilityCatalog: CatalogAvailability;
  stagedBrowserTabs?: Pick<RunTabs, 'adoptStaged'>;
}

/** Owns the internal Run, message, and monitor services. */
export class LocalAgentService {
  private inputAdmissionLifecycle: InputAdmissionLifecycle | null = null;
  private conversationWorkflows: ConversationWorkflowRuntime | null = null;
  public bindConversationWorkflows(workflows: ConversationWorkflowRuntime): void {
    this.conversationWorkflows = workflows;
    this.runService.bindConversationWorkflows(workflows);
  }
  public bindInputAdmission(owner: InputAdmissionLifecycle): void {
    if (this.inputAdmissionLifecycle) throw new Error('Input admission is already bound.');
    this.inputAdmissionLifecycle = owner;
  }
  public get inputAdmission(): InputAdmissionLifecycle {
    if (!this.inputAdmissionLifecycle) throw new Error('Input admission is not ready.');
    return this.inputAdmissionLifecycle;
  }
  public materializeAdmittedRun(input: LocalCreateRunRequest): Promise<LocalCreateRunResponse> {
    return this.runCreationCoordinator.createRunFromTrigger({ ...input, triggersAgent: false });
  }
  public adoptStagedBrowserTab(
    runId: string,
    projectId: string,
    reference: StagedBrowserTabReference | null,
  ): Promise<void> {
    return this.runCreationCoordinator.adoptStagedBrowserTab(runId, projectId, reference);
  }

  private readonly workspaceSkills: WorkspaceSkillsReadHandler;
  private readonly servicePlaces: ServicePlacesReader;
  private readonly runService: RunService;
  private readonly messageService: MessageService;
  private readonly runCreationCoordinator: RunCreationCoordinator;
  private readonly monitorRunIdentityService: MonitorRunIdentityService;
  private readonly projectSessionCostsService: ProjectSessionCostsService;
  private readonly providerUsageStore: ProviderUsageStore;
  private readonly antigravityUsage: AntigravityUsagePoller;
  private readonly sessionCostAdapter: SessionCostAdapter;
  private readonly sessionRunnerFacade: SessionRunnerFacade | undefined;
  private readonly logger: ServerLogger;
  private readonly capabilityCatalog: CatalogAvailability;

  public constructor(dependencies: LocalAgentServiceDependencies) {
    const logger = dependencies.logger;
    this.capabilityCatalog = dependencies.capabilityCatalog;
    this.workspaceSkills = new WorkspaceSkillsReadHandler(dependencies.repoStore, logger);
    this.servicePlaces = new ServicePlacesReader(dependencies.repoStore, logger);
    this.logger = logger;
    this.sessionRunnerFacade = dependencies.sessionRunnerFacade;
    this.runService = new RunService({
      ...(dependencies.invocationConfigPath
        ? { invocationConfigPath: dependencies.invocationConfigPath }
        : {}),
      runStore: dependencies.runStore,
      repoStore: dependencies.repoStore,
      runRegistry: dependencies.runRegistry,
      promptTypeRegistry: dependencies.promptTypeRegistry,
      logger,
      ...(dependencies.readCcusageSessionJson
        ? { readCcusageSessionJson: dependencies.readCcusageSessionJson }
        : {}),
    });
    this.projectSessionCostsService = new ProjectSessionCostsService({
      runStore: dependencies.runStore,
      logger: logger.child({ component: 'project-session-costs' }),
      ...(dependencies.readCcusageSessionJson
        ? { readCcusageSessionJson: dependencies.readCcusageSessionJson }
        : {}),
    });
    this.providerUsageStore = new ProviderUsageStore(
      dependencies.runStore.getDataDirectory(),
      logger.child({ component: 'provider-usage' }),
    );
    this.antigravityUsage = new AntigravityUsagePoller(
      this.providerUsageStore,
      logger.child({ component: 'provider-usage' }),
      this.capabilityCatalog,
    );
    this.sessionCostAdapter = new SessionCostAdapter(dependencies.readCcusageSessionJson);
    this.messageService = new MessageService({
      logger,
      runService: this.runService,
      runRegistry: dependencies.runRegistry,
      promptTypeRegistry: dependencies.promptTypeRegistry,
      workflowsApi: dependencies.workflowsApi,
      messagesApi: dependencies.messagesApi,
      ...(dependencies.operationTimeline
        ? { operationTimeline: dependencies.operationTimeline }
        : {}),
    });
    this.runCreationCoordinator = new RunCreationCoordinator(
      {
        runService: this.runService,
        messageService: this.messageService,
        runRegistry: dependencies.runRegistry,
        promptTypeRegistry: dependencies.promptTypeRegistry,
        logger,
        projectModeBundleMaterializer:
          dependencies.projectModeBundleMaterializer ?? new ProjectModeBundleMaterializer(),
        ...(dependencies.stagedBrowserTabs
          ? { stagedBrowserTabs: dependencies.stagedBrowserTabs }
          : {}),
      },
      new RunAttachmentStore(dependencies.runStore.getDataDirectory()),
    );
    this.monitorRunIdentityService = new MonitorRunIdentityService({
      runStore: dependencies.runStore,
      runCreationCoordinator: this.runCreationCoordinator,
      logger,
      apiBaseUrl: dependencies.apiBaseUrl,
      ...(dependencies.fetchImpl ? { fetchImpl: dependencies.fetchImpl } : {}),
    });
  }

  public createRun(input: LocalCreateRunRequest): Promise<LocalCreateRunResponse> {
    return this.runCreationCoordinator.createRun(input);
  }

  public createRunFromTrigger(
    capability: AdmittedHostAction,
    input: LocalCreateRunRequest,
  ): Promise<LocalCreateRunResponse> {
    this.assertCapability(capability, 'CONVERSATION_TRIGGER');
    return this.runCreationCoordinator.createRunFromTrigger(input);
  }

  /** Creates the CLI workflow a verified start names, once its Run is bound. */
  public createConversationWorkflow(
    capability: AdmittedHostAction,
    input: CreateConversationWorkflowInput,
  ): Promise<CreateConversationWorkflowResult> {
    this.assertCapability(capability, 'CONVERSATION_TRIGGER');
    if (!this.conversationWorkflows) {
      throw new Error('Conversation workflows are not ready.');
    }

    return this.conversationWorkflows.create(input);
  }

  /** Gives an accepted user input to the workflow bound to its conversation. */
  public routeConversationWorkflowInput(
    capability: AdmittedHostAction,
    input: ConversationWorkflowInput,
  ): Promise<ConversationWorkflowInputRouting> {
    this.assertCapability(capability, 'CONVERSATION_TRIGGER');
    if (!this.conversationWorkflows) {
      throw new Error('Conversation workflows are not ready.');
    }

    return routeConversationWorkflowInput(this.conversationWorkflows, input, this.logger);
  }

  /**
   * Evidence that this session's workflow already applied an input, for a re-signed
   * retry whose original authority expired. It reads only; nothing is delivered.
   */
  public findConsumedWorkflowInput(
    conversationId: string,
    agentSessionId: string,
    inputId: string,
  ): ConversationWorkflowInputConsumer | null {
    return (
      this.conversationWorkflows?.findConsumer(conversationId, agentSessionId, inputId) ?? null
    );
  }

  public stopRun(runId: string): Promise<void> {
    return this.runService.stopRun(runId);
  }

  public compactRun(capability: AdmittedHostAction, runId: string): Promise<void> {
    this.assertCapability(capability, 'CONVERSATION_CONTROL_COMPACT_RUN');
    return this.runService.compactRun(runId);
  }

  public sendMessage(
    capability: AdmittedHostAction,
    runId: string,
    input: LocalRunPromptRequest,
    options?: SendMessageOptions,
  ): Promise<LocalSubmitPromptResponse> {
    this.assertCapability(capability, 'CONVERSATION_TRIGGER');
    return this.messageService.sendMessage(runId, input, options);
  }

  /**
   * Delivers one recorded scripted message to an inert evaluation Run through
   * the Run's ordinary follow-up path, then waits for its Turn to settle.
   */
  public sendScriptedInertMessage(
    runId: string,
    input: LocalRunPromptRequest,
    authorization: { index: number; text: string },
  ): Promise<void> {
    return this.messageService.sendScriptedInertMessage(runId, input, authorization);
  }

  /** Local lifecycle continuations that do not originate from a browser request. */
  public sendSystemMessage(
    runId: string,
    input: LocalRunPromptRequest,
    options?: SendMessageOptions,
  ): Promise<LocalSubmitPromptResponse> {
    return this.messageService.sendMessage(runId, input, options);
  }

  private assertCapability(
    capability: AdmittedHostAction,
    expectedAction: AdmittedHostAction['actionType'],
  ): void {
    if (capability.actionType !== expectedAction) {
      throw new Error(`Host action capability does not admit ${expectedAction}.`);
    }
  }

  public readWorkflowVerdict(identity: WorkflowDispatchIdentity): Promise<WorkflowDispatchVerdict> {
    return this.messageService.readWorkflowVerdict(identity);
  }

  public readAssistantMessage(input: {
    organizationId: string;
    projectId: string;
    conversationId: string;
    messageId: string;
  }): Promise<{ messageId: string; content: string } | null> {
    return this.messageService.readAssistantMessage(input);
  }

  public readCompletedTurnMessage(input: {
    organizationId: string;
    projectId: string;
    conversationId: string;
    messageId: string;
  }): Promise<{ messageId: string; content: string } | null> {
    return this.messageService.readCompletedTurnMessage(input);
  }

  public readUserMessage(input: {
    organizationId: string;
    projectId: string;
    conversationId: string;
    messageId: string;
  }): Promise<{ messageId: string; content: string } | null> {
    return this.messageService.readUserMessage(input);
  }

  public listProjectSessionCosts(
    input: CliReadProjectSessionCostsListEnvelopeBody,
    organizationId: string,
  ): Promise<CliReadProjectSessionCostsResult> {
    return this.projectSessionCostsService.list(input, organizationId);
  }

  /** Retries every provider that is not ready, so a fixed provider shows up without a restart. */
  public async readRuntimeModelCatalog(): Promise<CliReadRuntimeModelCatalogResult> {
    await this.capabilityCatalog.refresh();
    return readRuntimeModelCatalogResult(this.logger);
  }

  public async readProviderUsage(): Promise<CliReadProviderUsageResult> {
    this.logger.debug('local.service.provider_usage.read_started', {
      providerCount: providers.length,
    });
    const facade = this.sessionRunnerFacade;
    const claudeLogger = this.logger.child({ component: 'provider-usage' });
    // A signed-out agy can wait a minute for login, so the read never waits on it; the next read sees the result.
    void this.antigravityUsage.refresh();
    const [claude, stored] = await Promise.all([
      readClaudeUsage(
        (signal) =>
          facade
            ? facade.readClaudeUsage(signal)
            : requestClaudeUsageByControl(signal, claudeLogger),
        claudeLogger,
      ),
      this.providerUsageStore.readAll(),
    ]);
    const readings = [claude, ...stored];
    const result = {
      providers: readings.map((reading) =>
        reading.status === 'storage_failure'
          ? {
              provider: reading.provider,
              status: 'error' as const,
              observedAt: null,
              fiveHour: null,
              weekly: null,
            }
          : { ...reading.usage, status: reading.status },
      ),
    } satisfies CliReadProviderUsageResult;
    this.logger.debug('local.service.provider_usage.read_completed', {
      providerCount: result.providers.length,
      reportedCount: result.providers.filter((reading) => reading.status === 'reported').length,
      unreportedCount: result.providers.filter((reading) => reading.status === 'unreported').length,
      errorCount: result.providers.filter((reading) => reading.status === 'error').length,
    });
    return result;
  }

  public async readRunContextUsage(
    run: Run,
    providerSessionId?: string,
    requestId?: string,
  ): Promise<CliReadRunContextUsageResult> {
    const history = run.session.provider_session_history ?? [];
    const resolvedProviderSessionId = providerSessionId ?? run.contextProviderSessionId();
    const member = history.find((entry) => entry.providerSessionId === resolvedProviderSessionId);
    const provider = member?.provider ?? run.session.provider;
    const selection = {
      requestId,
      runId: run.runId,
      requestedProviderSessionId: providerSessionId ?? null,
      resolvedProviderSessionId: resolvedProviderSessionId ?? null,
      currentProviderSessionId: run.session.provider_session_id ?? null,
      historyLength: history.length,
      hasLiveRunner: Boolean(run.runner),
      provider,
    };
    if (!resolvedProviderSessionId) {
      this.logger.warn('local.service.context_usage.provider_session_missing', selection);
      throw new Error('The persisted Run has no provider session for context usage.');
    }
    if (resolvedProviderSessionId !== run.session.provider_session_id && !member) {
      this.logger.warn('local.service.context_usage.provider_session_rejected', selection);
      throw new Error('The selected provider session does not belong to the persisted Run.');
    }

    this.logger.info('local.service.context_usage.read_started', selection);
    const [contextData, cost] = await Promise.all([
      this.readSelectedContext(run, provider, resolvedProviderSessionId, requestId),
      this.readSelectedCost(provider, resolvedProviderSessionId),
    ]);
    return { runId: run.runId, providerSessionId: resolvedProviderSessionId, contextData, cost };
  }

  private async readSelectedContext(
    run: Run,
    provider: string,
    providerSessionId: string,
    requestId?: string,
  ): Promise<CliReadRunContextUsageResult['contextData']> {
    const startedAt = Date.now();
    const fields = {
      requestId,
      runId: run.runId,
      providerSessionId,
      provider,
      cliVersion,
    };
    const turn = run.activeTurn;
    const child =
      turn?.subagentProviderSessionId === providerSessionId && turn.runner instanceof SubagentRunner
        ? turn.runner.contextReader(provider)
        : null;
    const runner = provider === run.session.provider && !child ? run.runner : null;
    const session = { ...run.session, provider };
    let path = child || runner ? 'live' : 'resume';
    this.logger.info('local.service.context_usage.context_started', { ...fields, path });
    try {
      try {
        const live = child
          ? await child(providerSessionId)
          : await runner?.getContextUsage(providerSessionId);
        if (!live) {
          path = 'resume';
        }
        const contextData =
          live ?? (await this.readContextByResume(session, providerSessionId, fields));
        this.logger.info('local.service.context_usage.context_succeeded', {
          ...fields,
          path,
          durationMs: Date.now() - startedAt,
        });
        return contextData;
      } catch (error) {
        const fallback =
          error instanceof AgentSessionRunnerError && error.code === 'NO_ACTIVE_SESSION';
        this.logger.info('local.service.context_usage.context_attempt_failed', {
          ...fields,
          path,
          willFallBackToResume: fallback,
          ...describeError(error),
        });
        if (!fallback) {
          throw error;
        }
        path = 'resume_fallback';
        this.logger.info('local.service.context_usage.context_resume_fallback', {
          ...fields,
          errorCode: error.code,
        });
        const contextData = await this.readContextByResume(session, providerSessionId, fields);
        this.logger.info('local.service.context_usage.context_succeeded', {
          ...fields,
          path,
          durationMs: Date.now() - startedAt,
        });
        return contextData;
      }
    } catch (error) {
      this.logger.warn('local.service.context_usage.context_failed', {
        ...fields,
        path,
        durationMs: Date.now() - startedAt,
        ...describeError(error),
      });
      throw error;
    } finally {
      this.logger.debug('local.service.context_usage.context_finished', {
        durationMs: Date.now() - startedAt,
      });
    }
  }

  private readContextByResume(
    session: AgenticSession,
    providerSessionId: string,
    fields: Record<string, unknown>,
  ) {
    this.logger.info('local.service.context_usage.context_resume_started', fields);
    return this.requireSessionRunnerFacade().readContextUsageByResume(session, providerSessionId);
  }

  private async readSelectedCost(
    provider: string,
    providerSessionId: string,
  ): Promise<CliReadRunContextUsageResult['cost']> {
    const startedAt = Date.now();
    this.logger.debug('local.service.context_usage.cost_started');
    try {
      const cost = await this.sessionCostAdapter.read({
        providerId: resolveAgentProviderId(provider),
        providerSessionId,
        logger: this.logger,
      });
      this.logger.debug('local.service.context_usage.cost_completed', { state: cost.state });
      return cost;
    } catch (error) {
      this.logger.warn('local.service.context_usage.cost_failed', {
        providerSessionId,
        ...describeError(error),
      });
      return unavailableProviderSessionCost(
        'adapter_error',
        'The session cost adapter failed while reading the selected provider session.',
      );
    } finally {
      this.logger.debug('local.service.context_usage.cost_finished', {
        durationMs: Date.now() - startedAt,
      });
    }
  }

  public readServicePlaces(
    body: CliReadWorkspaceServicePlacesListEnvelopeBody,
  ): Promise<CliReadServicePlacesEntry[]> {
    return this.servicePlaces.read(body);
  }

  public listWorkspaceSkills(
    body: CliReadWorkspaceSkillsListEnvelopeBody,
    userId: string,
  ): Promise<CliReadResponseDto> {
    return this.workspaceSkills.read(body, userId);
  }

  public listRunSkills(run: Run): Promise<AgentSkillCatalog> {
    return this.requireSessionRunnerFacade().listSkills(run);
  }

  /**
   * Proves the provider accepts a resume of this Run's persisted provider
   * session, in a throwaway process with no prompt, so no Turn runs and the
   * transcript is unchanged.
   */
  public async resumeProviderSessionWithoutPrompt(session: AgenticSession): Promise<void> {
    await this.requireSessionRunnerFacade().readContextUsageByResume(session);
  }

  /** Resolves once this computer's provider catalog has finished loading, so it can be validated against. */
  public async waitForCapabilityCatalog(): Promise<void> {
    await this.capabilityCatalog.settled();
  }

  /** Whether this computer's provider catalog reports at least one launchable model. */
  public async isProviderAvailable(provider: string): Promise<boolean> {
    await this.capabilityCatalog.settled();
    return listModels(resolveAgentProviderId(provider)).length > 0;
  }

  private requireSessionRunnerFacade(): SessionRunnerFacade {
    if (!this.sessionRunnerFacade) {
      throw new Error('Resume-based context usage is unavailable.');
    }
    return this.sessionRunnerFacade;
  }

  public ensureRunForMonitor(input: EnsureRunForMonitorInput): Promise<MonitorRunEnsuredResponse> {
    return this.monitorRunIdentityService.ensureRunForMonitor(input);
  }
}

// Log fields that name why a Context read step failed.
function describeError(error: unknown) {
  return {
    errorName: error instanceof Error ? error.name : typeof error,
    errorMessage: error instanceof Error ? error.message : String(error),
    errorCode: error instanceof AgentSessionRunnerError ? error.code : undefined,
  };
}
