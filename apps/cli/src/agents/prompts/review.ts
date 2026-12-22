import type { ReviewDesignCandidates } from '../review-subagent/review-design-candidates';
import {
  buildServicesContextBlock,
  MINOR_PROBLEM_DEFINITION,
  type ServicesContextInput,
} from './common';
import type { RecentUserReply } from '../prompt-type-handler';
import type { ReviewIntegrationContext } from '../review-subagent/review-integration-context';
import type { ReviewFulfilledRequirements } from '../review-subagent/review-fulfilled-requirements';
import type { ReviewRequirementTests } from '../review-subagent/review-requirement-tests';
import type { ReviewPlacement } from '../review-subagent/review-placement';

export interface ReviewPromptInput extends ServicesContextInput {
  touchedFiles: readonly string[];
  /** The target session; hints it wrote are reviewed alongside its code. */
  sessionId?: string;
  recentUserReplies?: ReadonlyArray<RecentUserReply>;
  userMessage?: string;
  integrationContext?: ReviewIntegrationContext;
  /** Absent when the session has no originating task. */
  designCandidates?: ReviewDesignCandidates;
  fulfilledRequirements?: ReviewFulfilledRequirements;
  /** The facts for the recorded links; absent when there are none. */
  requirementTests?: ReviewRequirementTests;
  /** Absent when the session has no originating task. */
  placement?: ReviewPlacement;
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

/** How a delivered requirement is judged. */
const REQUIREMENT_ROW_RULES = [
  "- Judge this task's contribution. Work out from the task which part of the requirement it is responsible for, then verify that part: Met when evidence shows it is delivered, Not met when evidence establishes it is missing or wrong in more than a minor way, No evidence when you could not verify it. A missing Requirement Test never changes the result; it is noted in the evidence, as described below.",
  '- A requirement can have other fulfillers. Do not assume this task delivers the whole requirement, and do not count a part other work supplies against it. In the evidence, say what this task covers and what other work supplies; on a Not met row, put this after what is missing or wrong and its cause.',
  '- A recorded link is not evidence that the requirement is delivered.',
  '- A Not met or No evidence row is not by itself a finding; file one only for a demonstrated defect with its trigger.',
].join('\n');

/** How a missing, waiting or weak Requirement Test shows up in a requirement's row. */
const REQUIREMENT_TEST_RULES = [
  'A delivered requirement also needs a Requirement Test: a plain-language Test item in Hey Hey that a person or agent can run again. These are separate from the automated tests in the code, which you assess under Verification. Neither stands in for the other.',
  '- No Test lists the requirement and no choice covers it: judge the result on the behavior alone and say on the row, as a heads-up, that no Test checks it yet. When the behavior is delivered the row is Met, for example: "No Requirement Test checks this yet. To the best of my knowledge the behavior is delivered: ...". When you could not verify the behavior it is No evidence, with the same note. When the behavior is missing or wrong it is Not met: begin with that, then add that no Test checks it either.',
  "- `testsNotWanted` is a person's choice to go without Tests: never report a Test as missing. `testsNotWantedForPart` covers only the part of the Service it names: it applies when this requirement's work falls wholly inside that part. When some of the work is outside or you cannot tell, still note a missing Test.",
  '- A Test with `awaitingApproval` counts as present. Say in the evidence that it is awaiting approval.',
  "- Read each listed Test's steps and expected outcome: `get_full_entity` for a Test, `get_proposal` for one awaiting approval and for `pendingChanges`. When they would not show whether the requirement holds, name the Test in the evidence and say what it misses. That alone does not change the result.",
  '- Only requirements need Tests. A Mockup, Diagram or Diagram Element that no Test checks never counts against the work.',
  '- A missing or weak Test is not a finding or a question. It is noted only on the row of its requirement, not the task outcome or an acceptance criterion that does not ask for it. Never create, edit or run a Requirement Test.',
].join('\n');

/** For requirements Review names itself, or whose Tests could not be read. */
const FIND_REQUIREMENT_TESTS =
  "For every requirement you check whose `tests` is not listed here, call `read_requirement_tests` with its Feature and requirement IDs. It includes Tests awaiting approval, which search does not return. A Test's own list of checked items decides whether it checks the requirement. If the Tests cannot be read, say so in the evidence and judge the row on the behavior alone; do not report a Test as missing. If only a choice to go without Tests could not be read, still note a missing Test, and say the choice could not be read.";

const buildRequirementTestRules = (
  requirementTests: ReviewRequirementTests | undefined,
): string => {
  const { failures = [], unreadableTests = [] } = requirementTests ?? {};
  const lines = ['### Requirement Tests', REQUIREMENT_TEST_RULES, '', FIND_REQUIREMENT_TESTS];

  if (failures.length > 0) {
    lines.push('', ...failures);
  }
  if (unreadableTests.length > 0) {
    lines.push(
      '',
      `What these Tests check could not be read: ${unreadableTests.join(', ')}. Read them before reporting a Test as missing.`,
    );
  }

  return lines.join('\n');
};

const NO_REQUIREMENT_ROWS = 'save `assessment.featureRequirements` as an empty array';

const JUDGE_DELIVERED_REQUIREMENTS = `Judge which Feature requirements this work delivers from the task, the Features around it and the changes themselves, on any Feature. Include one the task set out to deliver and missed. A requirement that names the task in fulfilledBy is a starting point: the work may not deliver it, and may deliver others. After the task outcome and acceptance criteria, save exactly one \`assessment.featureRequirements\` row for each requirement you judge the work delivers, copying featureId, featureName, requirementId and requirement exactly. When you cannot tell whether the work delivers a requirement, give it no row and raise an unrated Question that names its Feature and statement. When you judge that the work delivers none, ${NO_REQUIREMENT_ROWS}. If you cannot read requirements you need, say so in the reply.`;

/** How to judge which requirements were delivered, with the recorded links to start from. */
const buildDeliveredRequirementsSection = (
  fulfilled: ReviewFulfilledRequirements | undefined,
  requirementTests: ReviewRequirementTests | undefined,
): string => {
  const heading = '## Feature Requirements This Work Delivers';

  if (!fulfilled) {
    return `${heading}\nThis session has no originating task: ${NO_REQUIREMENT_ROWS}.`;
  }

  const sections = [heading, JUDGE_DELIVERED_REQUIREMENTS, '', REQUIREMENT_ROW_RULES, ''];

  if (fulfilled.status === 'unavailable') {
    sections.push(
      `The platform could not list the requirements that name the originating task \`${fulfilled.taskId}\` in fulfilledBy (${fulfilled.cause}). Say in the reply that the recorded links could not be read.`,
    );
  } else if (fulfilled.requirements.length > 0) {
    const rows = fulfilled.requirements.map(({ featureId, featureName, requirement }) => ({
      featureId,
      featureName,
      requirementId: requirement.id,
      requirement: requirement.statement,
      otherFulfillers: requirement.fulfilledBy.filter(
        (citation) => citation.entityId !== fulfilled.taskId,
      ),
      designedBy: requirement.designedBy,
      contracts: requirement.contracts,
      ...requirementTests?.byRequirementId[requirement.id],
    }));
    sections.push(
      `Recorded links: these requirements name the originating task \`${fulfilled.taskId}\` in fulfilledBy.`,
      '',
      '```json',
      JSON.stringify(rows, null, 2),
      '```',
    );
  } else if (fulfilled.unreadableFeatures.length === 0) {
    sections.push('No current Feature requirement names the originating task in fulfilledBy.');
  }

  if (fulfilled.status === 'loaded' && fulfilled.unreadableFeatures.length > 0) {
    sections.push(
      '',
      'The requirements of these Features mention the task but could not be read. Read them if you can, and name any you could not read in the reply:',
      ...fulfilled.unreadableFeatures.map(
        ({ featureId, featureName, reason }) =>
          `- ${JSON.stringify(featureName)} (\`${featureId}\`): ${reason}`,
      ),
    );
  }

  sections.push('', buildRequirementTestRules(requirementTests));

  return sections.join('\n');
};

const PLACEMENT_RULES = [
  'Open the REVIEW report with `placement`, shown above the assessment as "Where this fits". It explains where the reviewed work sits and never judges it: results stay in the assessment, findings and questions in their lists. Write each line as one to three plain sentences, mentioning recorded entities as `@[type:id|title]`. Leave out a line the project does not record; never guess.',
  '- `plan`: the Plan and stage with its position, what the stage delivers, and what this work makes possible for later stages. For example: "Stage 2 of 3 of the Self-serve refunds plan, which lets support staff approve refunds. Stage 3, the customer refund form, relies on the approval step this work adds."',
  '- `feature`: the Feature the work belongs to and the requirements it helps deliver.',
  "- `connectsTo`: the other Features, Services or Contracts the change touches or hands on to, from the code you traced and the task's links.",
].join('\n');

const describePlan = ({ plan, stage, stages }: NonNullable<ReviewPlacement['plan']>): string[] => {
  const position = stages.findIndex(({ id }) => id === stage.id);
  const order = stages.map(
    ({ id, name }, index) =>
      `${String(index + 1)}. ${JSON.stringify(name)} (\`${id}\`)${index === position ? ' (this stage)' : ''}`,
  );

  return [
    `Plan: ${JSON.stringify(plan.name)} (\`${plan.id}\`). Stage: ${JSON.stringify(stage.name)} (\`${stage.id}\`)${position >= 0 ? `, stage ${String(position + 1)} of ${String(stages.length)}` : ''}.`,
    ...(stage.goal ? [`Stage goal: ${JSON.stringify(stage.goal)}`] : []),
    ...(order.length > 0 ? ['Stages in dependency order:', ...order] : []),
  ];
};

/** The recorded placement of the originating item, and how to write Where this fits from it. */
const buildPlacementSection = (placement: ReviewPlacement | undefined): string => {
  const heading = '## Where This Fits';

  if (!placement) {
    return `${heading}\n${PLACEMENT_RULES}\n\nThis session has no originating task, so it has no Plan or Feature placement. Save \`goal\` with what the session set out to do, and \`connectsTo\` when the change touches other parts.`;
  }

  const recorded: string[] = [];
  if (placement.plan) {
    recorded.push(...describePlan(placement.plan));
  }
  if (placement.feature) {
    const { id, name, description } = placement.feature;
    recorded.push(
      `Feature: ${JSON.stringify(name)} (\`${id}\`)${description ? `: ${JSON.stringify(description)}` : ''}. Which of its requirements the work delivers is judged under Feature Requirements This Work Delivers.`,
    );
  }

  const failed = placement.unavailable.map(
    ({ part, cause }) =>
      `- ${part} could not be loaded (${cause}). Read it with get_context if you can; otherwise leave that line out.`,
  );
  const readSucceeded = !placement.unavailable.some(({ part }) => part === 'Plan and Feature');
  if (readSucceeded && !placement.plan) {
    recorded.push('The originating task is in no Plan stage: leave `plan` out.');
  }

  return [heading, PLACEMENT_RULES, '', ...recorded, ...failed].join('\n');
};

/** The required CHANGE_WALKTHROUGH instructions, kept whole so they can be included or left out as one block. */
const buildChangeWalkthroughSection = (designs?: ReviewDesignCandidates): string =>
  [
    '## Guided change explanation',
    '',
    "Explain the target Run's changes for a reviewer who understands the product and what the work was meant to achieve, but did not write the code and does not know the system's internal names. Tell the change as a story of how the changed behavior runs: one step per changed part of the system, in the order execution reaches it or its data flows through it, so the reviewer sees each part, what changed there, and how it hands on to the next.",
    '',
    "Open the report `summary` with what the Run set out to do and where that work fits, in two to four sentences: a short form of the REVIEW report's `placement`. Each step still explains its own part's role.",
    '',
    '### Design context',
    '',
    'Trace the changed behavior first. Before writing steps, open the candidates that may explain a changed part: use get_diagram for Diagrams and get_full_entity for Mockups. A bounded Diagram read can omit stored topology, even when a category is empty. Keep any independent evidence when a read fails and continue when no design is available.',
    ...(designs?.items.map(({ id, type, name }) => `- ${type} ${JSON.stringify(name)} (${id})`) ??
      []),
    ...(designs?.failures.map(
      ({ source, cause }) => `- Read unavailable for ${source}: ${JSON.stringify(cause)}`,
    ) ?? []),
    '',
    '### Diagram Elements',
    '',
    "Where a step's part is, or is part of, a step in a Diagram, point it at that Diagram Element through `diagramElementRefs` (each `{\"diagramElementId\": ...}`). Read the graph directly; no Project Assistant report is needed. Collect the identities the Run can be linked through: the originating task, the Services of the touched files, and the Contracts that govern the changed behavior (from the task's and its Features' links). Call `find_diagram_elements` with them in batches of at most 20 identities (its limit), one batch when there are 20 or fewer, and keep the results of every batch that succeeds; use `get_diagram` to read a returned Diagram when you need to confirm what an element is. Attach an element's id to a step only when the lookup returned that element for the identity the step's part belongs to: the part's Service, a Contract the part implements or consumes, or the originating task for the part that delivers that task's step. Never match on similar names or a plausible-looking diagram, and never add an element the lookup did not return. Leave `diagramElementRefs` empty when nothing was returned; such a step stays in the flow exactly as it would otherwise. Finding no Diagram or element is normal and never blocks the review or the walkthrough. A failed batch is not a finding: it only costs the pointers that batch would have returned, so continue with the rest.",
    '',
    'After verifying the Diagram Elements, call list_linked_work_items for those elements (entityType TASK), using FULFILLED_BY, workItemTypes [STANDARD], statusMeaning COMPLETED, sortBy completedAt, sortDir desc, limit 3, and includeSamePart true. Use only returned Tasks for the step’s own elements, excluding the reviewed session’s originating task. Keep a failed read local to that element and continue writing.',
    '',
    '### Steps',
    '',
    'Put the main story in `steps`, ordered by the flow, not by file or importance. Only changed parts are steps. When the flow passes through parts that did not change between two steps, summarize them in the later step\'s `bridgeBefore` in a sentence or two, without explaining each one. For example, when a change touches the form that collects an order and the job that ships it, the shipping step\'s `bridgeBefore` might read: "The order is then priced and charged as before, and the charged order is queued for shipping." Leave `bridgeBefore` out when the step follows directly from the previous one.',
    '',
    'For each step:',
    '- `name`: the part as it appears in the code.',
    '- `role`: the job this class, method or utility does in the system: what gives it input, what it does with it, what it hands on to, and why.',
    '- `designRefs`: optional `{"workItemId": ...}` entries from the opened candidates. Link a Mockup where it helps show the part. Link a whole Diagram only where the element close-ups do not give enough context.',
    '- `recentTaskRefs`: up to three optional `{"workItemId": ...}` entries from the verified elements’ Recent Tasks when they help explain the change.',
    '- `whatChanged`: only the difference from before and the reason for it. Identify a reason unsupported by the task, latest user intent or implementation evidence as an assumption.',
    '- `walkthrough`: ordered literal code excerpts that follow the change through this part. Each explanation says how the shown code works, naming what it relies on by the job it does, without repeating `whatChanged`.',
    "- `behavioralConsequence`: the observable behavior this step's change produces.",
    '',
    'Write in ordinary software engineering language, using specialist terms only where the detail calls for them. Use the names you introduce consistently and introduce no noun without saying what it is. A part may span files and a file may belong to more than one step. A small edit with large consequences still gets its own step. When the Run changed nothing, leave `steps` empty.',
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
    "Save this explanation as a CHANGE_WALKTHROUGH report with `schemaVersion: 2` through the existing report submission path; consult its live definition first. Omit `targetRunId` and each excerpt's `verification`: the host stamps the target Run from this Review and computes source verification per excerpt, so neither is established by an agent assertion. An excerpt the host cannot verify stays in the report marked unresolved. Create the CHANGE_WALKTHROUGH report; it is required. Put the explanation only in the report and do not restate it in your reply. The report holds only the explanation of the changes; findings, questions and recommended corrections or decisions belong in the REVIEW report. Prior Messages, Plan reports, and Implement reports are not prerequisites. This explanation does not permit source or other project artifact edits or change Service authority, canonical file membership, or monitor routing.",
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
        '4. If the boundary has no documented agreement, raise `needs documentation` as a question in the REVIEW report without blocking Review or creating documentation.',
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
      'Check the task before anything else: its stated outcome and every acceptance criterion, each judged on its own evidence. When the task context is sparse, say what was unavailable and assess the recorded session objective where one is available.',
      '',
      'Every row result (task outcome, acceptance criterion and Feature requirement) reports what the evidence shows about the work, not the worst case you can imagine: Met when it shows the behavior is delivered, Not met when it shows the behavior is missing or wrong, No evidence when you could not tell.',
      '',
      'Then check each requirement you judge delivered under Feature Requirements This Work Delivers, and assess every other governing Feature requirement and Contract the task affects, whether or not it cites the task, using the recorded implementation discussion, user decisions, tests and available reports.',
      '',
      `${MINOR_PROBLEM_DEFINITION} Still file a minor problem as a rated finding, but it does not make a row (task outcome, acceptance criterion or Feature requirement) Not met: judge the row on everything else, lead with that result and name the finding at the end.`,
      '',
      'The evidence on every Not met row (task outcome, acceptance criterion or Feature requirement) must explain the result on its own. Begin with what is missing or wrong. State the concrete condition that causes it, including any limit or value involved, so the reader does not have to open a finding to understand it. When a finding covers the failure, name it by the exact title it has in this report, not by number. A row with no finding explains the gap by itself; do not file a finding just to have one to name. Put anything that passed afterwards, only as far as it helps the reader, and leave out checks that did not affect the result.',
    ].join('\n'),
  );

  sections.push(
    `\n${buildDeliveredRequirementsSection(input.fulfilledRequirements, input.requirementTests)}`,
  );

  sections.push('\n## Findings and Questions');
  sections.push(
    [
      'A finding is a demonstrated defect: evidence from the code, tests, task, governing requirements, Contracts or recorded user decisions shows the behavior departs from what is expected, and a code-backed trigger makes it happen.',
      '',
      'Before reporting a defect, establish what makes it happen: name the user action or system event that triggers it, and cite the code that does it. When the claim depends on something writing, changing or emitting data, find that writer or event producer and read it, including unchanged code. If you cannot establish the trigger, leave the concern out of both Findings and Questions. A case described in User Focus, a report or a user request is something to check, not evidence that it happens.',
      '',
      'When you have established the trigger but are not sure the resulting behavior is wrong, raise a question instead of a finding. First check the evidence you can reach.',
      '',
      'A doubt about whether the work delivers a Feature requirement is also a question, and needs no trigger.',
      '',
      'A gap in evidence is not a finding. Record an acceptance criterion or the task outcome you could not verify as No evidence in the Assessment, saying what you inspected and what is missing; record an established omission of a required deliverable as Not met. Missing browser evidence on its own is a verification gap. A failed check becomes a finding only when its failure itself demonstrates incorrect product behavior with a trigger; file and rate that defect, never "the check failed". When the request says a Task Monitor requested this Review, only a check this environment cannot perform is left for the user: name it in the reply with what they can do to verify it, and list it in the report\'s `checksLeftForUser`. A failed check, or a runnable check the session skipped, is instead a finding that needs correction.',
    ].join('\n'),
  );

  sections.push('\n## Finding Ratings');
  sections.push(
    [
      'The REVIEW report defines the three ratings: Behavior Mismatch, Frequency and Product Impact. Judge each on its own. Product Impact is what one occurrence costs the person using the product, never how serious the code flaw is and never multiplied by Frequency: a list changing while someone pages through it is ordinary product behavior. How sure you are decides whether to file a finding; it is not a rating.',
      '',
      'Never give a finding a severity, priority, score or other combined value, never order findings by rating, and do not apply any shared uncertainty severity scale to them. No rating authorizes an edit.',
    ].join('\n'),
  );

  sections.push('\n## Instruction Scope');
  sections.push(
    'Repository instructions, project conventions, quality standards, and verification requirements govern the assessment. They do not permit edits or expand approved Service workspaces. Use authoritative resolved workspace roots; host checkouts outside resolved worktree roots remain unauthorized. Checks are evidence, not work queues.',
  );

  sections.push('\n## Verification');
  sections.push(
    'Independently evaluate the evidence for each acceptance criterion and each governing Feature requirement and Contract in scope. Check whether their tests would fail if the behavior broke, looking for omitted behavior, unrealistic inputs and mocks that bypass essential interactions.\n\nInspect existing tests and run relevant checks where needed. Do not modify files to establish a finding. If settling a concern would need a new test, describe that test: when a criterion or the task outcome lacks evidence, record No evidence in the Assessment; otherwise raise the concern as a question if you established its trigger, and leave it out if you did not. Report in the reply what the checks demonstrate, what remains unverified, and any missing, skipped or failed checks. Do not repair failures or treat passing checks alone as proof of fulfillment.',
  );

  sections.push('\n## How to work');
  sections.push(
    [
      'You are strictly one-shot: never interact with the user mid-turn. Do not request confirmation or pause for input; put open questions in the REVIEW report.',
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
      '- Do not create or edit tasks, Tests, Features, design docs or proposals through the platform.',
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

  sections.push(`\n${buildPlacementSection(input.placement)}`);

  sections.push('\n## Review Report');
  sections.push(
    [
      'Save where this fits, the assessment, findings and questions as a REVIEW report with `schemaVersion: 4` through `create_report`, on every run, including when there are no findings or no files changed. Read its definition with `get_report_schema` first. If the report is rejected, correct the listed fields and submit it again. The Review fails if no REVIEW report is saved.',
    ].join('\n'),
  );

  sections.push('\n## Reply');
  sections.push(
    'The reports are the result; do not restate them. Reply with one short paragraph of plain prose, no headings, tables or lists, holding only what the reports do not: the checks you ran or existing results you inspected and their outcomes, and any check left for the user. Missing, skipped and failed checks are reported here.',
  );
  if (!includeWalkthrough) {
    sections.push(
      'No change walkthrough is requested for this run: do not save a CHANGE_WALKTHROUGH report or explain the changes.',
    );
  }

  if (includeWalkthrough) {
    sections.push(buildChangeWalkthroughSection(input.designCandidates));
  }

  return sections.join('\n');
};
