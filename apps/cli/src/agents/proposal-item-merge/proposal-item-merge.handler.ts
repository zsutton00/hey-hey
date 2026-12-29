import { LocalPromptType, SessionRole } from '@hey-hey/contracts/agent-bridge';
import type { LocalProposalItemMergePromptPayload } from '@hey-hey/contracts/agent-bridge';
import type {
  PrepareResult,
  PromptTypeHandler,
  PromptTypeHandlerDeps,
} from '../prompt-type-handler';
import type { AgenticSession } from '../../session/types';
import { ItemMergeSubmission, SUBMIT_ITEM_MERGE_TOOL_NAME } from './item-merge-submission';
import { withoutImageData } from '../entity-context/agent-section-text';

const itemMergeSubmission = new ItemMergeSubmission();

const describeValue = (value: unknown, absent: string): string =>
  value === undefined
    ? absent
    : ['```json', JSON.stringify(withoutImageData(value), null, 2), '```'].join('\n');

/**
 * The first turn carries the item. A reply reaches the owning handler as only the reviewer's
 * text (see resolveOwnerFollowup), whatever the payload type says.
 */
const isItemTurn = (payload: LocalProposalItemMergePromptPayload): boolean =>
  'item' in payload && payload.item !== undefined;

export function buildProposalItemMergePrompt(payload: LocalProposalItemMergePromptPayload): string {
  const { item, proposal } = payload;
  const title = proposal.title ? ` “${proposal.title}”` : '';
  return [
    `You are helping a reviewer settle one item of an out-of-date proposal${title} (${proposal.targetEntityType} ${proposal.targetEntityId}).`,
    'Since the proposal was written, the current content changed. The reviewer can keep the current version or the proposal for this item; they asked you to merge the two instead.',
    '',
    `## Item: ${item.label}`,
    `Path: ${item.path}${item.requirementId ? ` (requirement ${item.requirementId})` : ''}`,
    '',
    '### When the proposal was written',
    describeValue(item.original, 'It did not exist.'),
    '',
    '### Current version',
    describeValue(item.current, 'It is not in the current version.'),
    '',
    '### Proposal',
    describeValue(item.proposal, 'The proposal removes it.'),
    '',
    '### The whole proposal, for its intent',
    '```json',
    JSON.stringify(withoutImageData(proposal.updates)),
    '```',
    '',
    '## How to merge',
    '- Keep what the current version changed since the proposal was written, and carry the proposal’s intent forward.',
    '- Where the two genuinely disagree and the intent does not settle it, ask the reviewer before returning a merge.',
    `- Return the merged value with ${SUBMIT_ITEM_MERGE_TOOL_NAME}. It must be the same kind of content as the versions: text for text, one requirement record with the same id for a requirement, a status key for a status.`,
    '- Your merge goes to the reviewer’s editor and is saved only if they choose Update proposal. You cannot and must not change the proposal, its approvals or live content.',
    '- If the reviewer asks for changes, return a revised merge with the same tool.',
    '',
    payload.userMessage,
  ].join('\n');
}

/**
 * Ask agent on one item of the Choose sections editor. Its only output is a merged value posted
 * to its conversation; it has no tool that writes a proposal. Replies stay on this handler, so a
 * revised merge is still only a suggestion for the unsaved editor.
 */
export const proposalItemMergeHandler: PromptTypeHandler<LocalProposalItemMergePromptPayload> = {
  id: 'proposal_item_merge',
  sessionRole: SessionRole.Planning,
  promptType: LocalPromptType.ProposalItemMerge,
  // A proposal has no repository; the merge works from the item it is given.
  service: 'optional',
  launchEntity: 'required',
  implementationReadiness: 'none',
  runnerKind: 'provider_session',
  providerSessionCountsForContext: true,
  // Read-only graph tools only: no proposal, entity or edge writes.
  mcpToolUseCase: 'planning',
  readOnlyFilesystem: true,
  reports: [],
  submissionTools: [itemMergeSubmission],

  async prepare(
    run: AgenticSession,
    payload: LocalProposalItemMergePromptPayload,
    deps: PromptTypeHandlerDeps,
  ): Promise<PrepareResult<LocalProposalItemMergePromptPayload>> {
    if (isItemTurn(payload)) {
      itemMergeSubmission.prepare(run.agentic_session_id, payload.item);
    }

    deps.logger.info('proposal_item_merge.prepare', {
      runId: run.agentic_session_id,
      proposalId: payload.proposal?.id,
      path: itemMergeSubmission.itemFor(run.agentic_session_id)?.path,
      reply: !isItemTurn(payload),
    });
    return { payload };
  },

  buildPrompt(payload: LocalProposalItemMergePromptPayload): string {
    return isItemTurn(payload) ? buildProposalItemMergePrompt(payload) : payload.userMessage;
  },

  buildStartingMessage(): string | null {
    return 'Merging this item...';
  },
};
