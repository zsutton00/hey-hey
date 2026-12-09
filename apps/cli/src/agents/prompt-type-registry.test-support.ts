import { EntityConversationHandler } from './entity-conversation/entity-conversation.handler';
import { ExternalRecordAgentHandler } from './external-record-agent/external-record-agent.handler';
import { CreateReportProxy } from './submission-tools/create-report-proxy';
import { ReportEmissionEvents } from './submission-tools/report-emission-events';
import { SubmissionToolAuth } from './submission-tools/submission-tool-auth';
import type { PromptTypeRegistryDependencies } from './prompt-type-registry';
import { NOOP_LOGGER } from '../server/logger';
import { createTestOAuthClient as createProviderTestOAuthClient } from '../auth/oauth-client.test-support';
import { PlanSubmissionAdmissionClient } from './plan-shaping/plan-submission-admission.client';
import { TaskMonitorDecisionStore } from './task-monitor/task-monitor-decision-store';
import { TaskMonitorEventTool } from './task-monitor/monitor-event-tool';
import { TaskMonitorManagedTurnRuntime } from '../server/task-monitor-managed-turn-runtime';

const unusedAuth = new SubmissionToolAuth(
  createProviderTestOAuthClient({
    success: false,
    error: 'Prompt-type registry test auth was called unexpectedly.',
  }),
  'Run `heyhey login` in another terminal to sign in again.',
);

const apiBaseUrl = 'https://api.example.test/api/v1';
const taskMonitorDecisionStore = new TaskMonitorDecisionStore(
  NOOP_LOGGER,
  new TaskMonitorManagedTurnRuntime(NOOP_LOGGER),
);
const unusedFetch = (() =>
  Promise.reject(
    new Error('Prompt-type registry test fetch was called unexpectedly.'),
  )) as typeof fetch;

const entityConversation = new EntityConversationHandler({
  auth: unusedAuth,
  apiBaseUrl,
  fetchImpl: unusedFetch,
  logger: NOOP_LOGGER,
});
export const PROMPT_TYPE_REGISTRY_TEST_DEPENDENCIES = {
  createReportProxy: new CreateReportProxy({
    auth: unusedAuth,
    apiBaseUrl,
    reportEmissionEvents: new ReportEmissionEvents(),
  }),
  entityConversation,
  externalRecordAgent: new ExternalRecordAgentHandler(
    entityConversation.workflowAboutReader,
    entityConversation.submissionTools,
  ),
  planSubmissionAdmissionClient: new PlanSubmissionAdmissionClient({
    auth: unusedAuth,
    apiBaseUrl,
    createClient: () =>
      ({
        admitPlanSubmission: () =>
          Promise.reject(new Error('Test admission client was called unexpectedly.')),
      }) as never,
  }),
  taskMonitor: {
    eventTool: new TaskMonitorEventTool(taskMonitorDecisionStore),
    decisionStore: taskMonitorDecisionStore,
  },
} satisfies PromptTypeRegistryDependencies;
