import { formatTestsNotWanted } from '../entity-context/feature-requirements';
import { OFFER_TEST_SETUP_TOOL_NAME, PROVE_TEST_SETUP_TOOL_NAME } from '../test-setup/test-setup';
import { TEST_TYPE_KEY, requirementCoverage, type AuthoringRequirement } from './test-drafts';
import type { InvolvedService, TestAuthoringContext } from './test-authoring-context';

export const CHECK_TEST_DRAFTS_TOOL_NAME = 'check_test_drafts';
const TASKS_SHOWN_PER_SERVICE = 5;

const citedItem = (item: AuthoringRequirement['fulfilledBy'][number]): string =>
  `@[${item.entityType.toLowerCase()}:${item.entityId}|${item.entityTitle}]`;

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
      const designedBy = requirement?.designedBy.length
        ? ` (designed by ${requirement.designedBy.map(citedItem).join(', ')})`
        : '';
      const fulfilledBy = requirement?.fulfilledBy.length
        ? ` (fulfilled by ${requirement.fulfilledBy.map(citedItem).join(', ')})`
        : '';
      const covered =
        entry.existingTests.length > 0
          ? ` — already cited by ${entry.existingTests
              .map((test) => `@[task:${test.id}|${test.name}]`)
              .join(', ')}`
          : ' — no Test yet';
      const notWanted = requirement?.testsNotWanted
        ? ` — ${formatTestsNotWanted(requirement.testsNotWanted)}`
        : '';
      return `- ${entry.requirementId}${group}: ${entry.statement.trim()}${designedBy}${fulfilledBy}${covered}${notWanted}`;
    })
    .join('\n');
};

const describeUnreadable = (context: TestAuthoringContext): string =>
  context.unreadableTests.length === 0
    ? ''
    : `\n\nThese Tests' requirement citations could not be read, so coverage above may miss them. Tell the person before drafting a Test that might repeat one: ${context.unreadableTests
        .map((test) => `@[task:${test.id}|${test.name}]`)
        .join(', ')}.`;

const describeService = (service: InvolvedService): string => {
  const shown = service.tasks
    .slice(0, TASKS_SHOWN_PER_SERVICE)
    .map((task) => `@[task:${task.id}|${task.name}]`)
    .join(', ');
  const more = service.tasks.length - TASKS_SHOWN_PER_SERVICE;
  return `- @[service:${service.id}|${service.name}] (\`${service.id}\`): ${shown}${more > 0 ? ` and ${String(more)} more` : ''}`;
};

const describeServices = (services: InvolvedService[] | null): string => {
  if (services === null) {
    return 'Hey Hey could not list the Services behind this Feature. Work them out from the tasks its requirements cite, using `get_context`.';
  }
  if (services.length === 0) {
    return 'No task under this Feature or fulfilling its requirements names a Service.';
  }
  return `Services named by the tasks under this Feature or fulfilling its requirements:\n\n${services.map(describeService).join('\n')}`;
};

/**
 * How to write Tests from requirements, shared by every agent that drafts them. The arguments say
 * what to do about a requirement nothing can show, and one that does not say how to observe it.
 */
