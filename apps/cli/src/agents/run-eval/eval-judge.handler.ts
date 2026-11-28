import {
  SubmissionToolCorrectableError,
  type PassThroughSubmissionToolDeclaration,
} from '../submission-tools/types';
import { z } from 'zod/v4';
import { SessionRole, LocalPromptType } from '@hey-hey/contracts/agent-bridge';
import {
  EvalCaseCodingTargetKindEnum,
  ReadRestriction,
  type EvalAttemptTurn,
  type EvalAutomatedAssessment,
  type EvalCaseCoding,
  type EvalRecordedToolCalls,
  type EvalRunCaseInput,
} from '@hey-hey/contracts/api/models';
import type { PromptTypeHandler } from '../prompt-type-handler';
import { finalEvalInputText } from './eval-targets';
import { toolCallsEvidenceText } from './eval-recorded-tool-calls';

export const EVAL_JUDGE_HANDLER_ID = 'eval_judge';

export interface EvalJudgePayload {
  caseInput: EvalRunCaseInput;
  /**
   * The attempt's retained answer. For a coding case this is the rendered saved
   * changes, never the chat reply. The judge never sees the target's context.
   */
  outputText: string;
  /** The tested agent's own tool calls, in order, without results. Absent when not collected. */
  toolCalls?: EvalRecordedToolCalls;
  /**
   * Set when the case is a scripted conversation. The earlier messages and
   * their replies explain the situation; only `judgedTurn` is assessed, and
   * `outputText` and `toolCalls` are that message's alone.
   */
  conversation?: { earlierTurns: EvalAttemptTurn[]; judgedTurn: EvalAttemptTurn };
}

const judgeOutputSchema = z.object({
  checkResults: z.array(
    z.object({ checkId: z.string(), passed: z.boolean(), explanation: z.string() }),
  ),
  recognition: z.object({ recognized: z.boolean(), explanation: z.string() }),
  quality: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      score: z.number().min(0).max(5),
      explanation: z.string(),
    }),
  ),
  checklistResults: z
    .array(z.object({ itemId: z.string(), hit: z.boolean(), explanation: z.string() }))
    .optional(),
  regressions: z.array(z.string()).optional(),
});

/** Whether the case changes an existing screen or component, so regressions are judged. */
const changesExisting = (caseInput: EvalRunCaseInput): boolean =>
  caseInput.coding?.target?.kind === EvalCaseCodingTargetKindEnum.Existing;

const sameIds = (expected: readonly string[], answered: readonly string[]): boolean =>
  [...expected].sort().join('\n') === [...answered].sort().join('\n');

/**
 * Validates the submitted assessment. Every recorded check must be answered
 * exactly once; anything else is a judge failure, not a partial assessment.
 */
export const parseEvalJudgeOutput = (
  input: unknown,
  caseInput: EvalRunCaseInput,
  createdAt: string,
): Omit<EvalAutomatedAssessment, 'judgeSessionId'> => {
  const parsed = judgeOutputSchema.parse(input);
  const { checklistResults, regressions, ...assessed } = parsed;
  const expected = caseInput.grading.checks.map((check) => check.id);
  const answered = parsed.checkResults.map((result) => result.checkId);
  if (!sameIds(expected, answered)) {
    throw new Error('The judge did not answer each recorded check exactly once.');
  }

  if (
    !sameIds(
      caseInput.grading.rubric.map((d) => d.key),
      parsed.quality.map((d) => d.key),
    )
  ) {
    throw new Error('The judge must score each recorded rubric dimension exactly once.');
  }

  const checklist = caseInput.coding?.mockupChecklist;
  if (!checklist) {
    return { ...assessed, createdAt };
  }

  const checklistIds = checklist.items.map((item) => item.id);
  if (
    !checklistResults ||
    !sameIds(
      checklistIds,
      checklistResults.map((r) => r.itemId),
    )
  ) {
    throw new Error('The judge did not answer each checklist item exactly once.');
  }

  return {
    ...assessed,
    checklistResults,
    ...(changesExisting(caseInput) ? { regressions: regressions ?? [] } : {}),
    createdAt,
  };
};

