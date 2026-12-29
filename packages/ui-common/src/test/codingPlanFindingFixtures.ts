import type { CodingPlanDiscrepancy } from "../api";

/**
 * Findings captured from saved plans, one per recorded state. Source IDs are
 * replaced and the user's own words are paraphrased.
 */
export const savedPlanFindings = {
  open: {
    findingId: "feature-launch-entry-point",
    category: "implementation",
    disposition: "open",
    severity: "medium",
    sourceRef: { sourceType: "task", sourceId: "source-task" },
    sourceField: "description",
    sourceExcerpt: "Confirm that a session can start on a Feature.",
    discrepancyText:
      "The Feature page has no coding-sessions tab or launch control.",
    reasoning: "Add a Coding sessions tab to the Feature page.",
    implementationFollowThrough:
      "Add the tab using the existing launch component.",
  },
  accepted: {
    findingId: "single-agent-instead-of-analyze-iterate",
    category: "project_context",
    disposition: "accepted",
    severity: "low",
    sourceRef: { sourceType: "task", sourceId: "source-task" },
    sourceField: "description",
    sourceExcerpt: "Put the new handlers in their own folder.",
    discrepancyText: "The plan builds one handler instead of two.",
    reasoning: "Follow the user's direction for one agent.",
    userDirection: "Use one agent.",
    implementationFollowThrough: "Cover the opening turn with a test.",
  },
  answeredAsBehaviorChange: {
    findingId: "review-machine-switch",
    category: "implementation",
    disposition: "changes_existing_behavior",
    severity: "low",
    sourceRef: { sourceType: "task", sourceId: "source-task" },
    sourceField: "sections.acceptanceCriteria",
    sourceExcerpt: "A review runs on exactly the selected machine.",
    discrepancyText: "Today an open review can move to another machine.",
    reasoning: "Hold the review to its chosen machine.",
    userDirection: "Remove anything that changes machines in the middle.",
    implementationFollowThrough: "Verify follow-ups keep the machine.",
  },
  behaviorChange: {
    findingId: "commit-report-existing-origin",
    category: "project_context",
    disposition: "changes_existing_behavior",
    severity: "low",
    sourceRef: { sourceType: "task", sourceId: "source-task" },
    sourceField: "description",
    sourceExcerpt: "Commit execution is accompanied by a durable report.",
    discrepancyText: "A commit report will now also link an existing commit.",
    reasoning: "Mark those entries as existing.",
    implementationFollowThrough: "Check every reader of commit entries.",
  },
} satisfies Record<string, CodingPlanDiscrepancy>;
