import type {
  MessageResponseDto,
  OpenItemsTriagePayload,
  UIElementPayload,
} from "../../api";

function isOpenItemsTriagePayload(
  payload: UIElementPayload | undefined,
): payload is OpenItemsTriagePayload {
  return (
    !!payload &&
    typeof payload === "object" &&
    "summary" in payload &&
    typeof payload.summary === "string" &&
    "suggestions" in payload &&
    Array.isArray(payload.suggestions)
  );
}

/**
 * Expands a review's submitted request ids into every message id that belongs
 * to a request: a follow-up's USER row, and for a launching send, the
 * start-run trigger row plus the USER row it carries as `sourceUserMessageId`.
 */
function reviewRequestRows(
  messages: readonly MessageResponseDto[],
  requestMessageIds: readonly string[],
): ReadonlySet<string> {
  const parents = new Set(requestMessageIds);
  for (const message of messages) {
    if (!parents.has(message.id)) continue;
    const trigger = message.data.triggersAgent;
    if (
      trigger &&
      "sourceUserMessageId" in trigger &&
      trigger.sourceUserMessageId
    )
      parents.add(trigger.sourceUserMessageId);
  }
  return parents;
}

/**
 * When the review's own request first appeared in the conversation, or null
 * while none of its requests is present yet. Anything written before this
 * belongs to an earlier or discarded review.
 */
export function openItemsTriageReviewStartedAt(
  messages: readonly MessageResponseDto[],
  requestMessageIds: readonly string[],
): string | null {
  const requestRows = reviewRequestRows(messages, requestMessageIds);
  let earliest: string | null = null;
  for (const message of messages) {
    if (!requestRows.has(message.id)) continue;
    if (
      earliest === null ||
      Date.parse(message.createdAt) < Date.parse(earliest)
    )
      earliest = message.createdAt;
  }
  return earliest;
}

/**
 * The feature consumes its structured output, never the agent's execution
 * transcript. Every review has its own conversation, so the latest result in it
 * is the review's result.
 */
export function latestOpenItemsTriageResult(
  messages: readonly MessageResponseDto[],
) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.type !== "SYSTEM") continue;
    for (const element of message.data.uiElements ?? []) {
      if (
        element.type === "open_items_triage" &&
        isOpenItemsTriagePayload(element.payload)
      ) {
        return {
          payload: element.payload,
          scope: `${message.conversationId}:${message.id}:${element.id}`,
        };
      }
    }
  }
  return null;
}
