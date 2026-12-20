import type {
  DecisionReportAnswer,
  FeatureSyncDecisionReportPayloadV2,
} from '@hey-hey/contracts/api/models';

const reporting = {
  entityType: 'feature',
  entityId: '11111111-1111-4111-8111-111111111111',
  title: 'Reporting',
} as const;
const delivery = {
  entityType: 'task',
  entityId: '22222222-2222-4222-8222-222222222222',
  title: 'Deliver scheduled reports',
} as const;

/**
 * A Feature Sync decision report as an analysis agent writes it: several
 * independent questions, each with one "no change" choice. Two questions
 * offer a choice with the same label.
 */
export const decisionReport = {
  reportType: 'FEATURE_SYNC_DECISION',
  summary:
    'Scheduling scope, export access and retention wording are separate decisions that all touch Reporting. Each question has its own choices and an explicit no-change answer; any proposed edits still need separate approval.',
  decisionGroups: [
    {
      id: 'schedule-scope',
      affectedEntities: [
        { ...reporting, reason: 'Promises weekly scheduling' },
        delivery,
      ],
      title: 'Scheduled reporting scope',
      summary:
        'The feature promises weekly scheduling while the delivery task describes daily scheduling.',
      choices: [
        {
          id: 'align-weekly',
          label: 'Align both to weekly scheduling',
          description:
            'Update the feature and task together to describe weekly delivery.',
          isNoChange: false,
        },
        { id: 'keep', label: 'Keep current wording', isNoChange: true },
      ],
    },
    {
      id: 'export-access',
      affectedEntities: [reporting],
      title: 'Export access',
      summary:
        'The feature does not say whether all members or only administrators can export reports.',
      choices: [
        {
          id: 'members',
          label: 'Allow all members to export',
          isNoChange: false,
        },
        {
          id: 'admins',
          label: 'Limit exports to administrators',
          description: 'Add an administrator-only export requirement.',
          isNoChange: false,
        },
        { id: 'keep', label: 'Keep current access wording', isNoChange: true },
      ],
    },
    {
      id: 'retention-wording',
      affectedEntities: [reporting],
      title: 'Report retention',
      summary: 'The feature and design doc state different retention periods.',
      choices: [
        {
          id: 'ninety-days',
          label: 'Use the design doc’s 90 days',
          isNoChange: false,
        },
        { id: 'keep', label: 'Keep current wording', isNoChange: true },
      ],
    },
  ],
} satisfies FeatureSyncDecisionReportPayloadV2;

/** The answer the report sends for the given pick per question, in report order. */
export const answerReport = (
  report: FeatureSyncDecisionReportPayloadV2,
  picks: Record<string, string>,
  notes: string,
): DecisionReportAnswer => ({
  reportId: '33333333-3333-4333-8333-333333333333',
  notes,
  selections: report.decisionGroups.map((group) => {
    const choice = group.choices.find((item) => item.id === picks[group.id]);
    if (!choice) {
      throw new Error(`No pick given for question ${group.id}`);
    }
    return {
      groupId: group.id,
      groupTitle: group.title,
      choiceId: choice.id,
      choiceLabel: choice.label,
      ...(choice.description ? { choiceDescription: choice.description } : {}),
      isNoChange: choice.isNoChange,
    };
  }),
});
