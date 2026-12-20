import uniq from "lodash/uniq.js";
import type {
  TaskMonitorFollowUp,
  TaskMonitorFollowUpAddedEvidence,
} from "../../api";

/**
 * Every Task a follow-up came from: the one it was first recorded for, then
 * each Task the monitor later found it on.
 */
export function followUpSourceTaskIds(
  followUp: Pick<TaskMonitorFollowUp, "sourceTaskId" | "addedEvidence">,
): string[] {
  return uniq([
    followUp.sourceTaskId,
    ...(followUp.addedEvidence ?? []).map(({ sourceTaskId }) => sourceTaskId),
  ]);
}

/** Every piece of evidence for a follow-up, oldest first, each with its Task. */
export function followUpEvidenceEntries(
  followUp: Pick<
    TaskMonitorFollowUp,
    "sourceTaskId" | "evidence" | "addedEvidence"
  >,
): TaskMonitorFollowUpAddedEvidence[] {
  return [
    { ...followUp.evidence, sourceTaskId: followUp.sourceTaskId },
    ...(followUp.addedEvidence ?? []),
  ];
}
