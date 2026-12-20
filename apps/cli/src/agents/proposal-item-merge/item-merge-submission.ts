import type {
  ProposalItemMergeItem,
  ProposalItemMergeResult,
  SystemMessageData,
} from '@hey-hey/contracts/api/models';
import {
  SubmissionToolCorrectableError,
  type PassThroughSubmissionToolDeclaration,
  type SubmissionToolExecuteContext,
} from '../submission-tools/types';

export const SUBMIT_ITEM_MERGE_TOOL_NAME = 'submit_item_merge';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Why a merged value cannot stand in for the item, phrased for the agent to correct. */
export function mergedValueProblem(item: ProposalItemMergeItem, value: unknown): string | null {
  if (value === undefined || value === null) {
    return 'Provide the merged value. To leave the item out, tell the reviewer to choose that version instead.';
  }
  if (item.requirementId) {
    if (!isRecord(value) || value['id'] !== item.requirementId) {
      return `Return one requirement record whose id is ${item.requirementId}, shaped like the versions.`;
    }
    return typeof value['statement'] === 'string' && value['statement'].trim()
      ? null
      : 'The requirement record needs a non-empty statement.';
  }
  if (item.path === 'status') {
    return typeof value === 'string' && value.trim()
      ? null
      : 'Return one status key, such as the key shown in either version.';
  }
  const version = item.proposal === undefined ? item.current : item.proposal;
  if (typeof version === 'string') {
    return typeof value === 'string'
      ? null
      : 'Return text, the same kind of content as the versions.';
  }
  return isRecord(version) === isRecord(value) && Array.isArray(version) === Array.isArray(value)
    ? null
    : 'Return structured content of the same shape as the versions.';
}

/**
 * The merge agent's only output: one merged value for the item it was given, posted to its
 * conversation for the reviewer's unsaved editor. It never writes the proposal.
 */
export class ItemMergeSubmission implements PassThroughSubmissionToolDeclaration {
  readonly kind = 'pass_through' as const;
  readonly name = SUBMIT_ITEM_MERGE_TOOL_NAME;
  readonly description =
    'Return your merged value for the item to the reviewer. It appears in their editor as the Merged version and is saved only if they choose Update proposal. Call it again with a revised value when the reviewer asks for changes.';
  readonly inputSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['value'],
    properties: {
      value: {
        description:
          'The merged value, of the same kind as the versions: text, one requirement record with the same id, a status key, or structured content.',
      },
    },
  };
  private readonly items = new Map<string, ProposalItemMergeItem>();

  /** Remembers the item for this run; later turns of the same run merge the same item. */
  prepare(runId: string, item: ProposalItemMergeItem): void {
    this.items.set(runId, item);
  }

  itemFor(runId: string): ProposalItemMergeItem | undefined {
    return this.items.get(runId);
  }

  private resultFor(context: SubmissionToolExecuteContext): ProposalItemMergeResult {
    const item = this.items.get(context.runId);
    if (!item) {
      throw new SubmissionToolCorrectableError({
        reason: 'This merge no longer has its item loaded.',
        findings: [
          {
            identity: 'item',
            reason: 'The item this run was asked to merge is not available after a restart.',
            correction:
              'Tell the reviewer to choose Ask agent again on the item so a new merge can start.',
          },
        ],
      });
    }

    const value = context.args['value'];
    const problem = mergedValueProblem(item, value);
    if (problem) {
      throw new SubmissionToolCorrectableError({
        reason: 'The merged value does not fit this item.',
        findings: [{ field: 'value', reason: problem, correction: problem }],
      });
    }

    return {
      path: item.path,
      ...(item.requirementId ? { requirementId: item.requirementId } : {}),
      value,
    };
  }

  execute(context: SubmissionToolExecuteContext) {
    this.resultFor(context);
    return {
      content: [
        {
          type: 'text',
          text: 'Merge sent to the reviewer as the Merged version. Nothing is saved until they choose Update proposal.',
        },
      ],
    };
  }

  outOfBandSystemMessage(context: SubmissionToolExecuteContext): SystemMessageData {
    const result = this.resultFor(context);
    return {
      type: 'AGENT',
      response: 'Merged version ready in the editor.',
      proposalItemMerge: result,
    };
  }
}
