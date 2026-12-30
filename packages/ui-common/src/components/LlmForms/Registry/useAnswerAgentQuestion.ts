import { useState } from "react";
import type { AgentQuestionPayload } from "../../../api";
import { useSubmitControllerAuthorizedQuestionAnswer } from "../../../data/hooks/useSubmitControllerAuthorizedQuestionAnswer";
import { getErrorMessage } from "../../../utils/errorUtils";
import type { FieldComponentProps } from "./types";

/** Sends a person's answers to an agent's question, keyed by question text. */
export const useAnswerAgentQuestion = (
  payload: AgentQuestionPayload,
  context: FieldComponentProps["context"],
) => {
  const { submit } = useSubmitControllerAuthorizedQuestionAnswer(
    context.organizationId,
    context.projectId,
    context.agentSessionId,
  );
  const [sentAnswers, setSentAnswers] = useState<Record<string, string> | null>(
    null,
  );
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (answers: Record<string, string>) => {
    setError(null);
    setIsSending(true);
    try {
      await submit({
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        agentType: payload.agentType,
        answers,
        idempotencyToken: payload.idempotencyToken,
      });
      setSentAnswers(answers);
    } catch (submitError) {
      setError(getErrorMessage(submitError, "Failed to send your answer."));
    } finally {
      setIsSending(false);
    }
  };

  return {
    // The persisted answers are the source of truth; the local copy covers the
    // window before the message update round-trips.
    answers: payload.answers ?? sentAnswers,
    isSending,
    error,
    send,
  };
};
