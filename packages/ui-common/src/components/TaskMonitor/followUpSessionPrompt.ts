import type { TaskMonitorFollowUp } from "../../api";
import { buildFollowOnPrompt } from "../FollowOnSession/followOnLaunch";
import { formatFollowUpEntry } from "./followUpWorkItemDraft";

const INSTRUCTION = [
  "While it ran this work, the Task Monitor recorded the follow-ups below. Address these follow-ups and only these.",
  "Run each check to run and report what it showed; fix each problem found and check that its evidence no longer holds. Leave other issues, including related ones, alone. If you notice another issue, mention it in your reply instead of fixing it.",
].join(" ");

/** The opening message: what to do, every selected follow-up, then the notes. */
export const buildFollowUpSessionPrompt = ({
  followUps,
  sourceTaskName,
  notes,
  notesHeading,
}: {
  followUps: readonly TaskMonitorFollowUp[];
  sourceTaskName: (taskId: string) => string | null;
  notes: string;
  notesHeading: string;
}): string =>
  buildFollowOnPrompt({
    instruction: INSTRUCTION,
    items: [
      followUps
        .map((item) =>
          formatFollowUpEntry(item, sourceTaskName(item.sourceTaskId)),
        )
        .join("\n"),
    ],
    notes,
    notesHeading,
  });
