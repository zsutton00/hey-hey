import uniq from "lodash/uniq.js";
import {
  TaskMonitorFollowUpKind,
  type TaskMonitorFollowUp,
  type TaskMonitorFollowUpAddedEvidence,
} from "../../api";
import { formatMention } from "../../utils/mentionFormatting";
import {
  followUpEvidenceEntries,
  followUpSourceTaskIds,
} from "./followUpSources";

export const FOLLOW_UP_KIND_LABELS: Record<TaskMonitorFollowUpKind, string> = {
  [TaskMonitorFollowUpKind.ProblemFound]: "Problem found",
  [TaskMonitorFollowUpKind.CheckToRun]: "Check to run",
};

export interface FollowUpWorkItemDraft {
  name: string;
  description: string;
}

const singleLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** A mention title ends at the first "]", so brackets can't appear inside it. */
const mentionTitle = (title: string) =>
  singleLine(title).replace(/\[/g, "(").replace(/\]/g, ")");

function evidenceLine(evidence: TaskMonitorFollowUpAddedEvidence): string {
  const summary = singleLine(evidence.summary);
  const target = evidence.messageId
    ? {
        entityType: "message",
        entityId: evidence.messageId,
        entityName: "session message",
      }
    : evidence.agentSessionId
      ? {
          entityType: "agent_session",
          entityId: evidence.agentSessionId,
          entityName: "session",
        }
      : null;

  return target ? `${summary} · ${formatMention(target)}` : summary;
}

/**
 * One follow-up as a Markdown list item holding everything it recorded, with
 * every source Task and piece of evidence as mentions.
 */
export function formatFollowUpEntry(
  followUp: TaskMonitorFollowUp,
  sourceTaskName: (taskId: string) => string | null,
): string {
  const sources = followUpSourceTaskIds(followUp).map((taskId) => {
    const name = sourceTaskName(taskId);
    return name
      ? formatMention({
          entityType: "task",
          entityId: taskId,
          entityName: mentionTitle(name),
        })
      : "A task outside this monitor's selection";
  });
  const evidence = followUpEvidenceEntries(followUp).map(evidenceLine);
  const evidenceLines =
    evidence.length === 1
      ? [`  - Evidence: ${evidence[0]}`]
      : ["  - Evidence:", ...evidence.map((line) => `    - ${line}`)];

  return [
    `- **${FOLLOW_UP_KIND_LABELS[followUp.kind]}:** ${singleLine(followUp.summary)}`,
    `  - Why it didn't block: ${singleLine(followUp.whyNotBlocking)}`,
    `  - Settled when: ${singleLine(followUp.settledBy)}`,
    `  - ${sources.length === 1 ? "Source Task" : "Source Tasks"}: ${sources.join(", ")}`,
    ...evidenceLines,
  ].join("\n");
}

/**
 * The title and description a Bug or Task starts from, taken only from what the
 * follow-ups recorded.
 */
export function buildFollowUpWorkItemDraft(
  followUps: readonly TaskMonitorFollowUp[],
  sourceTaskName: (taskId: string) => string | null,
): FollowUpWorkItemDraft {
  const taskCount = uniq(followUps.flatMap(followUpSourceTaskIds)).length;
  const intro = `Found by Task Monitor on ${String(taskCount)} ${taskCount === 1 ? "Task" : "Tasks"}.`;

  const entries = followUps.map((followUp) =>
    formatFollowUpEntry(followUp, sourceTaskName),
  );

  return {
    name: singleLine(followUps[0]?.summary ?? ""),
    description: `${intro}\n\n${entries.join("\n")}`,
  };
}
