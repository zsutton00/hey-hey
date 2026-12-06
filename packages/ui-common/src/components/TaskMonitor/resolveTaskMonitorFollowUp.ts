import {
  TaskMonitorFollowUpState,
  type TaskMonitorExecutionDefinition,
  type TaskMonitorFollowUp,
} from "../../api";

/**
 * The definition with one open follow-up marked Done or Dismissed, and nothing
 * else changed. Apply it to a fresh read and save it with that read's
 * `contentRevision`, reapplying if the save is refused as out of date.
 */
export const resolveTaskMonitorFollowUp = (
  definition: TaskMonitorExecutionDefinition,
  resolution: Required<
    Pick<TaskMonitorFollowUp, "id" | "resolvedAt" | "resolvedBy">
  > & {
    // CONVERTED is recorded by the server when the proposal is approved.
    state: Extract<TaskMonitorFollowUpState, "DONE" | "DISMISSED">;
  },
): TaskMonitorExecutionDefinition => {
  const { id, state, resolvedAt, resolvedBy } = resolution;
  const target = definition.followUps?.find((followUp) => followUp.id === id);
  if (!target) {
    throw new Error(`Follow-up ${id} is not saved on this Task Monitor.`);
  }
  if (target.state !== TaskMonitorFollowUpState.Open) {
    throw new Error(`Follow-up ${id} was already resolved as ${target.state}.`);
  }

  return {
    ...definition,
    followUps: definition.followUps?.map((followUp) =>
      followUp.id === id
        ? { ...followUp, state, resolvedAt, resolvedBy }
        : followUp,
    ),
  };
};
