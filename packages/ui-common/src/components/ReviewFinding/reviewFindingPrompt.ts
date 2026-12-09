import { buildFollowOnPrompt } from "../FollowOnSession/followOnLaunch";

/**
 * The first message of the new session: only the chosen finding and the
 * person's notes. The rest of the report is left out so the agent fixes this
 * finding rather than whatever else the review mentioned.
 */
export const buildReviewFindingPrompt = ({
  finding,
  notes,
  notesHeading,
}: {
  finding: string;
  notes: string;
  notesHeading: string;
}): string =>
  buildFollowOnPrompt({
    instruction: [
      "A review of this task's work found the problem below. Fix this finding and only this finding.",
      "Apply the Correction it describes, check that the Evidence no longer holds, and leave other issues, including related ones, alone. If you notice another issue, mention it in your reply instead of fixing it.",
    ].join(" "),
    items: [finding],
    notes,
    notesHeading,
  });
