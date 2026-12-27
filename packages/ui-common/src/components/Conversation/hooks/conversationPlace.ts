import type { ConversationMessage } from "../../../types/conversation";
import log from "../../../utils/logger";
import { readingLine } from "./conversationScrollController";

/** One step from an element to the child being read. */
interface RouteStep {
  tag: string;
  index: number;
}

export interface NewestMessage {
  id: string;
  createdAt: string;
}

/**
 * Where a reader left a conversation. It names the block being read rather than
 * a scroll distance, so it holds when content above it changes height.
 */
export interface ConversationPlace {
  /** The first visible message. */
  messageId: string;
  /** From that message down to the block at the reading line. */
  route: RouteStep[];
  /** How far into the block the reading line fell. */
  blockOffset: number;
  /** How far into the message it fell, for when the block is not there. */
  messageOffset: number;
  reachedEnd: boolean;
  /** The newest message the reader has been offered. */
  newest: NewestMessage;
}

/** Positions are fractional in browsers, so edges this close are the same. */
const SAME_LINE_PX = 1;

const storageKey = (conversationId: string): string =>
  `hey-hey.conversation-place.${conversationId}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isRouteStep = (value: unknown): value is RouteStep =>
  isRecord(value) &&
  typeof value.tag === "string" &&
  Number.isInteger(value.index);

const isConversationPlace = (value: unknown): value is ConversationPlace =>
  isRecord(value) &&
  typeof value.messageId === "string" &&
  Array.isArray(value.route) &&
  value.route.every(isRouteStep) &&
  Number.isFinite(value.blockOffset) &&
  Number.isFinite(value.messageOffset) &&
  typeof value.reachedEnd === "boolean" &&
  isRecord(value.newest) &&
  typeof value.newest.id === "string" &&
  typeof value.newest.createdAt === "string";

export function readConversationPlace(
  conversationId: string,
): ConversationPlace | null {
  try {
    const stored = sessionStorage.getItem(storageKey(conversationId));
    if (stored === null) {
      return null;
    }

    const place: unknown = JSON.parse(stored);
    if (isConversationPlace(place)) {
      return place;
    }

    log.warn("conversation_viewer", "Saved reading place has the wrong shape", {
      conversationId,
    });
  } catch (error) {
    log.warn("conversation_viewer", "Saved reading place could not be read", {
      conversationId,
      error,
    });
  }

  return null;
}

export function writeConversationPlace(
  conversationId: string,
  place: ConversationPlace,
): void {
  try {
    sessionStorage.setItem(storageKey(conversationId), JSON.stringify(place));
  } catch (error) {
    log.warn("conversation_viewer", "Reading place could not be saved", {
      conversationId,
      error,
    });
  }
}

/**
 * The timeline's own message elements. Forms and plan cards repeat the
 * attribute inside a message, so only the outermost ones count.
 */
export function findTimelineElements(
  owner: HTMLElement,
  messages: ConversationMessage[],
): HTMLElement[] {
  const ids = new Set<string>(messages.map(({ message }) => message.id));

  return Array.from(
    owner.querySelectorAll<HTMLElement>("[data-message-id]"),
  ).filter(
    (element) =>
      ids.has(element.dataset.messageId ?? "") &&
      !element.parentElement?.closest("[data-message-id]"),
  );
}

/** Some messages, such as a turn that only replied with a card, show nothing. */
const isDisplayed = (element: HTMLElement): boolean =>
  element.getBoundingClientRect().height > 0;

/** When nothing displays, the last message still marks where the reader is. */
export const findFinalMessage = (
  elements: HTMLElement[],
): HTMLElement | undefined =>
  [...elements].reverse().find(isDisplayed) ?? elements.at(-1);

export function findFirstNewMessage(
  elements: HTMLElement[],
  messages: ConversationMessage[],
  newest: NewestMessage,
): HTMLElement | undefined {
  const newestIndex = messages.findIndex(
    ({ message }) => message.id === newest.id,
  );
  const newIds = new Set<string>(
    messages
      .filter(({ message }, index) =>
        newestIndex >= 0
          ? index > newestIndex
          : message.createdAt > newest.createdAt,
      )
      .map(({ message }) => message.id),
  );

  return elements.find(
    (element) =>
      newIds.has(element.dataset.messageId ?? "") && isDisplayed(element),
  );
}

/** Text runs and floating controls move with their block, so the block is kept. */
function isBlock(element: Element): element is HTMLElement {
  if (!(element instanceof HTMLElement)) {
    return false;
  }

  const { display, position } = getComputedStyle(element);
  return (
    display !== "inline" && position !== "absolute" && position !== "fixed"
  );
}

function findBlockAtLine(
  message: HTMLElement,
  line: number,
): { block: HTMLElement; route: RouteStep[] } {
  const route: RouteStep[] = [];
  let block = message;

  while (block.getBoundingClientRect().top < line - SAME_LINE_PX) {
    const children = Array.from(block.children);
    const index = children.findIndex((child) => {
      const { bottom, height } = child.getBoundingClientRect();
      return height > 0 && bottom > line + SAME_LINE_PX && isBlock(child);
    });
    const child = children[index];
    if (!(child instanceof HTMLElement)) {
      break;
    }

    route.push({ tag: child.tagName, index });
    block = child;
  }

  return { block, route };
}

/** The saved block, once it and the content at the saved offset exist. */
export function findSavedBlock(
  message: HTMLElement,
  { route, blockOffset }: ConversationPlace,
): HTMLElement | null {
  let block: Element = message;

  for (const { tag, index } of route) {
    const child = block.children[index];
    if (child?.tagName !== tag) {
      return null;
    }

    block = child;
  }

  const isTallEnough =
    blockOffset <= block.getBoundingClientRect().height + SAME_LINE_PX;
  return block instanceof HTMLElement && isTallEnough ? block : null;
}

export function capturePlace(
  owner: HTMLElement,
  messages: ConversationMessage[],
  coveredTop: number,
  unseenAfter: NewestMessage | null,
): ConversationPlace | null {
  const line = readingLine(owner, coveredTop);
  const elements = findTimelineElements(owner, messages);
  const final = findFinalMessage(elements);
  const newest = messages.at(-1)?.message;
  if (!final || !newest) {
    return null;
  }

  const first =
    elements.find(
      (element) =>
        isDisplayed(element) &&
        element.getBoundingClientRect().bottom > line + SAME_LINE_PX,
    ) ?? final;
  const { block, route } = findBlockAtLine(first, line);
  const viewBottom =
    owner.getBoundingClientRect().top + owner.clientTop + owner.clientHeight;

  return {
    messageId: first.dataset.messageId ?? "",
    route,
    blockOffset: line - block.getBoundingClientRect().top,
    messageOffset: line - first.getBoundingClientRect().top,
    reachedEnd:
      final.getBoundingClientRect().bottom <= viewBottom + SAME_LINE_PX,
    newest: unseenAfter ?? { id: newest.id, createdAt: newest.createdAt },
  };
}
