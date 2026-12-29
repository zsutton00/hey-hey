import { LocalPromptType, SessionRole } from '@hey-hey/contracts/agent-bridge';
import { TEST_AUTHORING_MCP_TOOLS } from '../mcp-server-config';
import type { PromptTypeHandler } from '../prompt-type-handler';
import {
  CHECK_TEST_DRAFTS_TOOL_NAME,
  testSubmissionSteps,
  testWritingRules,
} from '../test-authoring/prompt';
import { TEST_TYPE_KEY, type AuthoringRequirement } from '../test-authoring/test-drafts';

export const REQUIREMENT_TEST_DRAFTER_ID = 'requirement_test_drafter';

/** A requirement the session's work delivers and that wants Tests. */
export interface RequirementToDraft extends AuthoringRequirement {
  featureId: string;
  featureName: string;
  /** Mentions of the Tests that already check it, or wait for review. */
  checkedBy: string[];
}

/** A delivered Mockup the person chose to have tested. */
export interface MockupToDraft {
  featureId: string;
  featureName: string;
  mockupId: string;
  name: string;
  /** Mentions of the Tests that already check it, or wait for review. */
  checkedBy: string[];
}

export interface RequirementTestDrafterPayload {
  requirements: RequirementToDraft[];
  mockups: MockupToDraft[];
  /** This session's task and the Services it worked in, which no link may record. */
  sessionWork: { taskId: string; serviceIds: string[] };
  howToReach?: string | undefined;
  plannedTests?: string | undefined;
  /** What the person asked for, in their words. */
  guidance?: string | undefined;
  /** Names of Tests from this session that the person rejected. */
  rejectedTests: string[];
  /** Mentions of Tests whose checked requirements could not be read. */
  unreadableTests: string[];
}

const describeRequirement = (requirement: RequirementToDraft): string => {
  const designedBy = requirement.designedBy.length
    ? ` (designed by ${requirement.designedBy
        .map((item) => `@[${item.entityType.toLowerCase()}:${item.entityId}|${item.entityTitle}]`)
        .join(', ')})`
    : '';
  const checked = requirement.checkedBy.length
    ? `already checked by ${requirement.checkedBy.join(', ')}`
    : 'no Test yet';
  return `- ${requirement.id}: ${requirement.statement.trim()}${designedBy} — ${checked}`;
};

const describeRequirements = (requirements: readonly RequirementToDraft[]): string => {
  const byFeature = new Map<string, RequirementToDraft[]>();
  for (const requirement of requirements) {
    const group = byFeature.get(requirement.featureId) ?? [];
    byFeature.set(requirement.featureId, [...group, requirement]);
  }
  return [...byFeature.entries()]
    .map(
      ([featureId, group]) =>
        `### @[feature:${featureId}|${group[0]?.featureName ?? 'Feature'}]\n\n${group.map(describeRequirement).join('\n')}`,
    )
    .join('\n\n');
};

const describeMockups = (mockups: readonly MockupToDraft[]): string =>
  mockups
    .map(({ featureId, featureName, mockupId, name, checkedBy }) => {
      const checked = checkedBy.length
        ? `already checked by ${checkedBy.join(', ')}`
        : 'no Test yet';
      return `- ${mockupId}: @[task:${mockupId}|${name}] under @[feature:${featureId}|${featureName}] (featureId \`${featureId}\`) — ${checked}`;
    })
    .join('\n');

const optionalSection = (heading: string, body: string | undefined): string =>
  body?.trim() ? `\n\n## ${heading}\n\n${body.trim()}` : '';

