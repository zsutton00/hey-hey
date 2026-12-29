import type { CommitReportPayload } from '@hey-hey/contracts/api/models';
import type { ReportSchemaKey } from 'src/mcp/tools/report-schemas.generated';
import { projectReportPayload } from './project-report.fixture';

export type ReportPayloadStub = Record<string, unknown>;

export const NOW = '2026-04-26T12:00:00.000Z';
export const STUB_UUID = '11111111-1111-4111-8111-111111111111';

/** A complete version 2 Review result, as Review saves it. */
export const REVIEW_REPORT_V2 = {
  reportType: 'REVIEW',
  summary: 'Paging reads fell; one finding needs correction.',
  assessment: {
    taskOutcome: {
      criterion: 'Reduce diagnostic reads and preserve paging behavior',
      result: 'NOT_MET',
      evidence: 'Reads fall, but saving a filter clears loaded pages.',
    },
    acceptanceCriteria: [
      {
        criterion: 'Compare SQL reads across two consecutive pages',
        result: 'MET',
        evidence: 'The integration test records 5 reads instead of 126.',
      },
      {
        criterion: 'Verify final-page behavior',
        result: 'NO_EVIDENCE',
        evidence: 'No test requests the final page.',
      },
    ],
  },
  findings: [
    {
      title: 'Retrying Load more can show a duplicate record',
      correctness: { level: 'HIGH', reason: 'Both responses are appended.' },
      reachability: { level: 'LOW', reason: 'Needs a slow request and retry.' },
      productImpact: { level: 'MEDIUM', reason: 'A reload clears the row.' },
      evidence: 'useRecordList.ts:112 enables Retry while the request runs.',
      recommendation: 'Ignore the original response once the user retries.',
    },
  ],
  questions: [
    {
      unknown: 'Whether archiving must remove the loaded row at once.',
      consequence: 'The list would show an archived record until reload.',
    },
  ],
};

/** A complete version 3 Review result, as Review now saves it. */
export const REVIEW_REPORT_V3 = {
  reportType: 'REVIEW',
  summary: 'Paging reads fell; one finding needs correction.',
  assessment: REVIEW_REPORT_V2.assessment,
  findings: [
    {
      title: 'Retrying Load more can show a duplicate record',
      behaviorMismatch: {
        level: 'LOW',
        reason: 'One record appears twice; the rest of the list is correct.',
      },
      frequency: {
        level: 'LOW',
        reason: 'Only after a slow request times out and the user retries.',
      },
      productImpact: {
        level: 'LOW',
        reason: 'A duplicate row is visible until reload.',
      },
      evidence: 'useRecordList.ts:112 enables Retry while the request runs.',
      recommendation: 'Ignore the original response once the user retries.',
    },
  ],
  questions: REVIEW_REPORT_V2.questions,
};

/** A version 4 Review result, with the requirements that name the task. */
export const REVIEW_REPORT_V4 = {
  ...REVIEW_REPORT_V3,
  assessment: {
    ...REVIEW_REPORT_V3.assessment,
    featureRequirements: [
      {
        featureId: STUB_UUID,
        featureName: 'External Records',
        requirementId: STUB_UUID,
        requirement: 'Keep paging in the expected order',
        result: 'MET',
        evidence:
          'The consecutive-page test checks this task’s paging changes; other work supplies the filter controls.',
      },
    ],
  },
};