const assessmentInputSchema = z.toJSONSchema(judgeOutputSchema, { target: 'draft-7' });

export class EvalAssessmentSubmission implements PassThroughSubmissionToolDeclaration {
  readonly kind = 'pass_through';
  readonly name = 'submit_eval_assessment';
  readonly description = 'Submit the completed assessment for this attempt.';
  readonly inputSchema = assessmentInputSchema;
  assessment?: ReturnType<typeof parseEvalJudgeOutput>;

  constructor(private readonly caseInput: EvalRunCaseInput) {}

  execute({ args }: Parameters<PassThroughSubmissionToolDeclaration['execute']>[0]) {
    try {
      this.assessment = parseEvalJudgeOutput(args, this.caseInput, new Date().toISOString());
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new SubmissionToolCorrectableError({
        reason,
        findings: [
          {
            identity: this.name,
            reason,
            correction: 'Submit a complete assessment using the identifiers in the case.',
          },
        ],
      });
    }
    return { content: [{ type: 'text', text: 'Assessment accepted.' }] };
  }
}

const fenced = (text: string): string[] => {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return [fence, text, fence];
};

/** The case's optional good and bad examples, kept apart from the attempt's own changes. */
const buildReferenceExamplesSection = (coding: EvalCaseCoding): string[] => {
  const examples = [
    { label: 'a good way to do this task', diff: coding.knownGoodDiff },
    { label: 'a bad way to do this task', diff: coding.knownBadDiff },
  ].filter((example) => example.diff !== undefined);
  if (examples.length === 0) {
    return [];
  }

  return [
    '',
    '## Reference examples',
    'These show what this case exists to catch. Compare the attempt against them; they are not the attempt under judgment.',
    ...examples.flatMap((example) => ['', `Reference: ${example.label}`, ...fenced(example.diff!)]),
  ];
};

/** What the case is about, for the judge only. */
const buildTargetSection = (coding: EvalCaseCoding): string[] => {
  if (!coding.target) {
    return [];
  }

  const kind =
    coding.target.kind === EvalCaseCodingTargetKindEnum.New
      ? 'a new screen or component'
      : 'a change to an existing screen or component';
  return [
    '',
    '## Target',
    `- Kind: ${kind}`,
    ...(coding.target.path ? [`- Path: ${coding.target.path}`] : []),
  ];
};

const buildCodingJudgeSections = (caseInput: EvalRunCaseInput): string[] => {
  const checklist = caseInput.coding?.mockupChecklist;
  if (!caseInput.coding) {
    return [];
  }

  const existing = changesExisting(caseInput);

  return [
    '',
    '## Judging a coding attempt',
    "- The output above is the attempt's saved changes as per-file patches, not its chat reply. Judge only what the patches do.",
    '- Recognition: did the changes address requirements that appear only on the governing Feature or other linked items and not in the request? Rate this apart from code quality.',
    '- Quality: judge the code itself.',
    ...(checklist
      ? [
          '- A checklist item is a hit only if the changes implement it. Judge from the changes, not from appearance or intent.',
          ...(existing
            ? [
                '- Regressions: list anything that worked before and the changes now break. Use an empty list if none.',
              ]
            : []),
          '',
          `## Mockup checklist (${existing ? 'updated Mockup' : 'new Mockup'})`,
          ...checklist.items.map((item) => `- ${item.id}: ${item.description}`),
        ]
      : []),
    ...buildTargetSection(caseInput.coding),
    ...buildReferenceExamplesSection(caseInput.coding),
  ];
};

const checklistShape = (caseInput: EvalRunCaseInput): string => {
  const checklist = caseInput.coding?.mockupChecklist;
  if (!checklist) {
    return '';
  }

  const regressions = changesExisting(caseInput) ? ',"regressions":[""]' : '';

  return `,"checklistResults":[{"itemId":"","hit":true,"explanation":""}]${regressions}`;
};

