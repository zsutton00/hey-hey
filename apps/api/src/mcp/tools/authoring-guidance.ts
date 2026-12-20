import { z } from 'zod';

/**
 * Shared proof that the agent has read the mutation-specific topology rules.
 *
 * This is deliberately static. It is reusable, non-expiring, and
 * non-consumable; possession demonstrates only that the guidance was read and
 * never authorizes a mutation or replaces the semantic validators below the
 * MCP boundary.
 */
export const AUTHORING_ROOT_PROOF_FIELD = 'authoringRootProof' as const;
export const AUTHORING_ROOT_PROOF = 'heyhey-authoring-root-v1' as const;

export const authoringGuidanceOutputSchema = z
  .object({
    guidance: z.string().min(1),
    [AUTHORING_ROOT_PROOF_FIELD]: z.literal(AUTHORING_ROOT_PROOF),
  })
  .strict();

export const TOPOLOGY_AUTHORING_GUIDANCE = [
  '## Topology authoring guidance',
  'Proposal edges have two endpoint modes. Omitted or ENTITY retains deferred entity-edge approval and rejection cleanup. Explicit PROPOSAL requires an existing same-organization/project PROPOSAL target and stores a durable relationship between proposal identities, with proposal titles snapshotted at authoring. Approval never substitutes materialized entities; undecided or rejected targets retain the link. Durable DEPENDS_ON is descriptive and does not create grouped enactment prerequisites.',
  '',
  'Call get_authoring_guidance() once before an operation that can create or change project topology. Carry authoringRootProof into the applicable specific guidance read and topology mutation calls. The root proof is reusable, non-expiring, non-consumable, and demonstrates only that this guidance was read; it is not authorization and never replaces semantic validation.',
  '',
  'Proposal groups are for a real proposal-level enactment prerequisite that cannot be valid against live state until another member is enacted. Start the group before drafting members, use server-reserved CREATE identities in dependent references, maintain complete group-local all-of prerequisites, inspect the persisted authoring snapshot before finalization, and start a new group after the mutation set is frozen. Topic, parent, adjacency, shared message, target type, or approve-all convenience is not eligibility.',
  '',
  'TRACKS attachments must use the central source-eligibility and target allow-list configuration. Attach a new item and its TRACKS relationship atomically through the compound create input; use create_edge with type TRACKS only for an already materialized target, and do not confuse the tracking source with structural parentage.',
  '',
  'Use structured edge fields for topology mutations; keep ordinary mentions and feature-reference prose separate from typed relationships. Preserve the existing supersede approval path, reference validation, graph ownership checks, and all other semantic validators.',
  '',
  'Specific guidance returns its existing scoped proof in addition to the shared root proof handshake. A specific guidance read without the root proof returns this root guidance and the root proof in the same response. Topology mutation calls with a missing or mismatched root or scoped proof are still rejected with an error naming the exact guidance call to retry.',
].join('\n');

export function validateAuthoringRootProof(args: {
  toolName: string;
  token: string | undefined;
  required: boolean;
}): string | null {
  if (!args.required) return null;

  const retry = 'get_authoring_guidance()';
  if (!args.token?.trim()) {
    return `${args.toolName} requires ${AUTHORING_ROOT_PROOF_FIELD}. Call ${retry} once, then pass its returned root proof back on this topology-authoring call.`;
  }
  if (args.token.trim() !== AUTHORING_ROOT_PROOF) {
    return `${AUTHORING_ROOT_PROOF_FIELD} does not match the shared authoring proof. Retry ${retry} and pass the returned root proof; proof possession does not replace semantic validation.`;
  }
  return null;
}

/**
 * Return true only when an input actually carries a topology mutation. Empty
 * arrays are treated as omitted so scalar-only edits remain token-free.
 */
export function topologyMutationRequested(input: {
  parentTaskId?: unknown;
  parentEntityId?: unknown;
  parentEntityType?: unknown;
  edges?: ReadonlyArray<unknown>;
  tracks?: unknown;
  groupContext?: unknown;
  diagramElements?: ReadonlyArray<unknown>;
  operations?: ReadonlyArray<unknown>;
  layoutBoundary?: unknown;
  requirementOps?: ReadonlyArray<unknown>;
}): boolean {
  return Boolean(
    input.parentTaskId !== undefined ||
      input.parentEntityId !== undefined ||
      input.parentEntityType !== undefined ||
      input.edges?.length ||
      input.tracks !== undefined ||
      input.groupContext !== undefined ||
      input.diagramElements?.length ||
      input.operations?.length ||
      input.layoutBoundary !== undefined ||
      input.requirementOps?.length,
  );
}
