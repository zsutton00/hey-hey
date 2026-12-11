import { z } from 'zod/v4';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';

const input = z.strictObject({
  question: z.string().trim().min(1),
  header: z.string().trim().min(1),
  options: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1),
        description: z.string().trim().min(1),
      }),
    )
    .min(2),
});

export const askTestRunnerQuestionTool: PassThroughSubmissionToolDeclaration = {
  kind: 'pass_through',
  name: 'ask_test_runner_question',
  description:
    'Ask the person which testing setup to use when more than one fits this Test. Give one option per candidate. Waits for their answer in this conversation and returns it.',
  inputSchema: z.toJSONSchema(input),
  maxDurationMs: 60 * 60 * 1000,
  async execute({ run, args }) {
    if (!run) {
      throw new Error('Asking a question requires an active Run.');
    }
    const answer = await run.toolQuestion.ask(run, { ...input.parse(args), multiSelect: false });
    return { content: [{ type: 'text', text: answer }] };
  },
};
