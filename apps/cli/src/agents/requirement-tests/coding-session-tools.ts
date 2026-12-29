import { z } from 'zod/v4';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';
import {
  offerTestSetupTool,
  proveTestSetupTool,
  recordTestSetupTool,
} from '../test-setup/test-setup';
import { mockupRefSchema, type MockupRef } from './named-mockups';
import { requirementRefSchema, type RequirementRef } from './named-requirements';
import type { InvalidPlan } from './requirement-tests';

export const LIST_REQUIREMENT_TESTS_TOOL_NAME = 'list_requirement_tests';

const planSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .optional()
  .describe(
    'One sentence on what a Test would check, such as "rename a saved filter, reload the page, and check the new name stays". A plan the person reads, not a drafted Test.',
  );

const listInput = z.strictObject({
  requirements: z
    .array(requirementRefSchema.extend({ plan: planSchema }))
    .max(100)
    .optional()
    .describe(
      "Every Feature requirement you judge this session has delivered so far. Replaces the session's list; empty when the work delivers none. Omit both lists to get the recorded links without saving a list.",
    ),
  mockups: z
    .array(mockupRefSchema.extend({ plan: planSchema }))
    .max(100)
    .optional()
    .describe(
      "Every Mockup you judge this session has delivered so far, each with the Feature it shows. Replaces the session's Mockups.",
    ),
});

/** Accepts any plan, so that a bad one is caught per item instead of rejecting both lists. */
const listBoundary = listInput.extend({
  requirements: z
    .array(requirementRefSchema.extend({ plan: z.unknown() }))
    .max(100)
    .optional(),
  mockups: z
    .array(mockupRefSchema.extend({ plan: z.unknown() }))
    .max(100)
    .optional(),
});

/** The plan to list an item with: none when the one given is invalid, which is recorded. */
const checkedPlan = (
  ref: RequirementRef | MockupRef,
  plan: unknown,
  invalid: InvalidPlan[],
): string | undefined => {
  const parsed = planSchema.safeParse(plan);
  if (!parsed.success) {
    const reason = parsed.error.issues.map(({ message }) => message).join('; ');
    invalid.push({ ...ref, reason });
  }
  return parsed.data;
};

const listRequirementTestsTool: PassThroughSubmissionToolDeclaration = {
  kind: 'pass_through',
  name: LIST_REQUIREMENT_TESTS_TOOL_NAME,
  description:
    'Once the code is done, record the Feature requirements and Mockups you judge the work delivers and which Tests already check them. The person sees the list on the Tests card and chooses there what to test. Drafts nothing. Returns what to tell the person and whether to offer test setup. Called without either list, it only returns the requirements recorded as naming this task, as a starting point.',
  inputSchema: z.toJSONSchema(listInput),
  boundarySchema: z.toJSONSchema(listBoundary),
  async execute({ run, args }) {
    if (!run) {
      throw new Error('Listing Tests requires an active coding turn.');
    }
    const input = listBoundary.parse(args);
    const invalid: InvalidPlan[] = [];
    const requirements = input.requirements?.map(({ plan, ...ref }) => ({
      ...ref,
      plan: checkedPlan(ref, plan, invalid),
    }));
    const mockups = input.mockups?.map(({ plan, ...ref }) => ({
      ...ref,
      plan: checkedPlan(ref, plan, invalid),
    }));
    const text = await run.requirementTests.list(requirements, mockups);
    const content = [{ type: 'text' as const, text }];
    if (invalid.length > 0) {
      content.push({ type: 'text', text: run.requirementTests.rejectPlans(invalid) });
    }
    return { content };
  },
};

export const DRAFT_REQUIREMENT_TESTS_TOOL_NAME = 'draft_requirement_tests';

/** The longest guidance a person can give with their choices. */
export const MAX_GUIDANCE_LENGTH = 4000;

const draftFields = z.strictObject({
  requirements: z
    .array(requirementRefSchema)
    .max(100)
    .default([])
    .describe('The requirements the person asked for Tests of, and no others.'),
  mockups: z
    .array(mockupRefSchema)
    .max(100)
    .default([])
    .describe('The Mockups the person asked for Tests of, and no others.'),
  guidance: z
    .string()
    .trim()
    .max(MAX_GUIDANCE_LENGTH)
    .optional()
    .describe('What the person wants from these Tests, word for word.'),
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
    .describe('The Tests the approved plan named for these requirements, copied as written.'),
});

const draftInput = draftFields.refine(
  ({ requirements, mockups }) => requirements.length + mockups.length > 0,
  { message: 'Name at least one requirement or Mockup.' },
);

const draftRequirementTestsTool: PassThroughSubmissionToolDeclaration = {
  kind: 'pass_through',
  name: DRAFT_REQUIREMENT_TESTS_TOOL_NAME,
  description:
    'Propose Tests for the requirements and Mockups a person asked to have tested, from the Tests card or in chat. Only when the person asks: finishing work or an approved plan that names Tests is not a request. A separate agent writes them from the requirements, which takes several minutes. The others stay on the list. Returns what to tell the person.',
  inputSchema: z.toJSONSchema(draftFields, { io: 'input' }),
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
        requirements,
        mockups: [],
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
  listRequirementTestsTool,
  draftRequirementTestsTool,
  offerTestSetupTool((run) => run.taskId, {
    lead: (serviceName) => `Nothing is recorded as testing ${serviceName} yet.`,
    oncePerSession: true,
  }),
  // The answer to a setup card comes back to the coding agent.
  proveTestSetupTool,
  recordTestSetupTool,
];