export const buildRequirementTestDrafterPrompt = ({
  requirements,
  mockups,
  sessionWork,
  howToReach,
  plannedTests,
  guidance,
  rejectedTests,
  unreadableTests,
}: RequirementTestDrafterPayload): string => `# Draft Tests for delivered work

A coding session has finished work that delivers the items below, and a person asked for Tests of them. Propose the Tests that check them, for the person to review. You cannot ask anyone a question, and you cannot see the code. Change nothing except by proposing Tests.

${testWritingRules({
  unobservable: 'list it in `notDrafted` with that reason',
  unclear:
    'read the Mockups and Diagrams that design it and the Feature. If they do not say either, state what you assumed in the assumptions, or list the requirement in `notDrafted` with what is missing',
})}

## Requirements already checked

Never add a second Test for a requirement a Test already checks. Read that Test. If its steps or expected outcome no longer match the requirement's wording, propose the smallest fix with \`edit_work_item\`; otherwise leave it alone. Leave Tests still waiting for review alone. When a new check fits naturally into an existing Test, extend that Test and its checked items instead of adding one.

## Services that don't want Tests

Read \`testingByService\` with \`get_edges\` for the Services behind this work: \`edgeType: "TESTED_BY"\`, with those Services as seeds. Find them from the tasks that fulfil each requirement, and from this session's task \`${sessionWork.taskId}\`${
  sessionWork.serviceIds.length
    ? `, whose work was also in Services ${sessionWork.serviceIds.map((id) => `\`${id}\``).join(', ')}`
    : ''
}. When a requirement's work falls wholly inside a Service marked \`not_wanted\`, or inside the parts its scope names, list it in \`notDrafted\` with that \`serviceId\`. Draft as usual when work is only partly inside, when you cannot tell, or when nothing tests the Service yet.

## Checking and proposing

1. For each Feature, call \`${CHECK_TEST_DRAFTS_TOOL_NAME}\` once with its \`featureId\`, your new drafts, and every requirement you leave without a Test in \`notDrafted\`. Fix every problem and check again. Never propose a draft it has not returned as ready.
${testSubmissionSteps}
3. Finish with one line. The session reads your proposals itself.

## One Test for several items

One Test may check several of the items below. Prefer fewer, more comprehensive Tests.${
  requirements.length
    ? `

## Requirements

${describeRequirements(requirements)}`
    : ''
}${
  mockups.length
    ? `

## Mockups

Cite each in a Test's \`mockupIds\`. A Test of a Mockup needs no requirement: take its expected outcome from the Mockup's reviewed content, read with \`get_full_entity\`. Name a Mockup you leave without a Test in \`notDrafted\` by its \`mockupId\`.

${describeMockups(mockups)}`
    : ''
}${optionalSection(
  'What the person asked for',
  guidance &&
    `Follow this, also where it differs from how many Tests you would otherwise draft. Expected outcomes still come from the requirements' wording and the Mockups' content.\n\n${guidance}`,
)}${optionalSection('Tests the approved plan named', plannedTests)}${optionalSection(
  'How to reach the feature',
  howToReach &&
    `Use this only to write steps, never to decide an expected outcome.\n\n${howToReach}`,
)}${optionalSection(
  'Tests the person rejected in this session',
  rejectedTests.length
    ? `Do not propose these again:\n\n${rejectedTests.map((name) => `- ${name}`).join('\n')}`
    : undefined,
)}${optionalSection(
  'Tests that could not be read',
  unreadableTests.length
    ? `What these check is unknown. Read one before drafting a ${TEST_TYPE_KEY} that might repeat it: ${unreadableTests.join(', ')}.`
    : undefined,
)}`;

/**
 * Drafts Tests of a coding session's work when a person asks. It gets no code, shell or file tools, so an
 * expected outcome can only come from the requirement and the items it cites.
 */
export const requirementTestDrafterHandler: PromptTypeHandler<RequirementTestDrafterPayload> = {
  id: REQUIREMENT_TEST_DRAFTER_ID,
  sessionRole: SessionRole.Planning,
  promptType: LocalPromptType.TestAuthoring,
  service: 'optional',
  launchEntity: 'none',
  implementationReadiness: 'none',
  runnerKind: 'provider_session',
  providerSessionCountsForContext: false,
  reports: [],
  replaceProviderSystemPrompt: true,
  omitServiceContextNote: true,
  childConfig: {
    adapterId: 'requirement-test-drafter',
    submissionTools: 'run-registered',
    submissionToolNames: [CHECK_TEST_DRAFTS_TOOL_NAME],
    mcpAllowedTools: [...TEST_AUTHORING_MCP_TOOLS, 'edit_work_item', 'get_diagram'],
    builtinAllowedTools: ['ToolSearch'],
    mcpOnly: true,
    codexSandboxMode: 'read-only',
    includePriorReports: false,
  },
  buildPrompt: buildRequirementTestDrafterPrompt,
};
