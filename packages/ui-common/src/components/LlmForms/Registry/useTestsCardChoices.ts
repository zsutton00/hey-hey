import { useState } from "react";
import {
  UpdateTaskResultStatus,
  type TestsCardAddTestsAnswer,
  type TestsCardNotWantedAnswer,
  type TestsCardPayload,
  type UpdateTaskDto,
} from "../../../api";
import { unifiedApiClient } from "../../../clients/serviceClients";
import { useSubmitControllerAuthorizedQuestionAnswer } from "../../../data/hooks/useSubmitControllerAuthorizedQuestionAnswer";
import { getErrorMessage } from "../../../utils/errorUtils";
import { log } from "../../../utils/logger";
import { gapKey, type TestsCardGap } from "./testsCardModel";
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
  /** Whether any item can still be chosen. */
  hasOpen: boolean;
  toTest: number;
  notWanted: number;
  submitting: boolean;
  submit: () => Promise<void>;
}

interface SubmittedChoice {
  state: TestsCardSubmitted;
  /** The saved list the card showed when the choice was sent. */
  reportId: string;
}

const itemIdsOf = (gaps: readonly TestsCardGap[]) =>
  gaps.map(({ itemId }) => itemId);

/** The answer's comma-separated refs, one field per kind of item. */
const refsOf = (gaps: readonly TestsCardGap[]) => {
  const refs = (kind: TestsCardGap["kind"]) =>
    gaps
      .filter((gap) => gap.kind === kind)
      .map(gapKey)
      .join(",");
  const requirements = refs("requirement");
  const mockups = refs("mockup");

  return {
    ...(requirements ? { requirements } : {}),
    ...(mockups ? { mockups } : {}),
  };
};

/**
 * What the person picked for each untested item, and sending it. Not wanted is saved as
 * their own change to the requirement or Mockup; every Add a Test goes to the session in one answer, and a
 * submission with only Not wanted tells the session what was saved. A part that fails keeps its
 * choices, so they can submit again.
 */
export function useTestsCardChoices(
  payload: TestsCardPayload,
  context: FieldComponentProps["context"],
  gaps: readonly TestsCardGap[],
  onRecorded: (featureId: string) => void,
): TestsCardChoices {
  const { organizationId, projectId, agentSessionId } = context;
  const { submit: submitAnswer } = useSubmitControllerAuthorizedQuestionAnswer(
    organizationId,
    projectId,
    agentSessionId,
  );
  const [choices, setChoices] = useState<Record<string, TestsCardChoice>>({});
  const [submitted, setSubmitted] = useState<Record<string, SubmittedChoice>>(
    {},
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [guidance, setGuidance] = useState("");
  const [submitting, setSubmitting] = useState(false);

  /** A request for a Test is answered once the card shows a newer list. */
  const submittedOf = (key: string): TestsCardSubmitted | undefined => {
    const choice = submitted[key];
    const answered =
      choice?.state === "asked" && choice.reportId !== payload.reportId;
    return answered ? undefined : choice?.state;
  };
  const open = gaps.filter((gap) => !submittedOf(gapKey(gap)));
  const chosen = (choice: TestsCardChoice) =>
    open.filter((gap) => choices[gapKey(gap)] === choice);
  const toTest = chosen("add-test");
  const notWanted = chosen("not-wanted");

  const setAll = <T>(
    current: Record<string, T>,
    items: readonly TestsCardGap[],
    value: T,
  ): Record<string, T> => ({
    ...current,
    ...Object.fromEntries(items.map((gap) => [gapKey(gap), value])),
  });

  const markSubmitted = (
    items: readonly TestsCardGap[],
    state: TestsCardSubmitted,
  ) =>
    setSubmitted((current) =>
      setAll(current, items, { state, reportId: payload.reportId }),
    );

  /** Saves one update and marks its items. Says whether it saved. */
  async function saveNotWanted(
    taskId: string,
    updateTaskDto: UpdateTaskDto,
    items: readonly TestsCardGap[],
  ): Promise<boolean> {
    try {
      const response = await unifiedApiClient.updateTask({
        organizationId,
        projectId,
        taskId,
        updateTaskDto,
      });
      const pending =
        response.data.data?.status === UpdateTaskResultStatus.Pending;
      markSubmitted(items, pending ? "waiting-approval" : "not-wanted");
      return true;
    } catch (cause) {
      const message = getErrorMessage(cause, "The choice was not saved.");
      log.error("conversation_viewer", "Not wanted could not be recorded", {
        code: "TESTS_CARD_NOT_WANTED_FAILED",
        taskId,
        itemIds: itemIdsOf(items),
        error: message,
      });
      setErrors((current) => setAll(current, items, message));
      return false;
    }
  }

  /**
   * The same changes as choosing Not wanted on the Feature or Mockup: one per Feature for its
   * requirements, and one per Mockup. Returns the items that saved.
   */
  async function recordNotWanted(items: readonly TestsCardGap[]) {
    const saved: TestsCardGap[] = [];
    const requirements = items.filter(({ kind }) => kind === "requirement");
    for (const featureId of new Set(
      requirements.map(({ featureId }) => featureId),
    )) {
      const own = requirements.filter((gap) => gap.featureId === featureId);
      const requirementOps = own.map(({ itemId }) => ({
        op: "update" as const,
        targetId: itemId,
        testsNotWanted: {},
      }));
      if (await saveNotWanted(featureId, { requirementOps }, own)) {
        saved.push(...own);
        onRecorded(featureId);
      }
    }
    for (const mockup of items.filter(({ kind }) => kind === "mockup")) {
      if (
        await saveNotWanted(mockup.itemId, { testsNotWanted: {} }, [mockup])
      ) {
        saved.push(mockup);
      }
    }
    return saved;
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
  async function tellNotWanted(items: readonly TestsCardGap[]) {
    try {
      await answer({ action: "not_wanted", ...refsOf(items) });
    } catch (cause) {
      log.error("conversation_viewer", "Not wanted could not be sent", {
        code: "TESTS_CARD_NOT_WANTED_NOT_SENT",
        requestId: payload.requestId,
        itemIds: itemIdsOf(items),
        error: getErrorMessage(cause, "The request was not sent."),
      });
    }
  }

  async function askForTests(items: readonly TestsCardGap[]) {
    const wanted = guidance.trim();
    const answers = {
      action: "add_tests",
      ...refsOf(items),
      ...(wanted ? { guidance: wanted } : {}),
    } satisfies TestsCardAddTestsAnswer;
    try {
      await answer(answers);
      markSubmitted(items, "asked");
      // An item that comes back without a Test is a new choice, with nothing picked in advance.
      const asked = new Set(items.map(gapKey));
      setChoices((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([key]) => !asked.has(key)),
        ),
      );
      setGuidance("");
    } catch (cause) {
      const message = getErrorMessage(cause, "The request was not sent.");
      log.error("conversation_viewer", "Asking for Tests failed", {
        code: "TESTS_CARD_ADD_TESTS_FAILED",
        requestId: payload.requestId,
        itemIds: itemIdsOf(items),
        error: message,
      });
      setErrors((current) => setAll(current, items, message));
    }
  }

  async function submit() {
    setSubmitting(true);
    setErrors({});
    const saved = await recordNotWanted(notWanted);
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
    submittedOf,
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
