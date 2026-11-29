import {
  codingPlanMessagesQuery,
  resolveReviewedCodingPlan,
} from '../coding-plan-context';
import {
  CodingPlanVersionApprovalSchema,
  CodingPlanVersionSchema,
} from 'src/generated/workflow-review.schemas';

const context = {
  responseType: 'coding_plan_version_v1',
  markdown:
    '# Complete plan\n\nAgree on the outcome before implementation. Keep approval explicit.',
  requiredServiceIds: ['a8fb6fbb-5747-4480-89e3-fc4a43ab7745'],
};
const row = (
  id: string,
  data: object,
  type = 'SYSTEM',
  parentMessageId?: string,
) =>
  ({ id, type, data, parentMessageId }) as unknown as Parameters<
    typeof resolveReviewedCodingPlan
  >[0][number];
const saved = (id: string, markdown = context.markdown) =>
  row(id, {
    uiElements: [
      { type: 'coding_plan_version', payload: { ...context, markdown } },
    ],
  });
describe('reviewed conversational planning context', () => {
  it('excludes queued replies that never entered the reviewed conversation timeline', () => {
    const query = codingPlanMessagesQuery('org', 'project', 'conversation');
    expect(query.where).toEqual({
      createdAt: { not: null },
      projectId: 'project',
      conversationId: 'conversation',
      conversation: { organizationId: 'org' },
    });
  });
  it('retains two ordinary replies and the exact reviewed context', async () => {
    const rows = [
      saved('first'),
      row(
        'reply1',
        { agentInput: { userMessage: 'Include keyboard access.' } },
        'USER',
      ),
      row('reply2', { agentInput: { userMessage: 'Looks good.' } }, 'USER'),
      saved('reviewed'),
    ];
    const result = resolveReviewedCodingPlan(rows, 'reviewed');
    expect(result.approvedVersion).toEqual(context);
    expect(result.versionMessageId).toBe('reviewed');
    expect(result.planningDiscussion).toContain('Include keyboard access.');
    expect(result.planningDiscussion).toContain('Looks good.');
  });
  it.each(
    [
      [],
      [saved('new')],
      [
        saved('reviewed'),
        row(
          'reply',
          { agentInput: { userMessage: 'Change the outcome.' } },
          'USER',
        ),
      ],
    ].map((rows) => ({ rows })),
  )('blocks missing, stale or not-yet-reviewed context', async ({ rows }) => {
    expect(() => resolveReviewedCodingPlan(rows as never, 'reviewed')).toThrow(
      'reviewed planning context',
    );
  });
  it('hands the approved version complete project-context findings and the ordered discussion to implementation', () => {
    const finding = {
      sourceRef: { sourceType: 'task', sourceId: 'task-1' },
      sourceField: 'description',
      sourceExcerpt: 'The recorded promise.',
      discrepancyText: 'The plan departs from the recorded requirement.',
      reasoning: 'Reconcile the requirement.',
      severity: 'medium',
      findingId: 'finding-1',
      category: 'project_context',
      disposition: 'accepted',
      userDirection: 'Proceed this way.',
      implementationFollowThrough: 'Verify the requirement is reconciled.',
    };
    const version = { ...context, discrepancies: [finding] };
    const rows = [
      row('u1', { comment: 'That is okay, do it this way.' }, 'USER'),
      row('v1', {
        uiElements: [{ type: 'coding_plan_version', payload: version }],
      }),
    ];
    const result = resolveReviewedCodingPlan(rows, 'v1');
    expect(result.approvedVersion.discrepancies).toEqual([finding]);
    expect(result.planningDiscussion).toContain('Proceed this way.');
    expect(result.planningDiscussion.indexOf('That is okay')).toBeLessThan(
      result.planningDiscussion.indexOf('Plan (v1)'),
    );
  });

  it('approves a version saved before the rename and hands its findings over as changes_existing_behavior', () => {
    const base = {
      sourceRef: { sourceType: 'task', sourceId: 'task-1' },
      sourceField: 'description',
      sourceExcerpt: 'The recorded promise.',
      discrepancyText: 'The plan evolves existing code.',
      reasoning: 'Update the existing code.',
      severity: 'medium',
    };
    const legacyVersion = {
      ...context,
      discrepancies: [
        {
          ...base,
          findingId: 'legacy',
          category: 'project_context',
          disposition: 'repair_planned',
          userDirection: 'Proceed.',
          implementationFollowThrough: 'Verify it.',
        },
        { ...base, severity: 'high', findingId: 'open', disposition: 'open' },
        { ...base, severity: 'low' },
      ],
    };
    const rows = [
      row('legacy-version', {
        uiElements: [
          { type: 'coding_plan_version', payload: legacyVersion },
          {
            type: 'coding_plan_discrepancy',
            payload: { ...base, disposition: 'repair_planned' },
          },
        ],
      }),
    ];

    const result = resolveReviewedCodingPlan(rows, 'legacy-version');

    expect(
      result.approvedVersion.discrepancies?.map((d) => d.disposition),
    ).toEqual(['changes_existing_behavior', 'open', undefined]);
    expect(result.planningDiscussion).toContain(
      '"disposition":"changes_existing_behavior"',
    );
    expect(result.planningDiscussion).not.toContain('repair_planned');
  });
  it('hands over the approved version with only its own discrepancies, keeping older versions and standalone issues in the discussion', () => {
    const issue = (text: string) => ({
      sourceRef: {
        sourceType: 'task',
        sourceId: 'bd97d1f3-f673-44b3-ba05-1e8724b11c94',
      },
      sourceField: 'description',
      sourceExcerpt: 'Plans carry their discrepancies.',
      reasoning: 'Keep the plan reviewable.',
      discrepancyText: text,
      severity: 'low',
    });
    const v1 = { ...context, discrepancies: [issue('Dropped concern.')] };
    const v2 = { ...context, discrepancies: [issue('Still-valid concern.')] };
    const rows = [
      row('legacy-issue', {
        uiElements: [
          {
            type: 'coding_plan_discrepancy',
            payload: issue('Legacy concern.'),
          },
        ],
      }),
      row('v1', { uiElements: [{ type: 'coding_plan_version', payload: v1 }] }),
      {
        ...row(
          'moot',
          { agentInput: { userMessage: 'That concern no longer matters.' } },
          'USER',
        ),
        parentMessageId: 'v1',
      },
      row('v2', { uiElements: [{ type: 'coding_plan_version', payload: v2 }] }),
    ];
    const result = resolveReviewedCodingPlan(rows as never, 'v2');
    expect(result.approvedVersion.discrepancies).toEqual(v2.discrepancies);
    const text = result.planningDiscussion;
    expect(text).toContain('Issue (legacy-issue)');
    expect(text).toMatch(/Issue \(v1\): .*Dropped concern\./);
    expect(text).toContain('reply to v1');
    expect(text).toMatch(/Issue \(v2\): .*Still-valid concern\./);
    expect(text).not.toMatch(/Issue \(v2\): .*Dropped concern/);
    expect(text.indexOf('Plan (v2)')).toBeLessThan(text.indexOf('Issue (v2)'));
  });
  it('isolates invalid historical evidence while requiring the current context to be valid', () => {
    const rows = [
      row('invalid-old-context', {
        uiElements: [{ type: 'coding_plan_version', payload: {} }],
      }),
      row('invalid-issue', {
        uiElements: [{ type: 'coding_plan_discrepancy', payload: {} }],
      }),
      saved('reviewed'),
    ];
    expect(
      resolveReviewedCodingPlan(rows as never, 'reviewed').approvedVersion,
    ).toEqual(context);
    expect(
      resolveReviewedCodingPlan(rows as never, 'reviewed').planningDiscussion,
    ).toContain('persisted evidence is invalid');
    expect(() =>
      resolveReviewedCodingPlan([rows[0]] as never, 'invalid-old-context'),
    ).toThrow('invalid and must be corrected');
  });
  it('preserves ordered planner explanations, references, issue replies', () => {
    const rows = [
      row('explanation', {
        response:
          'Keep point A. See @[feature:7e5c5654-f9fa-445d-aa7e-09b2081555f7|Coding Plan].',
      }),
      saved('first'),
      row(
        'point-e',
        { agentInput: { userMessage: 'Change only point E.' } },
        'USER',
        'issue',
      ),
      row('answer', { response: 'Point A stays; point E changes.' }),
      saved('reviewed'),
    ];
    const result = resolveReviewedCodingPlan(rows, 'reviewed');
    expect(result.approvedVersion.markdown).toBe(context.markdown);
    expect(result.planningDiscussion).toContain('reply to issue');
    expect(result.planningDiscussion.indexOf('Keep point A.')).toBeLessThan(
      result.planningDiscussion.indexOf('Change only point E.'),
    );
    expect(result.planningDiscussion).toContain(
      'Point A stays; point E changes.',
    );
    expect(result.planningDiscussion).toContain(
      '@[feature:7e5c5654-f9fa-445d-aa7e-09b2081555f7|Coding Plan]',
    );
    expect(() =>
      resolveReviewedCodingPlan(
        [...rows, row('racing-reply', { comment: 'Change it again.' }, 'USER')],
        'reviewed',
      ),
    ).toThrow('reviewed planning context');
  });
  it('never treats an earlier structured snapshot as a complete version', () => {
    expect(() =>
      resolveReviewedCodingPlan(
        [
          row('snapshot', {
            uiElements: [{ type: 'coding_plan_context', payload: context }],
          }),
        ],
        'snapshot',
      ),
    ).toThrow();
    expect(
      CodingPlanVersionSchema.safeParse({ ...context, markdown: '' }).success,
    ).toBe(false);
  });
  it('requires real Service scope without requiring structured implementation steps', () => {
    expect(CodingPlanVersionSchema.parse(context)).toEqual(context);
    expect(
      CodingPlanVersionSchema.safeParse({ ...context, requiredServiceIds: [] })
        .success,
    ).toBe(false);
    expect(
      CodingPlanVersionSchema.safeParse({
        ...context,
        requiredServiceIds: [
          ...context.requiredServiceIds,
          ...context.requiredServiceIds,
        ],
      }).success,
    ).toBe(false);
  });
  it('does not accept free text as an explicit approval payload', () => {
    expect(CodingPlanVersionApprovalSchema.safeParse('approved').success).toBe(
      false,
    );
  });
});