/** One schema-valid producer payload per generated report type. */
export const VALID_PAYLOAD_BY_TYPE: Record<ReportSchemaKey, ReportPayloadStub> =
  {
    CHANGE_WALKTHROUGH: {
      reportType: 'CHANGE_WALKTHROUGH',
      summary: 'Guided changes',
      targetRunId: STUB_UUID,
      groups: [],
    },
    PROJECT_REPORT: projectReportPayload,
    CODING_RESEARCH: {
      reportType: 'CODING_RESEARCH',
      format: 'SELF_RESEARCH',
      summary: 'Research stub.',
      analysis: 'Analysis stub.',
      frame: {},
      provenance: { discoveryCalls: [], edgesTraversed: [] },
      updates: [],
      uncertainties: [],
    },
    COMMIT: {
      reportType: 'COMMIT',
      summary: 'Commit stub.',
      files: ['src/foo.ts'],
      hashes: [
        { service: 'api', hash: 'abc1234', branch: 'feature/commit-report' },
      ],
    } satisfies CommitReportPayload,
    DAILY_SESSION: {
      reportType: 'DAILY_SESSION',
      summary: 'Daily session stub.',
    },
    DECISION_NEEDED: {
      reportType: 'DECISION_NEEDED',
      summary: 'Decision needed stub.',
      question: 'Which approach should we take?',
      options: [{ description: 'Option A: do it the fast way.' }],
    },
    FEATURE_SYNC_DECISION: {
      reportType: 'FEATURE_SYNC_DECISION',
      summary: 'Feature sync decision stub.',
      discrepancies: [
        {
          sourceType: 'feature',
          source: {
            entityType: 'feature',
            entityId: STUB_UUID,
            title: 'Plans',
          },
          description: 'Feature description drifted from implementation.',
        },
      ],
      reconciliationOptions: [
        {
          description: 'Update the feature description to match the code.',
          discrepancyIndices: [0],
        },
      ],
    },
    FEATURE_SYNC: {
      reportType: 'FEATURE_SYNC',
      summary: 'Feature sync stub.',
      discrepancies: [
        {
          sourceType: 'feature',
          source: {
            entityType: 'feature',
            entityId: STUB_UUID,
            title: 'Plans',
          },
          description:
            'Feature description drifted from current implementation.',
        },
      ],
      reconciliationOptions: [],
    },
    FEATURE_SYNC_HANDOFF: {
      reportType: 'FEATURE_SYNC_HANDOFF',
      summary: 'Handoff stub.',
      notes: [
        {
          category: 'hidden_requirements',
          text: 'Plans must allow re-parenting under arbitrary features.',
        },
      ],
    },
    IMPLEMENT: {
      reportType: 'IMPLEMENT',
      summary: 'Wired plan-from-design-doc into AgentSession lifecycle.',
      filesChanged: ['src/services/proposal/proposal-approval.service.ts'],
      decisions: [
        {
          topic: 'Event publishing site',
          choice: 'Eager publish at row creation',
          reasoning:
            'Mirrors the public AgentSessionService.create() path; tx rollback handles consistency.',
          location: {
            file: 'src/services/proposal/proposal-approval.service.ts',
            startLine: 142,
            endLine: 148,
          },
        },
        {
          topic: 'Consistency strategy',
          choice: 'Rely on the surrounding transaction',
          reasoning: 'A cross-cutting decision with no single code location.',
        },
      ],
    },
    EVIDENCE_PIPELINE: {
      reportType: 'EVIDENCE_PIPELINE',
      summary: 'Evidence pipeline stub.',
      plannerInput: {
        messageCount: 3,
        optionKeys: ['option-a'],
        maxRounds: 2,
        scaffoldedQaAnswerFocus: false,
      },
      searchSteps: [
        {
          query: 'authentication',
          why: 'find auth code',
          queryPerspective: 'engineer',
          tool: 'unified_search',
        },
      ],
      searchResults: [
        {
          query: 'authentication',
          why: 'find auth code',
          queryPerspective: 'engineer',
          fromCache: false,
          evidenceItems: [
            {
              entityId: STUB_UUID,
              entityType: 'TASK',
              score: 0.9,
              source: 'unified_search',
            },
          ],
        },
      ],
      selectedEvidenceKeys: ['TASK:abc'],
      excludedEvidenceKeys: [],
      hydratedEvidenceKeys: ['TASK:abc'],
      implementationHints: [],
      finalEvidence: [{ entityId: STUB_UUID, entityType: 'TASK' }],
      execution: {
        startedAt: NOW,
        completedAt: NOW,
        durationMs: 1234,
        totalSearchSteps: 1,
        cachedStepCount: 0,
        uncachedStepCount: 1,
        errorCount: 0,
      },
    },
    GOAL_PROGRESS: {
      reportType: 'GOAL_PROGRESS',
      summary: 'On track.',
      text: 'On track.',
    },
    RISK_ALERT: {
      reportType: 'RISK_ALERT',
      summary: 'Schedule slipping.',
      text: 'Schedule slipping.',
    },
    REVIEW: {
      reportType: 'REVIEW',
      summary: 'Review completed cleanly.',
      sourceAgentSessionId: STUB_UUID,
      implementReportId: STUB_UUID,
      disposition: 'CLEAN',
    },
    ROLLUP_PROPOSAL: {
      reportType: 'ROLLUP_PROPOSAL',
      summary: 'Rollup proposal stub.',
      taskId: STUB_UUID,
      triggeredBy: 'agent-7',
      triggeredAt: NOW,
      parentFeatures: [STUB_UUID],
      relatedFeatures: [],
    },
    SESSION_SUMMARY: {
      reportType: 'SESSION_SUMMARY',
      summary: 'Wrapped up the auth refactor.',
      text: 'Wrapped up the auth refactor.',
    },
    SESSION_MONITOR_DEFERRAL: {
      reportType: 'SESSION_MONITOR_DEFERRAL',
      summary: 'Monitor could not continue automatically.',
      assessedSessionId: STUB_UUID,
      assessedTurnId: 'turn-1',
      assessedReportIds: [STUB_UUID],
      reasoning: 'The report did not provide a safe automatic continuation.',
    },
    MONITOR_NODE_RESULT: {
      reportType: 'MONITOR_NODE_RESULT',
      summary: 'Requirement checks passed.',
      nodeId: STUB_UUID,
      outcome: 'ACCEPTED',
      reason: 'All requirement checks passed.',
    },
    TEST_REPORT: {
      reportType: 'TEST_REPORT',
      summary: 'Checkout passed.',
      testId: STUB_UUID,
      testVersion: NOW,
      requirements: [{ featureId: STUB_UUID, requirementId: STUB_UUID }],
      guidance: 'Use the seeded account.',
      target: 'Local checkout app',
      steps: [
        {
          name: 'Place order',
          outcome: 'PASSED',
          detail: 'Order confirmation appeared.',
        },
      ],
      outcome: 'PASSED',
      failureReason: null,
      evidence: [
        {
          label: 'Checkout trace',
          url: 'https://example.com/checkout-trace.zip',
        },
      ],
      media: {
        runId: STUB_UUID,
        machineId: 'machine-1',
        files: [
          {
            mediaId: STUB_UUID,
            fileName: 'checkout.mp4',
            mediaType: 'video/mp4',
          },
          {
            mediaId: null,
            fileName: 'deleted.png',
            mediaType: 'image/png',
          },
        ],
      },
    },
    SNAPSHOT: { reportType: 'SNAPSHOT', summary: 'Snapshot stub.' },
    PLAN: {
      reportType: 'PLAN',
      summary: 'Plan stub.',
      sessionTitle: 'Add PLAN report variant',
      requiredServiceIds: [STUB_UUID],
      primaryImplementations: [
        {
          title: 'Add PLAN report schema',
          content: 'Register the PLAN report variant in the report schema.',
          rationale:
            'The report schema must describe the implementation target.',
        },
      ],
      executionPlan: [
        {
          stepId: 'step-1',
          title: 'Add PLAN reportType',
          description: 'Extend the discriminator to cover PLAN.',
          phase: 1,
          targetFiles: ['specs/schemas/reports.yaml'],
          references: [
            {
              sourceType: 'task',
              sourceId: STUB_UUID,
              rationale: 'Active task description.',
            },
          ],
        },
      ],
      discrepancies: [],
      clarificationQuestions: [],
    },
    VALIDATION_WALKTHROUGH: {
      reportType: 'VALIDATION_WALKTHROUGH',
      summary: 'Validation walkthrough stub.',
      validationSteps: [
        {
          title: 'Run tests',
          description: 'Execute the test suite to verify correctness.',
          actions: [{ type: 'command_line', command: 'pnpm test' }],
        },
      ],
    },
    FEATURE_TREE_ANALYSIS: {
      reportType: 'FEATURE_TREE_ANALYSIS',
      summary: 'Feature tree analysis stub.',
      text: 'Feature tree analysis body.',
    },
    COMPETITIVE_ANALYSIS: {
      reportType: 'COMPETITIVE_ANALYSIS',
      summary: 'Competitive analysis stub.',
      text: 'Competitive analysis body.',
    },
    EVAL_RUN: {
      reportType: 'EVAL_RUN',
      summary: 'Eval run stub.',
      evalId: STUB_UUID,
      status: 'QUEUED',
      judgeSetup: { provider: 'claude', model: 'claude-opus-5-5' },
      cases: [],
      configurations: [],
      settings: { maxConcurrentAttempts: 3 },
      coordinatorAgentSessionId: null,
      coordinatorConversationId: null,
    },
    EVAL_ATTEMPT: {
      reportType: 'EVAL_ATTEMPT',
      summary: 'Eval attempt stub.',
      caseInputId: STUB_UUID,
      configuration: {
        id: STUB_UUID,
        target: { provider: 'claude', model: 'claude-opus-5-5' },
      },
      status: 'QUEUED',
      measurements: [],
    },
    INLINE_VISUAL: {
      reportType: 'INLINE_VISUAL',
      fidelity: 'sketch',
      html: '<button>Upgrade</button>',
      css: '',
    },
    REQUIREMENT_TESTS: {
      reportType: 'REQUIREMENT_TESTS',
      summary: '1 Test added, 0 Tests updated, 1 requirement without a Test.',
      outcome: 'DRAFTED',
      testsAdded: [{ proposalId: STUB_UUID }],
      testsUpdated: [],
      requirementsWithoutTests: [
        {
          featureId: STUB_UUID,
          requirementId: STUB_UUID,
          reason: 'Nothing a person can see shows this.',
        },
      ],
      unreadableFeatureIds: [],
    },
    VALIDATION_PROGRESS: {
      reportType: 'VALIDATION_PROGRESS',
      summary: 'Verdicts given in the validation walkthrough.',
      walkthroughReportId: STUB_UUID,
      verdicts: [
        {
          check: { kind: 'TEST', testId: STUB_UUID },
          verdict: 'FAILED',
          decidedAt: NOW,
          testReportId: STUB_UUID,
        },
        {
          check: { kind: 'ONE_OFF', stepIndex: 0 },
          verdict: 'SKIPPED',
          decidedAt: NOW,
        },
      ],
    },
    EVAL_HUMAN_REVIEW: {
      reportType: 'EVAL_HUMAN_REVIEW',
      summary: 'Eval human review stub.',
      score: 3,
      challengeCase: false,
    },
    PHASE_GROUNDING: {
      reportType: 'PHASE_GROUNDING',
      summary:
        'Phase grounding stub committed to one touch point before execution.',
      touchPoints: [
        {
          file: 'src/services/reports/report.service.ts',
          expectedOutcome:
            'Register PHASE_GROUNDING so getReportTitle resolves it.',
        },
      ],
    },
  };