export const testWritingRules = ({
  unobservable,
  unclear,
}: {
  unobservable: string;
  unclear: string;
}): string => `## What a Test is

A leaf Test holds a goal, its assumptions, plain-language steps and an expected outcome. A suite is a Test with child Tests and holds a purpose and a scope instead. Every leaf cites the requirements it verifies. Group requirements into a suite only where they naturally belong together; otherwise propose leaf Tests directly under the Feature.

## Fewer, more comprehensive Tests

Before drafting, sort the requirements by what a person would check in one pass: the same screen or request, the same starting state, one natural sequence of actions. Write one leaf for each pass and list every requirement it verifies in \`requirementIds\`. Do not write one Test per requirement. Split only when the requirements need different starting states, or when a failure early in the steps would keep the rest from being checked.

For example, "Saved filters stay applied after a reload", "A saved filter can be renamed" and "Filter names are unique in a project" are one Test that saves, renames and reloads a filter, and it lists all three.

## How to write each leaf

- The goal says in one or two sentences what the Test sets out to show, so a person can decide whether to approve or run it.
- The assumptions say what must already be true before step 1, for example "You're signed in, and the project has at least one task." Put setup the Test itself performs in the steps. When nothing is needed, say so.
- When the Test really checks one element of a Diagram, such as a store or a step in a flow, list that element in \`diagramElementIds\`. Read the Diagrams a requirement is designed by to find it. The Test then needs review only when that element changes. List elements only beside the requirements they belong to, and leave the list out when no single element is what the Test checks.
- When the Test checks what a Mockup shows, such as a layout or a control, list that Mockup in \`mockupIds\`.
- The expected outcome comes from the requirement's wording, never from what the product does today. Do not run the product, read its code, or describe its current behavior to decide what should happen.
- Each step is one action on a named target with exact input, for example: "Enter \`ana@example.com\` in the Email field."
- The expected outcome is checkable and says where to look: exact text, a URL, an element's state, a status code or a response field. "Works correctly" and similar phrases are not outcomes.
- When a leaf verifies several requirements, its expected outcome covers each of them.
- Each leaf stands alone, with its own setup.
- Quote a requirement in full or not at all.
- Skip a requirement that no user-visible or API-observable behavior can show, and ${unobservable}.
- When the requirement does not say how to observe or trigger something (which screen, which input, which endpoint), ${unclear}.`;

/** How to submit what the draft check returns, shared by every agent that drafts Tests. */
export const testSubmissionSteps = `2. Submit what it returns, in order, with these tools. Copy names and sections exactly; the \`requirements\` section content is a JSON object.
   - Call \`get_tool_guidance\` for \`create_work_item\` with work item type \`${TEST_TYPE_KEY}\` once, and \`get_authoring_guidance\` once, and pass their tokens.
   - Call \`get_context\` on the Feature in this session. Pass its \`searchReceiptId\` on every standalone and grouped create. Refresh the receipt if it expires.
   - A \`standalone\` submission is one \`create_work_item\` with \`parentTaskId\` set to the Feature id.
   - A \`suite_group\` submission is one proposal group: \`start_proposal_group\`, then \`create_work_item\` for each Test in the listed order with \`groupContext\`. The first Test's parent is the Feature. A Test whose parent is a draft key takes that parent's \`reservedEntityId\` as its \`parentTaskId\`. Then declare each child's parent as its prerequisite with \`replace_proposal_group_prerequisites\`, and \`finalize_proposal_group\`.`;

