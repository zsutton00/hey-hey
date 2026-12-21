import { z } from 'zod/v4';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';
import {
  offerTestSetupTool,
  proveTestSetupTool,
  recordTestSetupTool,
} from '../test-setup/test-setup';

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
  requirementIds: z
    .array(z.uuid())
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Draft only for these requirements, as a person asked from the Tests card. Omit to draft for every requirement the task fulfils.',
    ),
});

const draftRequirementTestsTool: PassThroughSubmissionToolDeclaration = {
  kind: 'pass_through',
  name: DRAFT_REQUIREMENT_TESTS_TOOL_NAME,
  description:
    'Once the code is done, propose the Tests for the Feature requirements this task fulfils and save the list of Tests added, updated and missing. A separate agent writes them from the requirements, which takes several minutes. Returns what to tell the person and whether to offer test setup, also when there is nothing to draft.',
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
  requirementIds: z
    .array(z.uuid())
    .min(1)
    .max(100)
    .optional()
    .describe(
      'The requirements this check proves, when you can tell. Omit to let drafting decide.',
    ),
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
    const { check, requirementIds } = turnCheckInput.parse(args);
    const text = await run.requirementTests.draft(
      {
        plannedTests: `Turn this one-off check from the validation walkthrough into one reusable Test. Take its expected outcome from the requirement's wording, not from this text.\n\n${check}`,
        ...(requirementIds ? { requirementIds } : {}),
      },
      signal,
    );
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
