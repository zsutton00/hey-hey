import { EntityConversationHandler } from './entity-conversation/entity-conversation.handler';
import { ExternalRecordAgentHandler } from './external-record-agent/external-record-agent.handler';
import type { RunStore } from '../run-store/run-store';
import path from 'node:path';
import { resolveJevLogsDir } from '../session/paths';
import type { OAuthClient } from '../auth';
import type { ServerLogger } from '../server/logger';
import type { TaskMonitorManagedTurnRuntime } from '../server/task-monitor-managed-turn-runtime';
import { PromptTypeRegistry } from './prompt-type-registry';
import { CreateReportProxy } from './submission-tools/create-report-proxy';
import { CreateReportTool } from './submission-tools/create-report-tool';
import { suggestFeatureVerificationTool } from './submission-tools/suggest-feature-verification-tool';
import { RunSubagentsTool } from './submission-tools/run-subagents-tool';
import type { SubmissionToolDeclaration } from './submission-tools/types';
import { ReportEmissionEvents } from './submission-tools/report-emission-events';
import { SubmissionToolRegistry } from './submission-tools/registry';
import { SubmissionToolAuth } from './submission-tools/submission-tool-auth';
import { TaskMonitorDecisionStore } from './task-monitor/task-monitor-decision-store';
import { TaskMonitorEventTool } from './task-monitor/monitor-event-tool';
import { SessionMonitorEvaluationStore } from './session-monitor';
import { EntityContextLoader } from './entity-context/entity-context-loader';
import { AgentStartupPromptInput } from '../commands/agent-startup-prompt-input';
import { PlanSubmissionAdmissionClient } from './plan-shaping/plan-submission-admission.client';
import { raiseUncertaintyTool } from './submission-tools/raise-uncertainty-tool';
import { createJevClient, type JevClient } from '../jev/client';
import type { DecisionModel } from './context-trimming/context-trimmer';
import type { KeyPairStore } from '../credentials';
import { RunAttachmentStore } from '../server/run-attachment-store';
import { TestRunMedia } from './test-runner/test-run-media';

export interface AgentApplicationRuntimeDependencies {
  runStore?: RunStore;
  oauthClient: OAuthClient;
  /** Names the computer that keeps a Test run's video and screenshots. */
  keyPairStore: Pick<KeyPairStore, 'loadCurrentMachineId'>;
  /** How a person signs this CLI in again, for its profile and environment. */
  signInInstruction: string;
  apiBaseUrl: string;
  logger: ServerLogger;
  taskMonitorManagedTurnRuntime: TaskMonitorManagedTurnRuntime;
  /** The Jev switch, read on every Project Assistant prepare; backed by the machine options file. */
  isJevEnabled: () => Promise<boolean>;
  fetchImpl?: typeof fetch;
}

/** `HEYHEY_RUN_SUBAGENTS`: `on` enables Project Assistant research subagents; unset or `off` disables them. */
const readRunSubagentsSwitch = (): boolean => {
  const value = process.env['HEYHEY_RUN_SUBAGENTS'];
  if (value === 'on') return true;
  if (value === undefined || value === 'off') return false;
  throw new Error(`HEYHEY_RUN_SUBAGENTS must be 'on' or 'off', got '${value}'.`);
};

/** Owns prompt handlers, submission tools, and their shared agent-side state. */
export class AgentApplicationRuntime {
  public readonly jevClient: JevClient | undefined;
  public readonly decisionModel: DecisionModel | undefined;
  public readonly isDecisionModelEnabled: () => Promise<boolean>;
  public readonly auth: SubmissionToolAuth;
  public readonly reportEmissionEvents = new ReportEmissionEvents();
  public readonly submissionToolRegistry = new SubmissionToolRegistry();
  /**
   * Bound to the subagent fan-out by the Run runtime, which owns the child launcher.
   * `null` unless `HEYHEY_RUN_SUBAGENTS=on`, read once at startup.
   */
  public readonly runSubagentsTool: RunSubagentsTool | null;
  public readonly taskMonitorDecisionStore: TaskMonitorDecisionStore;
  /** The monitor agent's one tool; bound to the Task Monitor machine by the local server. */
  public readonly taskMonitorEventTool: TaskMonitorEventTool;
  public readonly sessionMonitorEvaluationStore: SessionMonitorEvaluationStore;
  public readonly promptTypeRegistry: PromptTypeRegistry;
  public readonly entityContextLoader: EntityContextLoader;
  public readonly startupPromptInput: AgentStartupPromptInput;
  public readonly baseSubmissionTools: readonly SubmissionToolDeclaration[];

