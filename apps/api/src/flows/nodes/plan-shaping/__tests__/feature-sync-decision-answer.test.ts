import {
  WorkflowReviewAction,
  type DecisionReportAnswer,
  type FeatureSyncDecisionReportPayloadV2,
  type PlanShapingFeatureSyncIteratePromptPayload,
} from '@hey-hey/contracts/api/models';
import {
  FlowUserMessage,
  PlanFromDesignDocFlowContext,
  validateExternalAgentCompletion,
} from 'src/types/flow-internal.types';
import { createMutableContextHandle } from 'src/utils/mutable-context';
import * as TestUtils from 'src/utils/testUtils';
import type { PlanFromDesignDocSeedService } from 'src/services/plan/plan-from-design-doc-seed.service';
import { PLAN_SHAPING_NODES } from '../../../constants/node-ids';
import { PlanShapingFeatureSyncIterateNode } from '../feature-sync-iterate.node';
import { PlanShapingFeatureSyncReviewNode } from '../feature-sync-review.node';
import { decisionReport, answerReport } from './decision-report.fixture';

const planContext: Partial<PlanFromDesignDocFlowContext> = {
  featureSyncDiscrepancies: [],
};

const buildContext = (): PlanFromDesignDocFlowContext =>
  TestUtils.createMockFlowContext({
    flowId: 'plan-from-design-doc',
    ...planContext,
  }) as PlanFromDesignDocFlowContext;

const seedService = {
  resolve: jest.fn().mockResolvedValue({
    planId: '22222222-2222-4222-8222-222222222222',
    planTitle: 'Plan',
    designDocId: '11111111-1111-4111-8111-111111111111',
  }),
} as unknown as PlanFromDesignDocSeedService;

/** The message the step receives once the intake has translated the answer. */
const deliveredAnswer = (
  translated: { action: string; payload: Record<string, unknown> },
  answer: DecisionReportAnswer,
): FlowUserMessage =>
  TestUtils.createMockFlowUserMessage({
    data: { ...translated, decisionReportAnswer: answer },
  });

const iteratePayload = async (
  node: PlanShapingFeatureSyncIterateNode,
  tracker: ReturnType<
    typeof createMutableContextHandle<PlanFromDesignDocFlowContext>
  >,
): Promise<PlanShapingFeatureSyncIteratePromptPayload> => {
  const result = await node.execute(tracker);
  return (
    result.triggersAgent as unknown as {
      payload: PlanShapingFeatureSyncIteratePromptPayload;
    }
  ).payload;
};

describe('Plan generation Feature Sync review: answering the decision report', () => {
  const report: FeatureSyncDecisionReportPayloadV2 = decisionReport;
  let review: PlanShapingFeatureSyncReviewNode;
  let iterate: PlanShapingFeatureSyncIterateNode;

  beforeEach(() => {
    review = new PlanShapingFeatureSyncReviewNode();
    iterate = new PlanShapingFeatureSyncIterateNode(seedService);
  });

  it('a pick that changes something becomes one revision pass carrying every pick, with ids, labels and descriptions, and the notes', async () => {
    const answer = answerReport(
      report,
      {
        'schedule-scope': 'align-weekly',
        'export-access': 'keep',
        'retention-wording': 'keep',
      },
      'Weekly is what customers asked for.',
    );
    const translated =
      review.decisionAnswer.kind === 'translate'
        ? review.decisionAnswer.translate(answer)
        : null;
    expect(translated?.action).toBe(WorkflowReviewAction.Refine);

    const tracker = createMutableContextHandle(buildContext());
    const message = deliveredAnswer(translated!, answer);
    await review.processUserResponse(tracker, message);
    const next = await review.determineRoutingFromUserMessage(
      tracker.getContext(),
      message,
    );
    expect(next).toBe(PLAN_SHAPING_NODES.FEATURE_SYNC_ITERATE);

    const payload = await iteratePayload(iterate, tracker);
    expect(payload.userMessage).toBe('Weekly is what customers asked for.');
    expect(payload.reportSelections).toEqual(answer.selections);
    expect(payload.reportSelections?.[0]).toMatchObject({
      groupId: 'schedule-scope',
      choiceId: 'align-weekly',
      choiceDescription:
        'Update the feature and task together to describe weekly delivery.',
      isNoChange: false,
    });
  });

  it('two questions whose picks share a label stay distinguishable by their ids', async () => {
    const answer = answerReport(
      report,
      {
        'schedule-scope': 'keep',
        'export-access': 'members',
        'retention-wording': 'keep',
      },
      '',
    );
    const translated =
      review.decisionAnswer.kind === 'translate'
        ? review.decisionAnswer.translate(answer)
        : null;
    const tracker = createMutableContextHandle(buildContext());
    await review.processUserResponse(
      tracker,
      deliveredAnswer(translated!, answer),
    );

    const payload = await iteratePayload(iterate, tracker);
    const sameLabel = payload.reportSelections!.filter(
      (pick) => pick.choiceLabel === 'Keep current wording',
    );
    expect(sameLabel.map((pick) => [pick.groupId, pick.choiceId])).toEqual([
      ['schedule-scope', 'keep'],
      ['retention-wording', 'keep'],
    ]);
  });

  it.each([
    ['without notes', ''],
    ['with notes', 'Leave it for now, revisit after launch.'],
  ])(
    'every pick "no change" %s finishes the review: on to proposing stages, no revision pass, nothing stashed',
    async (_case, notes) => {
      const answer = answerReport(
        report,
        {
          'schedule-scope': 'keep',
          'export-access': 'keep',
          'retention-wording': 'keep',
        },
        notes,
      );
      const translated =
        review.decisionAnswer.kind === 'translate'
          ? review.decisionAnswer.translate(answer)
          : null;
      expect(translated).toEqual({
        action: WorkflowReviewAction.Dismissed,
        payload: {},
      });

      const tracker = createMutableContextHandle(buildContext());
      const message = deliveredAnswer(translated!, answer);
      await review.processUserResponse(tracker, message);
      expect(
        await review.determineRoutingFromUserMessage(
          tracker.getContext(),
          message,
        ),
      ).toBe(PLAN_SHAPING_NODES.PROPOSED_STAGES);
      expect(tracker.getContext().featureSyncPendingUserReply).toBeUndefined();
      expect(
        tracker.getContext().featureSyncPendingReportSelections,
      ).toBeUndefined();
    },
  );

  it('answered again during the revision loop, the picks reach the next revision pass', async () => {
    const answer = answerReport(
      report,
      {
        'schedule-scope': 'align-weekly',
        'export-access': 'admins',
        'retention-wording': 'keep',
      },
      'Admins only.',
    );
    const translated =
      iterate.decisionAnswer.kind === 'translate'
        ? iterate.decisionAnswer.translate(answer)
        : null;
    const message = deliveredAnswer(translated!, answer);
    expect(
      validateExternalAgentCompletion({
        nodeId: iterate.id,
        actions: iterate.actions,
        message,
      }).action,
    ).toBe(WorkflowReviewAction.Refine);

    const tracker = createMutableContextHandle(buildContext());
    tracker.mutate((draft) => {
      draft.featureSyncPendingDecisions = [];
    });
    await iterate.processUserResponse(tracker, message);
    const payload = await iteratePayload(iterate, tracker);
    expect(payload.reportSelections).toEqual(answer.selections);
    expect(
      tracker.getContext().featureSyncPendingReportSelections,
    ).toBeUndefined();
  });
});