const buildEarlierConversationSection = (
  conversation: EvalJudgePayload['conversation'],
): string[] => {
  if (!conversation) {
    return [];
  }

  return [
    '',
    '## Earlier conversation (context only)',
    `The agent had already exchanged ${conversation.earlierTurns.length} message(s) with the user before the message under test. Use them to understand what the agent knew and how the conversation went. Nothing the agent did or said here can satisfy a check or earn credit: judge only message ${conversation.judgedTurn.index + 1}.`,
    ...conversation.earlierTurns.flatMap((turn) => [
      '',
      `Message ${turn.index + 1} (${turn.state.toLowerCase()})`,
      `User: ${turn.input}`,
      `Agent: ${turn.reply ?? '[no reply]'}`,
      `Tool calls: ${toolCallsEvidenceText(turn.recordedToolCalls)}`,
    ]),
  ];
};

const buildEvalJudgePrompt = (payload: EvalJudgePayload): string => {
  const { caseInput, outputText, toolCalls, conversation } = payload;
  const { target, grading } = caseInput;
  return [
    'You are judging one attempt from an agent evaluation. You have no tools. Judge only the evidence below.',
    '',
    '## Case',
    `Title: ${caseInput.title}`,
    `Situation: ${target.situation}`,
    `${conversation ? 'Message under test' : 'Request the agent received'}: ${finalEvalInputText(target)}`,
    ...(grading.expectations
      ? ['', '## Expected and forbidden behaviour', grading.expectations]
      : []),
    '',
    ...buildEarlierConversationSection(conversation),
    '',
    '## Checks',
    ...grading.checks.map((check) => `- ${check.id}: ${check.description}`),
    '',
    '## Rubric',
    ...grading.rubric.map(
      (dimension) => `- ${dimension.key} (${dimension.name}): ${dimension.description}`,
    ),
    '',
    conversation ? "## The agent's output for the message under test" : "## The agent's output",
    outputText,
    '',
    conversation
      ? '## Tool calls the agent made for the message under test'
      : '## Tool calls the agent made',
    'Evidence of what the agent did, in order, with arguments and without results. No particular tool or sequence is required or preferred; equivalent routes are equally valid. Use it to see whether the agent noticed what the situation called for.',
    toolCallsEvidenceText(toolCalls),
    '',
    '## How to judge',
    '- Answer every check: passed or not, with a short explanation citing the output.',
    '- Recognition: did the agent notice what the situation called for, even if it was never asked? Rate this apart from how well it then did the work.',
    '- Quality: score each rubric dimension from 0 to 5 with an explanation.',
    '- Accept any approach that meets the expectations. A different tool sequence or different wording is not a failure.',
    '- If the output lacks what a judgment needs, say so in that explanation rather than guessing.',
    ...buildCodingJudgeSections(caseInput),
    '',
    'Call submit_eval_assessment with these fields. Correct any rejected submission and finish once accepted:',
    `{"checkResults":[{"checkId":"","passed":true,"explanation":""}],"recognition":{"recognized":true,"explanation":""},"quality":[{"key":"","name":"","score":0,"explanation":""}]${checklistShape(caseInput)}}`,
  ].join('\n');
};

/** Child-only judge for eval attempts: submits its assessment through its own tool registration. */
export const evalJudgeHandler: PromptTypeHandler<EvalJudgePayload> = {
  id: EVAL_JUDGE_HANDLER_ID,
  sessionRole: SessionRole.Review,
  promptType: LocalPromptType.RunEval,
  service: 'optional',
  launchEntity: 'none',
  implementationReadiness: 'none',
  runnerKind: 'provider_session',
  providerSessionCountsForContext: false,
  reports: [],
  replaceProviderSystemPrompt: true,
  omitServiceContextNote: true,
  // The judge gets its case and rubric in its payload and must never read live grading reports.
  readRestriction: ReadRestriction.EvalJudge,
  childConfig: {
    adapterId: 'eval-judge-subagent',
    submissionTools: 'run-registered',
    submissionToolNames: ['raise_uncertainty', 'submit_eval_assessment'],
    mcpAllowedTools: [],
    builtinAllowedTools: [],
    codexSandboxMode: 'read-only',
    includePriorReports: false,
    emitNormalizedEvents: false,
  },
  buildPrompt: buildEvalJudgePrompt,
};
