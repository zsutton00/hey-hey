import { useState } from "react";
import {
  UpdateTaskResultStatus,
  type TestsCardAddTestsAnswer,
  type TestsCardNotNowAnswer,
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

/** `not-wanted` is the lasting choice, shown as Don't offer again. */
export type TestsCardChoice = "add-test" | "not-now" | "not-wanted";

/** Where a submitted choice stands until the card or the Feature shows its result. */
export type TestsCardSubmitted =
  "asked" | "not-now" | "waiting-approval" | "not-wanted";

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
  notNow: number;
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

/** Comma-separated refs, the form an answer carries them in; undefined when there are none. */
const refsOf = (
  gaps: readonly TestsCardGap[],
  kind: TestsCardGap["kind"],
): string | undefined =>
  gaps
    .filter((gap) => gap.kind === kind)
    .map(gapKey)
    .join(",") || undefined;

/** The items an answer acts on, one field per kind of item. */
const chosenRefs = (gaps: readonly TestsCardGap[]) => {
  const requirements = refsOf(gaps, "requirement");
  const mockups = refsOf(gaps, "mockup");

  return {
    ...(requirements ? { requirements } : {}),
    ...(mockups ? { mockups } : {}),
  };
};

/** The items an answer says were put off. */
const notNowRefs = (gaps: readonly TestsCardGap[]) => {
  const notNowRequirements = refsOf(gaps, "requirement");
  const notNowMockups = refsOf(gaps, "mockup");

  return {
    ...(notNowRequirements ? { notNowRequirements } : {}),
    ...(notNowMockups ? { notNowMockups } : {}),
  };
};

type TestsCardAnswer =
  TestsCardAddTestsAnswer | TestsCardNotWantedAnswer | TestsCardNotNowAnswer;

/**
 * What the person picked for each untested item, and sending it. Don't offer again is saved as
 * their own change to the requirement or Mockup. Everything the session must hear goes in one
 * answer: the Tests to add or the lasting choices saved, the items put off with Not now, and the
 * guidance. Not now saves nothing on the item. A part that fails keeps its choices, so they can
 * submit again.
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

  /** Items the saved card remembers as put off, after a reload or on another screen. */
  const savedNotNow = new Set([
    ...(payload.notNowRequirements ?? []).map(({ featureId, requirementId }) =>
      gapKey({ featureId, itemId: requirementId }),
    ),
    ...(payload.notNowMockups ?? []).map(({ featureId, mockupId }) =>
      gapKey({ featureId, itemId: mockupId }),
    ),
  ]);

  /** A request for a Test is answered once the card shows a newer list. */
  const submittedOf = (key: string): TestsCardSubmitted | undefined => {
    const choice = submitted[key];
    const answered =
      choice?.state === "asked" && choice.reportId !== payload.reportId;
    if (choice && !answered) {
      return choice.state;
    }
    return savedNotNow.has(key) ? "not-now" : undefined;
  };
  const open = gaps.filter((gap) => !submittedOf(gapKey(gap)));
  const chosen = (choice: TestsCardChoice) =>
    open.filter((gap) => choices[gapKey(gap)] === choice);
  const toTest = chosen("add-test");
  const notNow = chosen("not-now");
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
      log.error("conversation_viewer", "Don't offer again could not be saved", {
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
   * The same changes as marking Tests not wanted on the Feature or Mockup: one per Feature for its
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

  /** The one answer for everything submitted, or undefined when nothing is left to report. */
  function answerFor(
    saved: readonly TestsCardGap[],
  ): TestsCardAnswer | undefined {
    const written = guidance.trim();
    const alongside = {
      ...notNowRefs(notNow),
      ...(written ? { guidance: written } : {}),
    };

    if (toTest.length > 0) {
      return { action: "add_tests", ...chosenRefs(toTest), ...alongside };
    }
    if (saved.length > 0) {
      return { action: "not_wanted", ...chosenRefs(saved), ...alongside };
    }
    return notNow.length > 0 ? { action: "not_now", ...alongside } : undefined;
  }

  /** Lasting choices are already saved, so a failure leaves only the other items to send again. */
  async function sendAnswer(answers: TestsCardAnswer) {
    const unsent = [...toTest, ...notNow];
    try {
      await submitAnswer({
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        agentType: payload.agentType,
        idempotencyToken: crypto.randomUUID(),
        answers: { ...answers },
      });
    } catch (cause) {
      const message = getErrorMessage(cause, "The request was not sent.");
      log.error("conversation_viewer", "Tests card choices were not sent", {
        code: "TESTS_CARD_ANSWER_NOT_SENT",
        requestId: payload.requestId,
        action: answers.action,
        itemIds: itemIdsOf(unsent),
        error: message,
      });
      setErrors((current) => setAll(current, unsent, message));
      return;
    }

    markSubmitted(toTest, "asked");
    markSubmitted(notNow, "not-now");
    // An item that comes back without a Test is a new choice, with nothing picked in advance.
    const sent = new Set(unsent.map(gapKey));
    setChoices((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([key]) => !sent.has(key)),
      ),
    );
    setGuidance("");
  }

  async function submit() {
    setSubmitting(true);
    setErrors({});
    const saved = await recordNotWanted(notWanted);
    const answers = answerFor(saved);
    if (answers) {
      await sendAnswer(answers);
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
    notNow: notNow.length,
    notWanted: notWanted.length,
    submitting,
    submit,
  };
}
