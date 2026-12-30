import {
  Alert,
  Button,
  Checkbox,
  Chip,
  FormControlLabel,
  Radio,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import React from "react";
import { type AgentQuestion, type AgentQuestionPayload } from "../../../api";
import { NumberedOptionCard, QuestionFrame } from "../../Uncertainties";
import { CommandApprovalCard } from "./CommandApprovalCard";
import type { FieldComponentProps, FieldConfig } from "./types";
import { useAnswerAgentQuestion } from "./useAnswerAgentQuestion";
import { useProjectAccess } from "../../ProjectAccess";

const OTHER_OPTION = "__other__";
const MULTI_SELECT_SEPARATOR = ", ";

interface QuestionSelection {
  selected: string[];
  otherText: string;
}

interface AgentQuestionFieldConfig extends Omit<FieldConfig, "payload"> {
  payload: AgentQuestionPayload;
}

export interface AgentQuestionFieldProps extends Omit<
  FieldComponentProps<AgentQuestionPayload>,
  "config"
> {
  config: AgentQuestionFieldConfig;
}

const emptySelection = (): QuestionSelection => ({
  selected: [],
  otherText: "",
});

const resolveQuestionAnswer = (selection: QuestionSelection): string | null => {
  const otherText = selection.otherText.trim();
  const parts = selection.selected.flatMap((label) =>
    label === OTHER_OPTION ? (otherText ? [otherText] : []) : [label],
  );
  return parts.length > 0 ? parts.join(MULTI_SELECT_SEPARATOR) : null;
};

const toggleSelection = (
  question: AgentQuestion,
  selection: QuestionSelection,
  label: string,
): QuestionSelection => {
  if (!question.multiSelect) {
    return { ...selection, selected: [label] };
  }
  const selected = selection.selected.includes(label)
    ? selection.selected.filter((candidate) => candidate !== label)
    : [...selection.selected, label];
  return { ...selection, selected };
};

export const AgentQuestionField: React.FC<AgentQuestionFieldProps> = (
  props,
) => {
  const { config, context, disabled = false, isSubmitted = false } = props;
  const { commandApproval } = config.payload;

  if (commandApproval) {
    return (
      <CommandApprovalCard
        payload={config.payload}
        approval={commandApproval}
        context={context}
        disabled={disabled || isSubmitted}
      />
    );
  }
  return <Questionnaire {...props} />;
};

const Questionnaire: React.FC<AgentQuestionFieldProps> = ({
  config,
  context,
  disabled = false,
  isSubmitted = false,
}) => {
  const { startAgentSessions } = useProjectAccess();
  const payload = config.payload;
  const [selections, setSelections] = React.useState<QuestionSelection[]>(() =>
    payload.questions.map(emptySelection),
  );
  const {
    answers: resolvedAnswers,
    isSending,
    error,
    send,
  } = useAnswerAgentQuestion(payload, context);

  const answers = payload.questions.map((_, index) =>
    resolveQuestionAnswer(selections[index] ?? emptySelection()),
  );
  const isComplete = answers.every((answer) => answer !== null);
  const isLocked =
    disabled || isSubmitted || isSending || resolvedAnswers !== null;

  const updateSelection = (
    index: number,
    update: (selection: QuestionSelection) => QuestionSelection,
  ) => {
    setSelections((current) =>
      current.map((selection, candidate) =>
        candidate === index ? update(selection) : selection,
      ),
    );
  };

  const handleSubmit = () => {
    if (isLocked || !isComplete) {
      return;
    }
    void send(
      Object.fromEntries(
        payload.questions.map((question, index) => [
          question.question,
          answers[index] as string,
        ]),
      ),
    );
  };

  if (resolvedAnswers) {
    return (
      <Stack
        spacing={1.5}
        data-testid={`agent-question-answered-${payload.requestId}`}
      >
        {payload.questions.map((question, index) => (
          <QuestionFrame
            key={`${question.question}-${String(index)}`}
            testId={`agent-question-answered-frame-${String(index)}`}
            showAnswerBand={false}
          >
            <Stack spacing={0.5}>
              {question.header ? (
                <Chip
                  label={question.header}
                  size="small"
                  sx={{ alignSelf: "flex-start" }}
                />
              ) : null}
              <Typography variant="subtitle1" fontWeight={600}>
                {question.question}
              </Typography>
              <Typography
                variant="body2"
                color="text.secondary"
                data-testid={`agent-question-answer-${String(index)}`}
              >
                {resolvedAnswers[question.question] ?? "—"}
              </Typography>
            </Stack>
          </QuestionFrame>
        ))}
      </Stack>
    );
  }

  return (
    <Stack
      spacing={2}
      data-testid={`agent-question-field-${payload.requestId}`}
    >
      {payload.questions.map((question, index) => {
        const selection = selections[index] ?? emptySelection();
        const Control = question.multiSelect ? Checkbox : Radio;
        const otherSelected = selection.selected.includes(OTHER_OPTION);
        return (
          <QuestionFrame
            key={`${question.question}-${String(index)}`}
            testId={`agent-question-${String(index)}`}
          >
            <Stack spacing={1}>
              {question.header ? (
                <Chip
                  label={question.header}
                  size="small"
                  sx={{ alignSelf: "flex-start" }}
                />
              ) : null}
              <Typography variant="subtitle1" fontWeight={600}>
                {question.question}
              </Typography>
              {question.options.map((option, optionIndex) => (
                <NumberedOptionCard
                  key={option.label}
                  index={optionIndex}
                  selected={selection.selected.includes(option.label)}
                >
                  <FormControlLabel
                    disabled={isLocked}
                    sx={{ m: 0, alignItems: "flex-start" }}
                    control={
                      <Control
                        sx={{ py: 0.25 }}
                        checked={selection.selected.includes(option.label)}
                        onChange={() => {
                          updateSelection(index, (current) =>
                            toggleSelection(question, current, option.label),
                          );
                        }}
                      />
                    }
                    label={
                      <Stack>
                        <Typography variant="body2">{option.label}</Typography>
                        {option.description ? (
                          <Typography variant="caption" color="text.secondary">
                            {option.description}
                          </Typography>
                        ) : null}
                      </Stack>
                    }
                  />
                </NumberedOptionCard>
              ))}
              <FormControlLabel
                disabled={isLocked}
                control={
                  <Control
                    checked={otherSelected}
                    onChange={() => {
                      updateSelection(index, (current) =>
                        toggleSelection(question, current, OTHER_OPTION),
                      );
                    }}
                  />
                }
                label={<Typography variant="body2">Other</Typography>}
              />
              {otherSelected ? (
                <TextField
                  size="small"
                  placeholder="Type your answer"
                  value={selection.otherText}
                  disabled={isLocked}
                  onChange={(event) => {
                    const otherText = event.target.value;
                    updateSelection(index, (current) => ({
                      ...current,
                      otherText,
                    }));
                  }}
                  inputProps={{
                    "data-testid": `agent-question-other-${String(index)}`,
                  }}
                />
              ) : null}
            </Stack>
          </QuestionFrame>
        );
      })}

      {startAgentSessions && (
        <Button
          variant="contained"
          sx={{ alignSelf: "flex-start" }}
          disabled={isLocked || !isComplete}
          onClick={handleSubmit}
          data-testid={`agent-question-submit-${payload.requestId}`}
        >
          Submit answers
        </Button>
      )}

      {error ? (
        <Alert
          severity="error"
          data-testid={`agent-question-error-${payload.requestId}`}
        >
          {error}
        </Alert>
      ) : null}
    </Stack>
  );
};
