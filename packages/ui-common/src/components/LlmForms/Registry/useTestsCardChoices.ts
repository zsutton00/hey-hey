import { useState } from "react";
import {
  UpdateTaskResultStatus,
  type RequirementTestsUncoveredRequirement,
  type TestsCardAddTestsAnswer,
  type TestsCardNotWantedAnswer,
  type TestsCardPayload,
} from "../../../api";
import { unifiedApiClient } from "../../../clients/serviceClients";
import { useSubmitControllerAuthorizedQuestionAnswer } from "../../../data/hooks/useSubmitControllerAuthorizedQuestionAnswer";
import { getErrorMessage } from "../../../utils/errorUtils";
import { log } from "../../../utils/logger";
import { requirementKey } from "./testsCardModel";
import type { FieldComponentProps } from "./types";

export type TestsCardChoice = "add-test" | "not-wanted";

/** Where a submitted choice stands until the card or the Feature shows its result. */
export type TestsCardSubmitted = "asked" | "waiting-approval" | "not-wanted";

export interface TestsCardChoices {
  choiceOf: (key: string) => TestsCardChoice | undefined;
  choose: (key: string, choice: TestsCardChoice) => void;
  submittedOf: (key: string) => TestsCardSubmitted | undefined;
  errorOf: (key: string) => string | undefined;
  guidance: string;
  setGuidance: (guidance: string) => void;
  /** Whether any requirement can still be chosen. */
  hasOpen: boolean;
  toTest: number;
  notWanted: number;
  submitting: boolean;
  submit: () => Promise<void>;
}

/**
 * What the person picked for each untested requirement, and sending it. Not wanted is saved as
 * their own change to the requirement; every Add a Test goes to the session in one answer, and a
 * submission with only Not wanted tells the session what was saved. A part that fails keeps its
 * choices, so they can submit again.
 */
export function useTestsCardChoices(
  payload: TestsCardPayload,
  context: FieldComponentProps["context"],
  gaps: readonly RequirementTestsUncoveredRequirement[],
  onRecorded: (featureId: string) => void,
): TestsCardChoices {
  const { organizationId, projectId, agentSessionId } = context;
  const { submit: submitAnswer } = useSubmitControllerAuthorizedQuestionAnswer(
    organizationId,
    projectId,
    agentSessionId,
  );
  const [choices, setChoices] = useState<Record<string, TestsCardChoice>>({});
  const [submitted, setSubmitted] = useState<
    Record<string, TestsCardSubmitted>
  >({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [guidance, setGuidance] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const open = gaps.filter((gap) => !submitted[requirementKey(gap)]);
  const chosen = (choice: TestsCardChoice) =>
    open.filter((gap) => choices[requirementKey(gap)] === choice);
  const toTest = chosen("add-test");
  const notWanted = chosen("not-wanted");

  const setAll = <T>(
    current: Record<string, T>,
    requirements: readonly RequirementTestsUncoveredRequirement[],
    value: T,
  ): Record<string, T> => ({
    ...current,
    ...Object.fromEntries(
      requirements.map((gap) => [requirementKey(gap), value]),
    ),
  });

  /** The same requirement update as choosing Not wanted on the Feature. Says whether it saved. */
  async function recordNotWanted(
    featureId: string,
    requirements: readonly RequirementTestsUncoveredRequirement[],
  ): Promise<boolean> {
    try {
      const response = await unifiedApiClient.updateTask({
        organizationId,
        projectId,
        taskId: featureId,
        updateTaskDto: {
          requirementOps: requirements.map(({ requirementId }) => ({
            op: "update",
            targetId: requirementId,
            testsNotWanted: {},
          })),
        },
      });
      const pending =
        response.data.data?.status === UpdateTaskResultStatus.Pending;
      setSubmitted((current) =>
        setAll(
          current,
          requirements,
          pending ? "waiting-approval" : "not-wanted",
        ),
      );
      onRecorded(featureId);
      return true;
    } catch (cause) {
      const message = getErrorMessage(cause, "The choice was not saved.");
      log.error("conversation_viewer", "Not wanted could not be recorded", {
        code: "TESTS_CARD_NOT_WANTED_FAILED",
        featureId,
        requirementIds: requirements.map(({ requirementId }) => requirementId),
        error: message,
      });
      setErrors((current) => setAll(current, requirements, message));
      return false;
    }
  }

  const answer = (
    answers: TestsCardAddTestsAnswer | TestsCardNotWantedAnswer,
  ) =>
    submitAnswer({
      requestId: payload.requestId,
      sessionId: payload.sessionId,
      agentType: payload.agentType,
      idempotencyToken: crypto.randomUUID(),
      answers: { ...answers },
    });

  /** The choices are already saved, so a failure here leaves nothing to choose again. */
  async function tellNotWanted(
    requirements: readonly RequirementTestsUncoveredRequirement[],
  ) {
    try {
      await answer({
        action: "not_wanted",
        requirements: requirements.map(requirementKey).join(","),
      });
    } catch (cause) {
      log.error("conversation_viewer", "Not wanted could not be sent", {
        code: "TESTS_CARD_NOT_WANTED_NOT_SENT",
        requestId: payload.requestId,
        requirementIds: requirements.map(({ requirementId }) => requirementId),
        error: getErrorMessage(cause, "The request was not sent."),
      });
    }
  }

  async function askForTests(
    requirements: readonly RequirementTestsUncoveredRequirement[],
  ) {
    const wanted = guidance.trim();
    const answers = {
      action: "add_tests",
      requirements: requirements.map(requirementKey).join(","),
      ...(wanted ? { guidance: wanted } : {}),
    } satisfies TestsCardAddTestsAnswer;
    try {
      await answer(answers);
      setSubmitted((current) => setAll(current, requirements, "asked"));
      setGuidance("");
    } catch (cause) {
      const message = getErrorMessage(cause, "The request was not sent.");
      log.error("conversation_viewer", "Asking for Tests failed", {
        code: "TESTS_CARD_ADD_TESTS_FAILED",
        requestId: payload.requestId,
        requirementIds: requirements.map(({ requirementId }) => requirementId),
        error: message,
      });
      setErrors((current) => setAll(current, requirements, message));
    }
  }

  async function submit() {
    setSubmitting(true);
    setErrors({});
    const saved: RequirementTestsUncoveredRequirement[] = [];
    const featureIds = new Set(notWanted.map(({ featureId }) => featureId));
    for (const featureId of featureIds) {
      const requirements = notWanted.filter(
        (gap) => gap.featureId === featureId,
      );
      if (await recordNotWanted(featureId, requirements)) {
        saved.push(...requirements);
      }
    }
    if (toTest.length > 0) {
      await askForTests(toTest);
    } else if (saved.length > 0) {
      await tellNotWanted(saved);
    }
    setSubmitting(false);
  }

  return {
    choiceOf: (key) => choices[key],
    choose: (key, choice) =>
      setChoices((current) => ({ ...current, [key]: choice })),
    submittedOf: (key) => submitted[key],
    errorOf: (key) => errors[key],
    guidance,
    setGuidance,
    hasOpen: open.length > 0,
    toTest: toTest.length,
    notWanted: notWanted.length,
    submitting,
    submit,
  };
}
