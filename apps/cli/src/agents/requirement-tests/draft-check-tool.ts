import { z } from 'zod/v4';
import { CHECK_TEST_DRAFTS_TOOL_NAME } from '../test-authoring/prompt';
import {
  checkTestDrafts,
  draftedItemIds,
  testDraftSchema,
  type ExistingTest,
} from '../test-authoring/test-drafts';
import type {
  PassThroughSubmissionToolDeclaration,
  SubmissionToolExecuteContext,
} from '../submission-tools/types';
import type { MockupToDraft, RequirementToDraft } from './requirement-test-drafter.handler';

const draftCheckInput = z.strictObject({
  featureId: z.uuid().describe('The Feature these requirements and Mockups belong to.'),
  drafts: z.array(testDraftSchema).default([]).describe('New Tests only. May be empty.'),
  notDrafted: z
    .array(
      z.strictObject({
        requirementId: z.uuid().optional().describe('Name this or mockupId.'),
        mockupId: z.uuid().optional(),
        reason: z.string().trim().min(1).describe('One plain sentence the person will read.'),
        serviceId: z
          .uuid()
          .optional()
          .describe('Only when this Service is marked as not wanting Tests for all of this work.'),
      }),
    )
    .default([]),
});

export interface DraftCheckSources {
  readTests(): Promise<ExistingTest[]>;
  readLiveItemTypes(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * By requirement id, the Services its work is in when every one is marked as not wanting Tests.
   * A requirement with work anywhere else has no entry and cannot be left out on Service grounds.
   */
  notWantedServiceIds: ReadonlyMap<string, ReadonlySet<string>>;
}

/** The drafter's one submission tool. Remembers why each requirement was left without a Test. */
export class DraftCheckTool implements PassThroughSubmissionToolDeclaration {
  public readonly kind = 'pass_through' as const;
  public readonly name = CHECK_TEST_DRAFTS_TOOL_NAME;
  public readonly description =
    'Check new Tests for one Feature against its requirements and the Tests that already exist, and record the requirements you leave without a Test. Returns the problems to fix, or the exact proposals to submit in order.';
  public readonly inputSchema = z.toJSONSchema(draftCheckInput, { io: 'input' });
  /** By requirement or Mockup id, the drafter's reason for leaving it without a Test. */
  public readonly notDrafted = new Map<string, string>();

  public constructor(
    private readonly requirements: readonly RequirementToDraft[],
    private readonly mockups: readonly MockupToDraft[],
    private readonly sources: DraftCheckSources,
  ) {}

  public readonly execute = async ({ args }: SubmissionToolExecuteContext) => {
    const { featureId, drafts, notDrafted } = draftCheckInput.parse(args);
    const requirements = this.requirements.filter((entry) => entry.featureId === featureId);
    const mockups = this.mockups.filter((entry) => entry.featureId === featureId);
    const featureName = requirements[0]?.featureName ?? mockups[0]?.featureName;
    if (featureName === undefined) {
      throw new Error('Pass the featureId of one of the Features listed in your instructions.');
    }

    const known = new Set(requirements.map(({ id }) => id));
    const knownMockups = new Set(mockups.map(({ mockupId }) => mockupId));
    for (const { requirementId, mockupId, reason, serviceId } of notDrafted) {
      if (mockupId !== undefined && requirementId === undefined) {
        if (!knownMockups.has(mockupId)) {
          throw new Error(`Mockup ${mockupId} is not one you were given for this Feature.`);
        }
        this.notDrafted.set(mockupId, reason);
        continue;
      }
      if (requirementId === undefined || !known.has(requirementId)) {
        throw new Error(
          `Requirement ${requirementId ?? '(none named)'} is not one you were given for this Feature.`,
        );
      }
      if (
        serviceId !== undefined &&
        !this.sources.notWantedServiceIds.get(requirementId)?.has(serviceId)
      ) {
        throw new Error(
          `Service ${serviceId} is not marked as not wanting Tests for all the work behind requirement ${requirementId}. Draft a Test, or leave serviceId out and give the reason.`,
        );
      }
      this.notDrafted.set(requirementId, reason);
    }

    const [tests, liveItemTypes] = await Promise.all([
      this.sources.readTests(),
      this.sources.readLiveItemTypes(draftedItemIds(drafts)),
    ]);
    const result = checkTestDrafts(
      { id: featureId, name: featureName, requirements },
      tests,
      { drafts, duplicatesRequestedFor: [] },
      liveItemTypes,
      knownMockups,
    );
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  };
}
