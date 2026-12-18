import type { Prisma } from '@prisma/client';

/**
 * BUILDING group members are authoring state, not ordinary proposals.
 */
export const ORDINARY_PROPOSAL_VISIBILITY_WHERE = {
  NOT: {
    groupMembership: {
      is: {
        group: {
          is: { status: 'BUILDING' },
        },
      },
    },
  },
} satisfies Prisma.ProposalWhereInput;

/**
 * Splits the project proposal list by future revision. A future revision is a
 * VERSIONED_UPDATE proposal in any state, including a pending one with no
 * reviewed future yet.
 */
export function futureRevisionFilter(
  futureRevision: boolean | undefined,
): Prisma.ProposalWhereInput | undefined {
  if (futureRevision === undefined) {
    return undefined;
  }

  if (futureRevision) {
    return { action: 'VERSIONED_UPDATE' };
  }

  return { action: { not: 'VERSIONED_UPDATE' } };
}
