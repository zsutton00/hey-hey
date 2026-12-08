import uniq from "lodash/uniq.js";
import { TaskMonitorFollowUpKind, type TaskMonitorFollowUp } from "../../api";
import { formatMention } from "../../utils/mentionFormatting";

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

function evidenceLine({ evidence }: TaskMonitorFollowUp): string {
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
 * its source Task and evidence as mentions.
 */
export function formatFollowUpEntry(
  followUp: TaskMonitorFollowUp,
  sourceTaskName: string | null,
): string {
  const source = sourceTaskName
    ? formatMention({
        entityType: "task",
        entityId: followUp.sourceTaskId,
        entityName: mentionTitle(sourceTaskName),
      })
    : "A task outside this monitor's selection";

  return [
    `- **${FOLLOW_UP_KIND_LABELS[followUp.kind]}:** ${singleLine(followUp.summary)}`,
    `  - Why it didn't block: ${singleLine(followUp.whyNotBlocking)}`,
    `  - Settled when: ${singleLine(followUp.settledBy)}`,
    `  - Source Task: ${source}`,
    `  - Evidence: ${evidenceLine(followUp)}`,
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
  const taskCount = uniq(followUps.map((item) => item.sourceTaskId)).length;
  const intro = `Found by Task Monitor on ${String(taskCount)} ${taskCount === 1 ? "Task" : "Tasks"}.`;

  const entries = followUps.map((followUp) =>
    formatFollowUpEntry(followUp, sourceTaskName(followUp.sourceTaskId)),
  );

  return {
    name: singleLine(followUps[0]?.summary ?? ""),
    description: `${intro}\n\n${entries.join("\n")}`,
  };
}
