import { describe, expect, it } from "vitest";
import type { MessageResponseDto, OpenItemsTriagePayload } from "../../api";
import {
  latestOpenItemsTriageResult,
  openItemsTriageReviewStartedAt,
} from "./openItemsTriageResult";

const payload = (summary: string): OpenItemsTriagePayload => ({
  summary,
  suggestions: [],
});

function reply(
  id: string,
  parentMessageId: string | undefined,
  summary: string,
): MessageResponseDto {
  return {
    id,
    type: "SYSTEM",
    status: "COMPLETED",
    conversationId: "conversation",
    createdAt: "2026-10-14T08:00:00Z",
    awaitingResponse: false,
    ...(parentMessageId ? { parentMessageId } : {}),
    data: {
      type: "QUESTIONS",
      uiElements: [
        { id: "triage", type: "open_items_triage", payload: payload(summary) },
      ],
    },
  } as MessageResponseDto;
}

function request(
  id: string,
  createdAt = "2026-10-14T08:00:00Z",
): MessageResponseDto {
  return {
    id,
    type: "USER",
    status: "COMPLETED",
    conversationId: "conversation",
    createdAt,
    awaitingResponse: false,
    data: {},
  } as MessageResponseDto;
}

function startTrigger(id: string, sourceUserMessageId: string) {
  return {
    id,
    type: "SYSTEM",
    status: "COMPLETED",
    conversationId: "conversation",
    createdAt: "2026-10-14T08:00:00Z",
    awaitingResponse: false,
    data: {
      type: "TRIGGER",
      triggersAgent: {
        promptType: "start_run",
        operationId: "operation",
        operationFingerprint: "fingerprint",
        triggerMessageId: id,
        sourceUserMessageId,
        payload: {},
      },
    },
  } as unknown as MessageResponseDto;
}

describe("latestOpenItemsTriageResult", () => {
  const summaryOf = (messages: readonly MessageResponseDto[]) =>
    latestOpenItemsTriageResult(messages)?.payload.summary;

  it("finds the result whichever row the server parented it to", () => {
    expect(
      summaryOf([request("fresh"), reply("first", "narration", "First")]),
    ).toBe("First");
  });

  it("takes the newest result after a follow-up", () => {
    expect(
      summaryOf([
        request("fresh"),
        reply("first", "fresh", "First"),
        request("follow"),
        reply("second", "follow", "Second"),
      ]),
    ).toBe("Second");
  });
});

describe("openItemsTriageReviewStartedAt", () => {
  it("is null until the review's request is in the conversation", () => {
    expect(
      openItemsTriageReviewStartedAt([request("old")], ["fresh"]),
    ).toBeNull();
  });

  it("ignores older requests in a reused conversation", () => {
    expect(
      openItemsTriageReviewStartedAt(
        [
          request("old", "2026-10-14T07:00:00Z"),
          request("fresh", "2026-10-14T09:00:00Z"),
        ],
        ["fresh"],
      ),
    ).toBe("2026-10-14T09:00:00Z");
  });

  it("uses the earliest of the trigger and its source user message", () => {
    const trigger = {
      ...startTrigger("trigger", "source"),
      createdAt: "2026-10-14T09:00:05Z",
    } as MessageResponseDto;
    expect(
      openItemsTriageReviewStartedAt(
        [request("source", "2026-10-14T09:00:00Z"), trigger],
        ["trigger"],
      ),
    ).toBe("2026-10-14T09:00:00Z");
  });
});
