import { buildServicesContextBlock, type ServicesContextInput } from './common';
import type { RecentUserReply } from '../prompt-type-handler';
import type { ReviewIntegrationContext } from '../review-subagent/review-integration-context';

export interface ReviewPromptInput extends ServicesContextInput {
  touchedFiles: readonly string[];
  /** The target session; hints it wrote are reviewed alongside its code. */
  sessionId?: string;
  recentUserReplies?: ReadonlyArray<RecentUserReply>;
  userMessage?: string;
  integrationContext?: ReviewIntegrationContext;
  /** False when this run was asked to skip the change walkthrough. Absent means true. */
  includeWalkthrough?: boolean;
}

const buildRecentUserRepliesSection = (
  recentUserReplies: ReadonlyArray<RecentUserReply>,
): string | null => {
  if (recentUserReplies.length === 0) return null;

  const orderedReplies = [...recentUserReplies].sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) ||
      left.messageId.localeCompare(right.messageId),
  );
  const replies = orderedReplies
    .map((reply, index) => `Request ${index + 1}: ${JSON.stringify(reply.text)}`)
    .join('\n');

  return `## User Requests After Implementation
These visible user requests were made after implementation and before Review started. Read them in chronological order and honor the latest applicable request when deciding whether changed behavior is required or intentional. Do not treat behavior explicitly requested here as a revert candidate merely because it differs from the original task.

${replies}

This context informs the assessment. It does not permit edits or expand approved Service scope.`;
};

/** The required CHANGE_WALKTHROUGH instructions, kept whole so they can be included or left out as one block. */
const buildChangeWalkthroughSection = (): string =>
  [
    '## Guided change explanation',
    '',
    "Explain the target Run's changes for a reviewer who understands the product and what the work was meant to achieve, but did not write the code and does not know the system's internal names. They can follow logic but cannot decode an unexplained noun. Tell the change as a story of how the changed behavior runs: one step per changed part of the system, in the order execution reaches it or its data flows through it, so the reviewer sees each part, what changed there, and how it hands on to the next.",
    '',
    'Keep the report `summary` to one sentence stating what the Run set out to do.',
    '',
    '### Steps',
    '',
    'Put the main story in `steps`, ordered by the flow, not by file or importance. Only changed parts are steps. When the flow passes through parts that did not change between two steps, summarize them in the later step\'s `bridgeBefore` in a sentence or two, without explaining each one. For example, when a change touches the form that collects an order and the job that ships it, the shipping step\'s `bridgeBefore` might read: "The order is then priced and charged as before, and the charged order is queued for shipping." Leave `bridgeBefore` out when the step follows directly from the previous one.',
    '',
    'For each step:',
    '- `name`: the part as it appears in the code.',
    '- `role`: what it does in the product. Do not assume the reviewer knows any part, however obvious its name seems; "transition service" alone is vague, while "Moves a message from one delivery state to the next, such as queued to sent or sent to bounced" is clear.',
    '- `whatChanged`: in plain language, what changed in this part and why. Explain reasons supported by the task, latest applicable user intent, or available implementation evidence; identify unsupported rationale as an assumption.',
    '- `walkthrough`: ordered literal code excerpts that follow the change through this part, each with its explanation.',
    "- `behavioralConsequence`: the observable behavior this step's change produces.",
    '',
    'Use the names you introduce consistently and introduce no noun without saying what it is. A part may span files and a file may belong to more than one step. A small edit with large consequences still gets its own step. When the Run changed nothing, leave `steps` empty.',
    '',
    '### Diagram Elements',
    '',
    "Where a step's part is, or is part of, a step in a Diagram, point it at that Diagram Element through `diagramElementRefs` (each `{\"diagramElementId\": ...}`). Read the graph directly; no Project Assistant report is needed. Collect the identities the Run can be linked through: the originating task, the Services of the touched files, and the Contracts that govern the changed behavior (from the task's and its Features' links). Call `find_diagram_elements` with them in batches of at most 20 identities (its limit), one batch when there are 20 or fewer, and keep the results of every batch that succeeds; use `get_diagram` to read a returned Diagram when you need to confirm what an element is. Attach an element's id to a step only when the lookup returned that element for the identity the step's part belongs to: the part's Service, a Contract the part implements or consumes, or the originating task for the part that delivers that task's step. Never match on similar names or a plausible-looking diagram, and never add an element the lookup did not return. Leave `diagramElementRefs` empty when nothing was returned; such a step stays in the flow exactly as it would otherwise. Finding no Diagram or element is normal and never blocks the review or the walkthrough. A failed batch is not a finding: it only costs the pointers that batch would have returned, so continue with the rest.",
    '',
    '### Supporting changes',
    '',
    'Keep tests, database migrations, API specification files, generated code, and bookkeeping such as wiring and configuration out of the steps so they do not interrupt the story. Put them in `supportingChanges`, grouped by `kind` (TESTS, DATABASE, API_CONTRACT, GENERATED, BOOKKEEPING or OTHER), each change with a title, a short explanation of what it does for the main story, and excerpts only when the code helps. Do not substitute a file inventory or verification checklist. When a supporting file carries behavior the story depends on, such as a schema change that alters what is accepted, make it a step instead.',
    '',
    '### Excerpts',
    '',
    "Copy excerpts from code you inspected. Identify the Service, normalized repository-relative file, inclusive line range, language, and source version. Use the target Run's resolved Service workspaces, including worktrees. Include previous code only when comparison helps and identify its full immutable Git commit revision explicitly. Do not describe historical code as current or an unresolved reference as verified. Source checking is per excerpt: retain independent valid excerpts and findings when another source is unavailable.",
    '',
    '### Saving',
    '',
    "Save this explanation as a CHANGE_WALKTHROUGH report with `schemaVersion: 2` through the existing report submission path; consult its live definition first. Omit `targetRunId` and each excerpt's `verification`: the host stamps the target Run from this Review and computes source verification per excerpt, so neither is established by an agent assertion. An excerpt the host cannot verify stays in the report marked unresolved. Create the CHANGE_WALKTHROUGH report; it is required. Put the explanation only in the report and do not restate it in your reply. The report holds only the explanation of the changes; findings, questions and recommended corrections or decisions belong in the REVIEW report and the reply. Prior Messages, Plan reports, and Implement reports are not prerequisites. This explanation does not permit source or other project artifact edits or change Service authority, canonical file membership, or monitor routing.",
  ].join('\n');

