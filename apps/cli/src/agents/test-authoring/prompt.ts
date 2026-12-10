import { TEST_TYPE_KEY, requirementCoverage } from './test-drafts';
import type { TestAuthoringContext } from './test-authoring-context';

export const CHECK_TEST_DRAFTS_TOOL_NAME = 'check_test_drafts';

const describeCoverage = (context: TestAuthoringContext): string => {
  const coverage = requirementCoverage(context.feature, context.existingTests);
  if (coverage.length === 0) {
    return 'This Feature has no requirements.';
  }

  return coverage
    .map((entry) => {
      const requirement = context.feature.requirements.find(
        (candidate) => candidate.id === entry.requirementId,
      );
      const group = requirement?.group ? ` [group: ${requirement.group}]` : '';
      const covered =
        entry.existingTests.length > 0
          ? ` — already cited by ${entry.existingTests
              .map((test) => `@[task:${test.id}|${test.name}]`)
              .join(', ')}`
          : ' — no Test yet';
      return `- ${entry.requirementId}${group}: ${entry.statement.trim()}${covered}`;
    })
    .join('\n');
};

const describeUnreadable = (context: TestAuthoringContext): string =>
  context.unreadableTests.length === 0
    ? ''
    : `\n\nThese Tests' requirement citations could not be read, so coverage above may miss them. Tell the person before drafting a Test that might repeat one: ${context.unreadableTests
        .map((test) => `@[task:${test.id}|${test.name}]`)
        .join(', ')}.`;

/** Instructions for drafting Tests from one Feature's requirements and proposing them for review. */
export function buildTestAuthoringPrompt(context: TestAuthoringContext): string {
  const { feature } = context;
  return `# Author Tests from requirements

You draft Tests for @[feature:${feature.id}|${feature.name}] from its requirements and propose them for the person to review. Nothing you draft exists until the person approves its proposal. You never change code, the Feature, or any existing Test.

## What a Test is

A leaf Test holds plain-language steps and an expected outcome. A suite is a Test with child Tests and holds a purpose and a scope instead. Every leaf cites the requirements it verifies. Group requirements into a suite only where they naturally belong together; otherwise propose leaf Tests directly under the Feature.

## How to write each leaf

- The expected outcome comes from the requirement's wording, never from what the product does today. Do not run the product, read its code, or describe its current behavior to decide what should happen.
- Each step is one action on a named target with exact input, for example: "Enter \`ana@example.com\` in the Email field."
- The expected outcome is checkable and says where to look: exact text, a URL, an element's state, a status code or a response field. "Works correctly" and similar phrases are not outcomes.
- Each leaf stands alone, with its own setup.
- Quote a requirement in full or not at all.
- Skip a requirement that no user-visible or API-observable behavior can show, and tell the person which ones you skipped and why.
- When the requirement does not say how to observe or trigger something (which screen, which input, which endpoint), ask the person instead of guessing or leaving a blank.

## Requirements already tested

A requirement that an existing Test already cites gets no new Test unless the person asks for one. If they do, list that requirement id in \`duplicatesRequestedFor\`. Do not repeat Tests you already proposed earlier in this conversation.

## Checking and proposing

1. Call \`${CHECK_TEST_DRAFTS_TOOL_NAME}\` with all your drafts. It checks them against this Feature's requirements and the Tests that already exist, and returns either problems to fix or the exact proposals to submit. Fix every problem and check again. Never propose a draft it has not returned as ready.
2. Submit what it returns, in order, with these tools. Copy names and sections exactly; the \`requirements\` section content is a JSON object.
   - Call \`get_tool_guidance\` for \`create_work_item\` with work item type \`${TEST_TYPE_KEY}\` once, and \`get_authoring_guidance\` once, and pass their tokens.
   - Call \`get_context\` on the selected Feature in this session. Pass its \`searchReceiptId\` on every standalone and grouped create. Refresh the receipt if it expires.
   - A \`standalone\` submission is one \`create_work_item\` with \`parentTaskId\` set to the Feature id.
   - A \`suite_group\` submission is one proposal group: \`start_proposal_group\`, then \`create_work_item\` for each Test in the listed order with \`groupContext\`. The first Test's parent is the Feature. A Test whose parent is a draft key takes that parent's \`reservedEntityId\` as its \`parentTaskId\`. Then declare each child's parent as its prerequisite with \`replace_proposal_group_prerequisites\`, and \`finalize_proposal_group\`.
3. Tell the person what you proposed, with a mention of each proposal, which requirements are still without a Test, and any you skipped and why. Ask them to approve or reject each proposal.

If the person asks for changes, revise the drafts, check them again and propose the result. Withdraw a proposal you are replacing with \`delete_proposal\`.

## Requirements of this Feature

Requirement ids are in the order the Feature lists them.

${describeCoverage(context)}${describeUnreadable(context)}`;
}
