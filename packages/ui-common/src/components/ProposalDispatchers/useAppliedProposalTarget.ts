import { useEffect, useState } from "react";
import {
  WorkItemChangeSetMaterializationState,
  type ProposalResponseDto,
} from "../../api";
import { proposalsClient } from "../../clients/serviceClients";
import { logger } from "../../utils/logger";
import { getEntry, setNewEntityId } from "./proposalSelectedStateCache";
import { isPlaceholderEntityId } from "./types";

const RESOLVE_INTERVAL_MS = 3000;
const MAX_SETTLED_ATTEMPTS = 5;

export interface AppliedProposalTarget {
  /** The created entity id, or the placeholder while it is still unknown. */
  entityId: string;
  /** The freshest materialization progress seen for the proposal. */
  materialization: ProposalResponseDto["materialization"];
  /**
   * The created entity once application has finished, or null. Proposals from
   * before progress was recorded have none, and finished when approved.
   */
  createdEntityId: string | null;
  /** True while an applied proposal's created entity id is still being looked up. */
  resolving: boolean;
}

function isApplicationInProgress(
  materialization: ProposalResponseDto["materialization"],
): boolean {
  return (
    materialization !== undefined &&
    materialization.state !== WorkItemChangeSetMaterializationState.Published
  );
}

/** Application is still running. A failed one waits for a person to retry it. */
function isApplicationRunning(
  materialization: ProposalResponseDto["materialization"],
): boolean {
  return (
    materialization?.state === WorkItemChangeSetMaterializationState.Queued ||
    materialization?.state === WorkItemChangeSetMaterializationState.Applying
  );
}

/**
 * A CREATE proposal carries a placeholder target until application assigns
 * the real entity id, and the copy a card was rendered from is not refreshed
 * when it is approved. Once applied, this reads the id from the in-memory
 * proposal cache or re-fetches the proposal until the id arrives. Reads made
 * while application is still in progress do not count toward giving up.
 */
export function useAppliedProposalTarget(
  proposal: ProposalResponseDto,
  applied: boolean,
): AppliedProposalTarget {
  const [resolvedEntityId, setResolvedEntityId] = useState(
    () => getEntry(proposal.id)?.newEntityId ?? proposal.targetEntityId,
  );
  const [latestMaterialization, setLatestMaterialization] = useState<
    ProposalResponseDto["materialization"] | null
  >(null);
  const [settledAttempts, setSettledAttempts] = useState(0);
  const [reads, setReads] = useState(0);

  const entityId = isPlaceholderEntityId(proposal.targetEntityId)
    ? resolvedEntityId
    : proposal.targetEntityId;
  const materialization =
    latestMaterialization === null
      ? proposal.materialization
      : latestMaterialization;
  const resolving =
    applied &&
    isPlaceholderEntityId(entityId) &&
    settledAttempts < MAX_SETTLED_ATTEMPTS;

  // An id can be assigned before application finishes, so the progress is
  // followed until it has.
  const following =
    resolving ||
    (applied &&
      !isPlaceholderEntityId(entityId) &&
      isApplicationRunning(materialization) &&
      settledAttempts < MAX_SETTLED_ATTEMPTS);
  const isFinished =
    applied &&
    !isPlaceholderEntityId(entityId) &&
    !isApplicationInProgress(materialization);

  useEffect(() => {
    if (!following) {
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const response = await proposalsClient.getProposal({
          organizationId: proposal.organizationId,
          projectId: proposal.projectId,
          proposalId: proposal.id,
        });
        const updated = response.data.data;
        if (!updated) {
          throw new Error("Proposal read returned no proposal");
        }
        if (!isPlaceholderEntityId(updated.targetEntityId)) {
          setResolvedEntityId(updated.targetEntityId);
          setNewEntityId(proposal.id, updated.targetEntityId);
          setLatestMaterialization(updated.materialization);
          setReads((count) => count + 1);
          return;
        }

        setLatestMaterialization(updated.materialization);
        if (isApplicationInProgress(updated.materialization)) {
          setReads((count) => count + 1);
          return;
        }
      } catch (error) {
        logger.warn("api", "Applied proposal target lookup failed", {
          proposalId: proposal.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      setSettledAttempts((count) => count + 1);
    }, RESOLVE_INTERVAL_MS);

    return () => clearTimeout(timer);
  }, [
    following,
    reads,
    settledAttempts,
    proposal.id,
    proposal.organizationId,
    proposal.projectId,
  ]);

  return {
    entityId,
    materialization,
    createdEntityId: isFinished ? entityId : null,
    resolving,
  };
}