  public readonly createReportProxy: CreateReportProxy;

  public constructor(dependencies: AgentApplicationRuntimeDependencies) {
    this.jevClient = createJevClient(process.env, dependencies.logger.child({ component: 'jev' }));
    this.decisionModel = this.jevClient;
    this.isDecisionModelEnabled = dependencies.isJevEnabled;
    const fetchImpl = dependencies.fetchImpl ?? fetch;
    this.runSubagentsTool = readRunSubagentsSwitch() ? new RunSubagentsTool() : null;
    this.auth = new SubmissionToolAuth(dependencies.oauthClient, dependencies.signInInstruction);
    this.taskMonitorDecisionStore = new TaskMonitorDecisionStore(
      dependencies.logger.child({ component: 'task-monitor.decision-store' }),
      dependencies.taskMonitorManagedTurnRuntime,
    );
    this.taskMonitorEventTool = new TaskMonitorEventTool(
      this.taskMonitorDecisionStore,
      dependencies.logger.child({ component: 'task-monitor.event-tool' }),
    );
    this.sessionMonitorEvaluationStore = new SessionMonitorEvaluationStore(
      dependencies.logger.child({ component: 'session-monitor.evaluation-store' }),
    );
    this.createReportProxy = new CreateReportProxy({
      ...(dependencies.runStore ? { runStore: dependencies.runStore } : {}),
      auth: this.auth,
      apiBaseUrl: dependencies.apiBaseUrl,
      fetchImpl,
      reportEmissionEvents: this.reportEmissionEvents,
      logger: dependencies.logger.child({ component: 'create-report-proxy' }),
    });
    this.entityContextLoader = new EntityContextLoader({
      auth: this.auth,
      apiBaseUrl: dependencies.apiBaseUrl,
      logger: dependencies.logger.child({ component: 'entity-context' }),
    });
    this.startupPromptInput = new AgentStartupPromptInput({
      auth: this.auth,
      apiBaseUrl: dependencies.apiBaseUrl,
      logger: dependencies.logger.child({ component: 'startup-prompt-input' }),
      entityContextLoader: this.entityContextLoader,
    });
    const jevLogsDir = resolveJevLogsDir();
    const entityConversation = new EntityConversationHandler({
      auth: this.auth,
      apiBaseUrl: dependencies.apiBaseUrl,
      fetchImpl,
      logger: dependencies.logger.child({ component: 'entity-conversation' }),
    });
    this.promptTypeRegistry = new PromptTypeRegistry({
      entityConversation,
      externalRecordAgent: new ExternalRecordAgentHandler(
        entityConversation.workflowAboutReader,
        entityConversation.submissionTools,
      ),
      createReportProxy: this.createReportProxy,
      runSubagentsTool: this.runSubagentsTool,
      taskMonitor: {
        eventTool: this.taskMonitorEventTool,
        decisionStore: this.taskMonitorDecisionStore,
      },
      ...(this.jevClient
        ? {
            parentRequirements: {
              jevClient: this.jevClient,
              entityContextLoader: this.entityContextLoader,
              attemptLogDir: jevLogsDir ? path.join(jevLogsDir, 'parent-requirements') : null,
            },
            isJevEnabled: dependencies.isJevEnabled,
          }
        : {}),
      planSubmissionAdmissionClient: new PlanSubmissionAdmissionClient({
        logger: dependencies.logger,
        auth: this.auth,
        apiBaseUrl: dependencies.apiBaseUrl,
      }),
    });
    this.baseSubmissionTools = [
      new CreateReportTool(
        this.createReportProxy,
        undefined,
        dependencies.logger,
        undefined,
        undefined,
        new TestRunMedia(
          dependencies.keyPairStore,
          dependencies.logger.child({ component: 'test-runner.media' }),
          new RunAttachmentStore(dependencies.runStore?.getDataDirectory()),
        ),
      ),
      suggestFeatureVerificationTool,
      raiseUncertaintyTool,
    ];
  }
}
