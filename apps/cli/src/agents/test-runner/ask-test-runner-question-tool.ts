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
    'Ask the person which testing setup to use when more than one fits this Test, which Service the Test checks when you cannot tell, whether to run a Test that is behind anyway or regenerate its script, or whether to file a Bug or work around an error the run found in the application. Give one option per candidate or choice. Returns at once; finish your turn. The question appears after your reply, and the person’s answer arrives as your next message.',
  inputSchema: z.toJSONSchema(input),
  async execute({ run, args }) {
    if (!run) {
      throw new Error('Asking a question requires an active Run.');
    }
    run.toolQuestion.ask(run, { ...input.parse(args), multiSelect: false });
    return {
      content: [
        {
          type: 'text',
          text: 'The question appears after your reply. Finish your turn now without waiting for it. Their answer, whenever they give it, arrives as your next message.',
        },
      ],
    };
  },
};
