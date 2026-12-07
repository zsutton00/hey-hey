import {
  TaskMonitorFollowUpState,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorFollowUp,
} from "../../api";

export type TaskMonitorFollowUpResolution = Required<
  Pick<TaskMonitorFollowUp, "id" | "resolvedAt" | "resolvedBy">
> & {
  // CONVERTED is recorded by the server when the proposal is approved.
  state: Extract<TaskMonitorFollowUpState, "DONE" | "DISMISSED">;
};

/**
 * The definition with one open follow-up marked Done or Dismissed, and nothing
 * else changed. Apply it to a fresh read and save it with that read's
 * `contentRevision`, reapplying if the save is refused as out of date. A
 * pending proposal on the follow-up is let go.
 */
export const resolveTaskMonitorFollowUp = (
  definition: TaskMonitorExecutionDefinition,
  resolution: TaskMonitorFollowUpResolution,
): TaskMonitorExecutionDefinition => {
  const { id, state, resolvedAt, resolvedBy } = resolution;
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
    state,
    resolvedAt,
    resolvedBy,
  };

  return {
    ...definition,
    followUps: definition.followUps?.map((followUp) =>
      followUp.id === id ? resolved : followUp,
    ),
  };
};
