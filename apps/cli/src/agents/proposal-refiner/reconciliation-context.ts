import type {
  ProposalReconciliationBasis,
  ProposalReconciliationIntervening,
  ProposalReconciliationOverlap,
  ProposalReconciliationRevision,
  ProposalReconciliationState,
} from '@hey-hey/contracts/api/models';

/**
 * The revision the agent is reconciling: the server's candidate when named,
 * otherwise the newest by creation time. The spec promises no array order.
 */
export function revisionUnderReview(
  state: ProposalReconciliationState,
): ProposalReconciliationRevision | undefined {
  const candidate = state.revisions.find((revision) => revision.id === state.candidateRevisionId);
  if (candidate) {
    return candidate;
  }

  return state.revisions.reduce<ProposalReconciliationRevision | undefined>(
    (newest, revision) =>
      newest === undefined || Date.parse(revision.createdAt) > Date.parse(newest.createdAt)
        ? revision
        : newest,
    undefined,
  );
}

const compactJson = (value: unknown): string => {
  const json = JSON.stringify(value);
  return json === undefined ? 'absent' : json;
};

const jsonBlock = (value: unknown): string => ['```json', compactJson(value), '```'].join('\n');

const formatBasis = (basis: ProposalReconciliationBasis): string =>
  [
    `- ${basis.entityType} ${basis.entityId}, version ${basis.version}:`,
    jsonBlock(basis.content),
  ].join('\n');

const formatIntervening = (proposal: ProposalReconciliationIntervening): string => {
  const approver = proposal.approvedByName ?? proposal.approvedById ?? 'unknown approver';
  const lines = [
    `- "${proposal.title}" (proposal ${proposal.proposalId}), approved by ${approver} at ${proposal.approvedAt}`,
    `  Changed fields: ${proposal.changedPaths.join(', ') || 'none recorded'}`,
    `  Overlapping fields: ${proposal.overlappingPaths.join(', ') || 'none'}`,
  ];
  if (proposal.changes.length === 0) {
    lines.push('  Field changes: unavailable');
  }

  for (const change of proposal.changes) {
    lines.push(
      `  - ${change.path}: before ${compactJson(change.before)} → after ${compactJson(change.after)}`,
    );
  }

  return lines.join('\n');
};

const formatOverlap = (overlap: ProposalReconciliationOverlap): string =>
  [
    `- ${overlap.path} (intervening proposal ${overlap.interveningProposalId ?? 'unknown'})`,
    `  Proposed: ${compactJson(overlap.proposedValue)}`,
    `  Current: ${compactJson(overlap.currentValue)}`,
  ].join('\n');

const formatRevision = (revision: ProposalReconciliationRevision | undefined): string => {
  if (!revision) {
    return 'No authored revision is available. The original content and proposed result are unavailable evidence; do not invent them.';
  }

  const bases =
    revision.bases.length > 0
      ? revision.bases.map(formatBasis).join('\n')
      : 'Unavailable: the content this revision was written against was not recorded.';

  return [
    `Revision ${revision.id} (${revision.source}, ${revision.createdAt})`,
    `Intent: ${revision.intent ?? 'not recorded'}`,
    '',
    'Written against (original content):',
    bases,
    '',
    'Proposed result:',
    jsonBlock(revision.proposedResult),
  ].join('\n');
};

/**
 * Renders the reconciliation context an Agent fix needs, each part once:
 * current content, the revision under review, approved changes since, overlaps
 * and any merge result. Earlier revisions and suggestions stay in history.
 */
export function formatReconciliationContext(state: ProposalReconciliationState): string {
  const statusLines = [
    `Status: ${state.status}`,
    `Conflicting fields: ${state.conflictingPaths.join(', ') || 'none'}`,
  ];
  if (state.alreadyMatches !== undefined) {
    statusLines.push(
      `Live content already matches the proposed result: ${state.alreadyMatches ? 'yes' : 'no'}`,
    );
  }
  if (state.writtenAt) {
    statusLines.push(`Change under review was written at: ${state.writtenAt}`);
  }
  if (state.futureRevision !== undefined) {
    statusLines.push(`Future revision: ${state.futureRevision}`);
  }
  if (state.replacementProposalId) {
    statusLines.push(`Replacement proposal: ${state.replacementProposalId}`);
  }
  if (state.replacementGroupId) {
    statusLines.push(`Replacement group: ${state.replacementGroupId}`);
  }

  const sections = [
    `### Reconciliation status\n${statusLines.join('\n')}`,
    `### Current content (authoritative)\n${state.currentBases.map(formatBasis).join('\n') || 'None.'}`,
    `### Change under review\n${formatRevision(revisionUnderReview(state))}`,
    `### Approved changes since it was written\n${state.interveningProposals.map(formatIntervening).join('\n') || 'None.'}`,
    `### Overlaps\n${state.overlaps.map(formatOverlap).join('\n') || 'None.'}`,
  ];
  if (state.mergedResult) {
    sections.push(
      `### Merge result (what Apply would write if the current content is unchanged)\n${jsonBlock(state.mergedResult)}`,
    );
  }

  return sections.join('\n\n');
}
