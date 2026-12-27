import { ProposalAction, TargetEntityType } from "../../api";
import type { ProposalResponseDto } from "../../api";
import { resolveProposalTaskType } from "./proposalHeaderType";
import { getCreatedGraphRootType, isWorkItemGraphProposal } from "./types";

/** The item an approved proposal created. */
export type CreatedItem =
  | { kind: "designDoc"; id: string }
  | {
      kind: "workItem";
      id: string;
      /** The type the proposal gave it; the item's own type wins once it is read. */
      typeKey: string | undefined;
    };

/**
 * The item a proposal created under `id`, or null when it created none: an edit
 * or deletion, a change to an existing item's graph, or something that is not
 * an item, such as a work-item type.
 */
export const getCreatedItem = (
  proposal: ProposalResponseDto,
  id: string,
): CreatedItem | null => {
  if (isWorkItemGraphProposal(proposal)) {
    const typeKey = getCreatedGraphRootType(proposal.updates);
    return typeKey === undefined ? null : { kind: "workItem", id, typeKey };
  }

  if (proposal.action !== ProposalAction.Create) {
    return null;
  }

  switch (proposal.targetEntityType) {
    case TargetEntityType.Task:
      return {
        kind: "workItem",
        id,
        typeKey: resolveProposalTaskType(proposal),
      };
    case TargetEntityType.DesignDoc:
      return { kind: "designDoc", id };
    default:
      return null;
  }
};