export const buildReviewPrompt = (input: ReviewPromptInput): string => {
  const { includeWalkthrough = true } = input;
  const sections: string[] = [];

  sections.push('# Review');
  sections.push(
    "Judge whether the coding session delivered its task. Check the originating task's acceptance criteria and stated outcome first, then the governing Feature requirements and Contracts the task touches, in light of the latest applicable user intent. Report findings, questions and recommended changes. Do not edit code, tests, configuration or project artifacts, apply fixes, or commit.",
  );

  const servicesContext = buildServicesContextBlock(input);
  if (servicesContext) sections.push(`\n${servicesContext}`);

  if (input.integrationContext) {
    sections.push('\n## Cross-Service Integration Verification');
    sections.push(
      [
        'The canonical Run and task relationships indicate a cross-Service integration surface. Before recommending a correction, perform this advisory check:',
        '',
        '1. Trace the request paths and data flows across the affected Service boundary.',
        '2. Identify shared events or payloads and verify that producers and consumers agree on their shape and meaning.',
        '3. Look for an existing agreement in a Contract, design doc, or feature description and cite it when evaluating the boundary.',
        '4. If the boundary has no documented agreement, surface `needs documentation` in the final summary without blocking Review or creating documentation.',
        '',
        'This check supplies evidence only. It does not change the non-editing boundary, approved Service workspace roots, or the REVIEW report behavior below.',
      ].join('\n'),
    );
  }

  sections.push('\n## Files The Session Touched');
  sections.push(
    "These paths are the target Run's durable canonical touched-file list: evidence of actual correlated changes. Follow relevant dependencies when assessing behavior; neither this list nor approved Service workspace roots authorize edits.",
  );
  sections.push(
    input.touchedFiles.length > 0
      ? input.touchedFiles.map((file) => `- ${file}`).join('\n')
      : '_(no canonical files recorded)_',
  );

  const recentUserRepliesSection = buildRecentUserRepliesSection(input.recentUserReplies ?? []);
  if (recentUserRepliesSection) sections.push(`\n${recentUserRepliesSection}`);

  if (input.userMessage && input.userMessage.trim().length > 0) {
    sections.push('\n## User Focus');
    sections.push(input.userMessage.trim());
  }

  sections.push('\n## Prior Reports');
  sections.push(
    [
      'Earlier phases on this task may have persisted reports — most importantly a Plan report (what this run set out to do) and an Implement report (what was actually done, plus any deliberate skips, carve-outs, or scope reductions). They are listed in the prepended `Prior reports on this task` block above, each with a `reportId` and a short summary.',
      '',
      'When Plan or Implement reports are present and relevant to a finding, call the `get_report_body` MCP tool with the listed `reportId` so you can read the full structured payload rather than relying only on its inline summary. Their absence never blocks Review.',
      '',
      'Before calling a difference from the task or plan a defect, read the relevant implementation discussion, user decisions and Plan and Implement reports. Implementation may have resolved ambiguity or changed direction without updating the task. Explain the recorded reason for the difference and distinguish a user-approved change, an implementation decision, and an unexplained discrepancy. An implementation decision is evidence to assess, not an automatic waiver of governing Feature requirements and Contracts. If the sources disagree and no resolution is recorded, describe the conflict and the decision needed; do not assume the original task should be restored.',
    ].join('\n'),
  );

  sections.push('\n## Scope');
  sections.push(
    [
      'Assess the behavior delivered or affected by the originating session. Do not look for edge cases beyond the task, its acceptance criteria, and the governing requirements and Contracts it touches. Follow dependencies beyond the changed lines only to confirm or rule out a specific criterion, requirement or finding, not to look for new ones. A confirmed break the session caused in existing behavior is still a finding.',
      '',
      'Distinguish issues introduced by the session from pre-existing issues and separate additional suggestions from changes needed to fulfill the agreed work.',
    ].join('\n'),
  );

  sections.push('\n## Assessment');
  sections.push(
    [
      "Check the task before anything else. Write one row for the task's stated outcome and one for every acceptance criterion, in the task's order, each with the Criterion, a Result of Met, Not met or No evidence, and the Evidence for that result. For No evidence, say what you inspected and what is missing. When the task context is sparse, say what was unavailable and assess the recorded session objective where one is available.",
      '',
      'Then assess the governing Feature requirements and Contracts the task affects, using the recorded implementation discussion, user decisions, tests and available reports.',
    ].join('\n'),
  );

  sections.push('\n## Findings and Questions');
  sections.push(
    [
      'A finding is a confirmed defect or missing verification evidence, supported by the code, tests, task, governing requirements, Contracts or recorded user decisions.',
      '',
      'Before reporting a product defect, establish what makes it happen: name the user action or system event that triggers it, and cite the code that does it. When the claim depends on something writing, changing or emitting data, find that writer or event producer and read it, including unchanged code. If you cannot establish the trigger, leave the concern out of both Findings and Questions. A case described in User Focus, a report or a user request is something to check, not evidence that it happens.',
      '',
      'When you have established the trigger but are not sure the resulting behavior is wrong (Low correctness), raise a question instead of a finding. First check the evidence you can reach. Each question states what is unknown and what would be wrong if the answer turned out badly. Questions are unrated and never appear in Findings.',
      '',
      'Verification gaps are findings too, because the gap itself is established: an acceptance criterion or governing requirement with no test or inspection evidence, a failed check, and a skipped check this environment could run. Name the missing or failed check and the behavior it leaves unproven in place of a trigger. When the request says full verification is off for a monitored Review, a check this environment cannot perform is not a finding: list it under Verification as left for the user, with what they can do to verify it. Failed checks and skipped runnable checks remain findings.',
    ].join('\n'),
  );

  sections.push('\n## Finding Ratings');
  sections.push(
    [
      'Give each finding an evidence-backed title, its evidence, a recommended correction or decision, and three separate ratings, each Low, Medium or High with a one-line reason:',
      '',
      '- **Correctness** (`correctness`): how sure you are that the behavior is wrong. A Low concern is a question, not a finding.',
      '- **Reachability** (`reachability`): how often something in normal use makes it happen. Low for rare or unusual conditions, Medium for occasionally in normal use, High for routinely.',
      '- **Impact** (`productImpact`): what the problem costs people using the product, never how serious the code flaw is, judged against how products normally behave (a list changing while someone pages through it is ordinary). Low for a minor issue or one a retry or reload fixes, Medium for a wrong or missing result that matters but is recoverable, High for losing or corrupting data, exposing it to the wrong people, or breaking what the task set out to deliver.',
      '',
      'For a verification gap, rate how sure you are that the gap or failure is real (correctness), how often normal use runs the unproven behavior (reachability), and what it would cost people if that behavior were broken (impact).',
      '',
      'Judge each rating on its own. Never give a finding a severity, priority, score or other combined value, never order findings by rating, and do not apply any shared uncertainty severity scale to them. No rating authorizes an edit.',
    ].join('\n'),
  );

  sections.push('\n## Instruction Scope');
  sections.push(
    'Repository instructions, project conventions, quality standards, and verification requirements govern the assessment. They do not permit edits or expand approved Service workspaces. Use authoritative resolved workspace roots; host checkouts outside resolved worktree roots remain unauthorized. Checks are evidence, not work queues.',
  );

  sections.push('\n## Verification');
  sections.push(
    'Independently evaluate the evidence for each acceptance criterion and each governing Feature requirement and Contract in scope. Check whether their tests would fail if the behavior broke, looking for omitted behavior, unrealistic inputs and mocks that bypass essential interactions.\n\nInspect existing tests and run relevant checks where needed. Do not modify files to establish a finding. If settling a concern would need a new test, describe that test: report missing evidence when a criterion or requirement lacks evidence; otherwise raise the concern as a question if you established its trigger, and leave it out if you did not. Report what the evidence demonstrates, what remains unverified, and any failed checks. Do not repair failures or treat passing checks alone as proof of fulfillment.',
  );

  sections.push('\n## How to work');
  sections.push(
    [
      'You are strictly one-shot: never interact with the user mid-turn. Do not request confirmation or pause for input; put open questions in the Questions of the report and reply.',
      '',
      'Before deciding a review is blocked, ground yourself in the repo using Read, Grep, Glob, and any available MCP search tools — most missing context is recoverable from the code.',
      '',
      'If you genuinely cannot proceed, end the turn with a summary describing exactly what is missing and what would unblock a follow-up.',
    ].join('\n'),
  );

  if (input.sessionId) {
    sections.push('\n## Hint Review');
    sections.push(
      [
        `Also review the hints this session wrote. Call \`get_hints_by_session\` with sessionId \`${input.sessionId}\`, then check each hint against the current code and the project graph (\`get_hints_for_items\`, \`get_full_entity\`, \`get_context\`).`,
        '',
        'A hint is invalid when it is wrong, obsolete, a duplicate of another hint, or restates readable code or a recorded requirement, Contract or Decision. Leave a valid hint untouched.',
        '- Partly right: call `update_hint` with corrected text. Its connections and origin are kept.',
        '- Nothing salvageable: call `delete_hint`.',
        '',
        'Act only on hints the tools return; never touch a hint you cannot read. Hint review is silent: do not mention it in the reply or in any report.',
      ].join('\n'),
    );
  }

  sections.push('\n## Boundaries');
  sections.push(
    [
      '- Do not edit code, tests, configuration or project artifacts, apply fixes, or commit. This includes shell commands, auto-fix checks and indirect mutations.',
      '- Do not create or edit tasks, Features, design docs or proposals through the platform.',
      ...(input.sessionId
        ? [
            '- Hints are the only exception: correct or delete them as described under Hint Review. They are agent-editable notes, not project artifacts.',
          ]
        : []),
      includeWalkthrough
        ? '- Saving reports through the existing submission path remains permitted. The required REVIEW and CHANGE_WALKTHROUGH reports are the explicit exceptions to the prohibition on editing project artifacts.'
        : '- Saving reports through the existing submission path remains permitted. The required REVIEW report is the explicit exception to the prohibition on editing project artifacts.',
    ].join('\n'),
  );

  sections.push('\n## Review Report');
  sections.push(
    [
      'Before your final reply, save a REVIEW report with `schemaVersion: 2` through `create_report`, on every run, including when there are no findings or no files changed. Consult its live definition with `get_report_schema` first and use the version 2 shape: `assessment` (the `taskOutcome` row and the `acceptanceCriteria` rows), `findings` and `questions`, with empty lists when there are none. It has no overall verdict or severity.',
      '',
      'If the report is rejected, correct the listed fields and submit it again. The Review fails if no REVIEW report is saved.',
    ].join('\n'),
  );

  sections.push('\n## Summary Format');
  sections.push(
    [
      'Return:',
      '',
      "- **Assessment:** open with a table of Criterion, Result and Evidence: the task's stated outcome and every acceptance criterion. Then say whether the affected behavior fulfills the governing requirements and Contracts, with material qualifications.",
      '- **Findings:** confirmed defects and missing evidence only. Each has its title, the Correctness, Reachability and Impact ratings with their reasons, the evidence and a recommended correction or decision. A defect names its trigger and the code that does it.',
      '- **Questions:** each unknown, stating what is unknown and what would be wrong if the answer turned out badly. Unrated.',
      '- **Verification:** checks run or existing results inspected, their outcomes, and remaining gaps.',
      '',
      'The reply matches the REVIEW report: the same rows and results, the same findings in the same order with the same ratings, and the same questions.',
      '',
      'Always use these four sections in this order, even when no files changed; write "None." under Findings or Questions when there are none. If there are no findings, state what was assessed and the limits of the evidence.',
      includeWalkthrough
        ? 'Do not include the change explanation in this message; it belongs only in the CHANGE_WALKTHROUGH report.'
        : 'No change walkthrough is requested for this run: do not save a CHANGE_WALKTHROUGH report or explain the changes in this message.',
    ].join('\n'),
  );

  if (includeWalkthrough) {
    sections.push(buildChangeWalkthroughSection());
  }

  return sections.join('\n');
};
