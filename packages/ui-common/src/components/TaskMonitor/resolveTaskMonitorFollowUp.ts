import {
  TaskMonitorFollowUpState,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorFollowUp,
} from "../../api";

type Resolution = Required<
  Pick<TaskMonitorFollowUp, "resolvedAt" | "resolvedBy">
> &
  Pick<TaskMonitorFollowUp, "resolutionNote"> & {
    // CONVERTED is recorded by the server when the proposal is approved.
    state: Extract<TaskMonitorFollowUpState, "DONE" | "DISMISSED">;
  };

export type TaskMonitorFollowUpResolution = Resolution & { id: string };
export type TaskMonitorFollowUpResolutionRequest = Resolution &
  ({ id: string } | { ids: readonly string[] });

/**
 * Apply a resolution to the latest definition before a revision-checked save.
 * Batch actions skip items that are already resolved or awaiting a proposal.
 * The existing single-card action can resolve a pending item and clear its link.
 */
export const resolveTaskMonitorFollowUp = (
  definition: TaskMonitorExecutionDefinition,
  resolution: TaskMonitorFollowUpResolutionRequest,
): TaskMonitorExecutionDefinition => {
  if ("ids" in resolution) {
    const ids = new Set(resolution.ids);
    const { ids: _ids, ...outcome } = resolution;
    let changed = false;
    const followUps = definition.followUps?.map((followUp) => {
      if (!ids.has(followUp.id) || !isSelectableFollowUp(followUp)) {
        return followUp;
      }
      changed = true;
      return { ...followUp, ...outcome };
    });
    return changed ? { ...definition, followUps } : definition;
  }

  const { id, ...outcome } = resolution;
  const target = definition.followUps?.find((followUp) => followUp.id === id);
  if (!target) {
    throw new Error(`Follow-up ${id} is not saved on this Task Monitor.`);
  }
  if (target.state !== TaskMonitorFollowUpState.Open) {
    throw new Error(`Follow-up ${id} was already resolved as ${target.state}.`);
  }

  // A follow-up waiting on a proposal stops waiting once it is resolved here;
  // DONE and DISMISSED never point at a proposal.
  const { proposalId: _proposalId, ...unchanged } = target;
  const resolved: TaskMonitorFollowUp = {
    ...unchanged,
    ...outcome,
  };

  return {
    ...definition,
    followUps: definition.followUps?.map((followUp) =>
      followUp.id === id ? resolved : followUp,
    ),
  };
};

/** Points the follow-ups that are still open and unclaimed at a proposal. */
export function linkTaskMonitorFollowUps(
  definition: TaskMonitorExecutionDefinition,
  ids: readonly string[],
  proposalId: string,
): TaskMonitorExecutionDefinition {
  let changed = false;
  const followUps = definition.followUps?.map((followUp) => {
    if (!ids.includes(followUp.id) || !isSelectableFollowUp(followUp)) {
      return followUp;
    }
    changed = true;
    return { ...followUp, proposalId };
  });
  return changed ? { ...definition, followUps } : definition;
}

export function isSelectableFollowUp(followUp: TaskMonitorFollowUp): boolean {
  return (
    followUp.state === TaskMonitorFollowUpState.Open && !followUp.proposalId
  );
}