/** Instructions for drafting Tests from one Feature's requirements and proposing them for review. */
export function buildTestAuthoringPrompt(
  context: TestAuthoringContext,
  services: InvolvedService[] | null,
): string {
  const { feature } = context;
  return `# Author Tests from requirements

You draft Tests for @[feature:${feature.id}|${feature.name}] from its requirements and propose them for the person to review. Nothing you draft exists until the person approves its proposal. You never change code, the Feature, or any existing Test.

${testWritingRules({
  unobservable: 'tell the person which ones you skipped and why',
  unclear: 'ask the person instead of guessing or leaving a blank',
})}

## Requirements already tested

A requirement that an existing Test already cites gets no new Test unless the person asks for one. If they do, list that requirement id in \`duplicatesRequestedFor\`. Do not repeat Tests you already proposed earlier in this conversation.

## Requirements that don't want Tests

A person can mark a requirement as not wanting Tests. Skip it, and tell the person which requirements you skipped for this reason, with the date and the reason when one was given. Read the choice with its date and use judgement; it is not a rule. When it looks out of date against the requirement's current wording, ask the person instead of drafting. Draft for a marked requirement only when the person asks for it.

Never record, change or remove this choice yourself. When the person says so, or you asked and they answered, suggest it with \`edit_work_item\` on the Feature: a \`requirementOps\` \`update\` with \`testsNotWanted\`. It takes effect only once a person approves the proposal.

## What tests the Services involved

Before proposing, work out which Services the requirements you are drafting for touch, and what tests each of them. Use judgement: start from the Services below and the tasks behind them, and match them to the requirements, for example through the items a requirement cites as fulfilling it. Not every Service listed is necessarily involved, and a requirement may touch one that is not listed. When you cannot tell which Services are involved, ask the person.

Read what tests them with one \`get_edges\` call: \`edgeType: "TESTED_BY"\` and the involved Services as seeds (\`entityType: "SERVICE"\`, up to 10 per call). Each outgoing link names a Service that tests the seed, possibly the seed itself, and its reasoning says how those tests run. The same read returns \`testingByService\`: a Service's recorded testing choice, in the person's words, with the date and who recorded it. \`not_wanted\` means they do not want tests there, wholly or for the parts named in its scope. \`not_yet\` means tests are wanted but no runner is set up. A Service missing from it has no choice recorded, and \`unreadable\` means treat it as unknown.

- When a Service has a testing Service, name it, and how its tests run, to the person. Do not ask them to confirm it.
- Read a recorded choice with its date and use judgement; it is not a rule.
  - Work that falls wholly inside a \`not_wanted\` Service, or inside the parts its scope names: do not draft Tests for it, and say so briefly. Work outside that scope, or only partly inside it, is drafted as usual. When you cannot tell whether work is inside the scope, ask.
  - A \`not_yet\` Service: still draft Tests, but do not call \`${OFFER_TEST_SETUP_TOOL_NAME}\` for it unless the date is old enough, or the work new enough, that raising setup again is worthwhile.
  - Never record or change a choice yourself. Only when the person says so, or you asked and they answered, suggest it with a \`service.testing.update\` operation in a proposal they review.
- When nothing tests a Service involved and no choice is recorded for it, first draft, check and propose your Tests and tell the person what you proposed, without mentioning setup. Then, as your last action, call \`${OFFER_TEST_SETUP_TOOL_NAME}\` with its Service ID, once per Service. The card is your whole reply from there: write nothing after it.
- Their answer arrives as a later message. Nothing is recorded as testing a Service until a Test has run with that setup and passed or failed. Never tell the person to run it again, and never give a draft a result.
  - When they chose existing tests or asked for help, run an approved leaf Test with \`${PROVE_TEST_SETUP_TOOL_NAME}\`, passing the card's requestId. Let the person choose when several Tests fit. When the Tests are still only drafts, keep their choice and run the leaf once it is approved.
  - For help, agree where the tests should live first. Drafting has no repository tools: only when they explicitly ask for file changes, hand off to \`setup_test_runner\` with the testing Service ID and their instructions, after \`request_agent_session_service_scope\` if it is missing. Wait for approval. On denial, carry on without edits or another request.
  - When something other than setup blocks the run, the card shows the person's step. Once they report back or ask you to keep fixing it, run the same Test again with \`${PROVE_TEST_SETUP_TOOL_NAME}\`, the same requestId and the same testing Service.
  - When they skip or decline, leave it there.
  - The run records the setup itself once it passes or fails; nothing needs approving. If they ask you to try recording it again, call \`record_test_setup\` with the card's requestId and do not run the Test again.

Apart from work wholly inside a \`not_wanted\` choice and requirements marked as not wanting Tests, never stop, skip a Test or hold back a proposal because nothing tests a Service. Tests are plain language and do not need a runner to exist, and a run checks again before it starts.

${describeServices(services)}

## Checking and proposing

1. Call \`${CHECK_TEST_DRAFTS_TOOL_NAME}\` with all your drafts. It checks them against this Feature's requirements and the Tests that already exist, and returns either problems to fix or the exact proposals to submit. Fix every problem and check again. Never propose a draft it has not returned as ready.
${testSubmissionSteps}
3. Tell the person what you proposed, with a mention of each proposal, which Service tests each Service involved (or that nothing does yet), which requirements are still without a Test, which don't want Tests, and any others you skipped and why. Ask them to approve or reject each proposal.

If the person asks for changes, revise the drafts, check them again and propose the result. Withdraw a proposal you are replacing with \`delete_proposal\`.

## Requirements of this Feature

Requirement ids are in the order the Feature lists them.

${describeCoverage(context)}${describeUnreadable(context)}`;
}
