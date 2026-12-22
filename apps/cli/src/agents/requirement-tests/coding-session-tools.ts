import { z } from 'zod/v4';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';
import {
  offerTestSetupTool,
  proveTestSetupTool,
  recordTestSetupTool,
} from '../test-setup/test-setup';
import { requirementRefSchema } from './named-requirements';

export const DRAFT_REQUIREMENT_TESTS_TOOL_NAME = 'draft_requirement_tests';

const draftInput = z.strictObject({
  howToReach: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe(
      'How a person reaches what you delivered: screens, routes or commands. Never say what happens there.',
    ),
  plannedTests: z
    .string()
    .trim()
    .max(12000)
    .optional()
    .describe('The Tests the approved plan named, copied as written.'),
  requirements: z
    .array(requirementRefSchema)
    .max(100)
    .optional()
    .describe(
      "Every Feature requirement you judge this session has delivered so far. Replaces the session's list; empty when the work delivers none. Omit, with draftOnly, to get the recorded links without drafting.",
    ),
  draftOnly: z
    .array(requirementRefSchema)
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Draft only for these requirements, as a person asked from the Tests card. The list keeps the others.',
    ),
});

const draftRequirementTestsTool: PassThroughSubmissionToolDeclaration = {
  kind: 'pass_through',
  name: DRAFT_REQUIREMENT_TESTS_TOOL_NAME,
  description:
    'Once the code is done, propose the Tests for the Feature requirements you judge the work delivers and save the list of Tests added, updated and missing. A separate agent writes them from the requirements, which takes several minutes. Returns what to tell the person and whether to offer test setup, also when there is nothing to draft. Called without requirements or draftOnly, it only returns the requirements recorded as naming this task, as a starting point.',
  inputSchema: z.toJSONSchema(draftInput),
  maxDurationMs: 60 * 60 * 1000,
  async execute({ run, args }) {
    const signal = run?.abortSignal;
    if (!run || !signal || signal.aborted) {
      throw new Error('Drafting Tests requires an active coding turn.');
    }
    const text = await run.requirementTests.draft(draftInput.parse(args), signal);
    return { content: [{ type: 'text', text }] };
  },
};

export const TURN_CHECK_INTO_TEST_TOOL_NAME = 'turn_check_into_test';

const turnCheckInput = z.strictObject({
  check: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe(
      'The one-off check from the walkthrough, its title and description copied as written.',
    ),
  requirements: z
    .array(requirementRefSchema)
    .min(1)
    .max(100)
    .describe('The requirements this check proves.'),
});

/**
 * Turns a one-off walkthrough check worth repeating into a proposed Test, through the same drafting
 * step coding sessions use. The person reviews the proposal like any other Test.
 */
export const turnCheckIntoTestTool: PassThroughSubmissionToolDeclaration = {
  kind: 'pass_through',
  name: TURN_CHECK_INTO_TEST_TOOL_NAME,
  description:
    'Propose a reusable Test from a one-off check in the validation walkthrough, when the person asks. A separate agent drafts it from the requirements, taking the expected outcome from their wording, and cites the requirements it checks. Takes several minutes. Returns what to tell the person.',
  inputSchema: z.toJSONSchema(turnCheckInput),
  maxDurationMs: 60 * 60 * 1000,
  async execute({ run, args }) {
    const signal = run?.abortSignal;
    if (!run || !signal || signal.aborted) {
      throw new Error('Turning a check into a Test requires an active turn.');
    }
    const { check, requirements } = turnCheckInput.parse(args);
    const text = await run.requirementTests.draft(
      {
        plannedTests: `Turn this one-off check from the validation walkthrough into one reusable Test. Take its expected outcome from the requirement's wording, not from this text.\n\n${check}`,
        draftOnly: requirements,
      },
      signal,
    );
    return { content: [{ type: 'text', text }] };
  },
};

export const READ_REQUIREMENT_TESTS_TOOL_NAME = 'read_requirement_tests';

const readTestsInput = z.strictObject({
  requirements: z.array(requirementRefSchema).min(1).max(100),
});

/** Review's read of what stands behind a requirement, including Tests still awaiting approval. */
export const readRequirementTestsTool: PassThroughSubmissionToolDeclaration = {
  kind: 'pass_through',
  name: READ_REQUIREMENT_TESTS_TOOL_NAME,
  description:
    'Read the Requirement Tests that check the requirements you name, including Tests awaiting approval, and any choice to go without Tests. Changes nothing.',
  inputSchema: z.toJSONSchema(readTestsInput),
  async execute({ run, args }) {
    if (!run) {
      throw new Error('Reading Requirement Tests requires an active Review.');
    }
    const text = await run.requirementTests.readForReview(readTestsInput.parse(args).requirements);
    return { content: [{ type: 'text', text }] };
  },
};

/** What every coding mode carries for the Tests of the requirements it delivers. */
export const requirementTestTools: readonly PassThroughSubmissionToolDeclaration[] = [
  draftRequirementTestsTool,
  offerTestSetupTool((run) => run.taskId, {
    lead: (serviceName) => `Nothing is recorded as testing ${serviceName} yet.`,
    oncePerSession: true,
  }),
  // The answer to a setup card comes back to the coding agent.
  proveTestSetupTool,
  recordTestSetupTool,
];
