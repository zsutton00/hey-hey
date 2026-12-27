import type { ConversationMessage } from "../../../types/conversation";
import {
  findFinalMessage,
  findFirstNewMessage,
  findSavedBlock,
  findTimelineElements,
  type ConversationPlace,
} from "./conversationPlace";
import {
  navigateToConversationTarget,
  readingLine,
} from "./conversationScrollController";

/** How long messages stay hidden while waiting to be positioned. */
export const OPENING_REVEAL_LIMIT_MS = 2200;
/** How long opening may wait for late content before it stops for good. */
export const OPENING_LIMIT_MS = 10_000;

const DRIFT_PX = 1;
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

export interface OpeningConversation {
  messages: ConversationMessage[];
  /** False while the messages may still be an older cached copy. */
  isRefreshed: boolean;
  coveredTop: number;
}

interface ConversationOpeningOptions {
  owner: HTMLElement;
  place: ConversationPlace | null;
  read: () => OpeningConversation;
  /** The messages are where the reader should see them, or waited long enough. */
  onPositioned: () => void;
  /** The opening move is done, or the reader took over. */
  onLanded: () => void;
}

export interface ConversationOpening {
  /** Re-checks after messages change. */
  update: () => void;
  /** Leaves the reader where they are. */
  yieldToReader: () => void;
  stop: () => void;
}

/** Where to land. Without a place, the top of the message. */
interface Destination {
  messageId: string;
  place: ConversationPlace | null;
}

interface Landing extends Destination {
  target: HTMLElement;
  /** Where the target came to rest, relative to the reading line. */
  restingTop: number;
  messageHeight: number;
  messageCount: number;
}

function chooseDestination(
  elements: HTMLElement[],
  place: ConversationPlace | null,
  { messages, isRefreshed }: OpeningConversation,
  mustChoose: boolean,
): Destination | null {
  const isCurrent = isRefreshed || mustChoose;
  const saved = elements.find(
    (element) => element.dataset.messageId === place?.messageId,
  );

  if (place && saved) {
    if (!place.reachedEnd) {
      return { messageId: place.messageId, place };
    }
    if (!isCurrent) {
      return null;
    }

    const firstNew = findFirstNewMessage(elements, messages, place.newest);
    return firstNew?.dataset.messageId
      ? { messageId: firstNew.dataset.messageId, place: null }
      : { messageId: place.messageId, place };
  }

  const latestId = messages.at(-1)?.message.id;
  const isLatestMounted = elements.some(
    (element) => element.dataset.messageId === latestId,
  );
  const finalId = findFinalMessage(elements)?.dataset.messageId;
  return isCurrent && isLatestMounted && finalId
    ? { messageId: finalId, place: null }
    : null;
}

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches("input, textarea, select, [contenteditable]"));

/**
 * One deliberate move when a conversation opens. It waits for the content it is
 * aiming at, holds it while that content loads, and gives way to the reader.
 */
export function openConversation({
  owner,
  place,
  read,
  onPositioned,
  onLanded,
}: ConversationOpeningOptions): ConversationOpening {
  let isStopped = false;
  let isRevealDue = false;
  let landing: Landing | null = null;
  let settled = { top: owner.scrollTop, height: owner.scrollHeight };
  const observed = new Set<Element>();

  /**
   * Find in page, assistive technology and scrollbars scroll without an input
   * event. The browser itself only scrolls here when the content resizes.
   */
  const hasReaderScrolled = (): boolean =>
    owner.scrollHeight === settled.height &&
    Math.abs(owner.scrollTop - settled.top) > DRIFT_PX;

  /** An element moves only when something on its path to the owner resizes. */
  const observeSizes = (from: HTMLElement) => {
    for (
      let element: HTMLElement | null = from;
      element && owner.contains(element);
      element = element.parentElement
    ) {
      if (!observed.has(element)) {
        observed.add(element);
        resizes.observe(element);
      }
    }
  };

  const moveTo = (target: HTMLElement, offset: number, coveredTop: number) =>
    navigateToConversationTarget(owner, target, {
      coveredTop,
      offset,
      behavior: "instant",
    });

  const topFromLine = (target: HTMLElement, coveredTop: number): number =>
    target.getBoundingClientRect().top - readingLine(owner, coveredTop);

  const land = (
    destination: Destination,
    message: HTMLElement,
    conversation: OpeningConversation,
  ) => {
    const { coveredTop, messages } = conversation;
    const target = destination.place
      ? findSavedBlock(message, destination.place)
      : message;
    observeSizes(target ?? message);

    if (target) {
      moveTo(target, destination.place?.blockOffset ?? 0, coveredTop);
      landing = {
        ...destination,
        target,
        restingTop: topFromLine(target, coveredTop),
        messageHeight: message.getBoundingClientRect().height,
        messageCount: messages.length,
      };
      onPositioned();
      onLanded();
      return;
    }

    if (isRevealDue && destination.place) {
      // The block is still loading: show the closest position and keep waiting.
      const { height } = message.getBoundingClientRect();
      moveTo(
        message,
        Math.min(destination.place.messageOffset, height),
        coveredTop,
      );
    }
  };

  /** Late content may shift what the reader landed on, or bring it in reach. */
  const hold = (
    current: Landing,
    message: HTMLElement,
    { coveredTop, messages }: OpeningConversation,
  ) => {
    const target = current.target.isConnected
      ? current.target
      : current.place
        ? findSavedBlock(message, current.place)
        : message;
    if (!target) {
      return;
    }

    observeSizes(target);
    const messageHeight = message.getBoundingClientRect().height;
    const isReplyArriving =
      messages.length !== current.messageCount ||
      messages.at(-1)?.state === "system_processing";
    const hasLoadedMore =
      current.place !== null || messageHeight !== current.messageHeight;
    const intendedTop = 0 - (current.place?.blockOffset ?? 0);
    const wantedTop =
      !isReplyArriving && hasLoadedMore ? intendedTop : current.restingTop;

    if (Math.abs(topFromLine(target, coveredTop) - wantedTop) > DRIFT_PX) {
      moveTo(target, -wantedTop, coveredTop);
    }

    landing = {
      ...current,
      target,
      messageHeight,
      restingTop: isReplyArriving
        ? current.restingTop
        : topFromLine(target, coveredTop),
    };
  };

  const position = () => {
    const conversation = read();
    const elements = findTimelineElements(owner, conversation.messages);
    const destination =
      landing ?? chooseDestination(elements, place, conversation, isRevealDue);
    const message = elements.find(
      (element) => element.dataset.messageId === destination?.messageId,
    );
    if (!destination || !message) {
      return;
    }

    if (landing) {
      hold(landing, message, conversation);
    } else {
      land(destination, message, conversation);
    }
  };

  const update = () => {
    if (isStopped) {
      return;
    }
    if (hasReaderScrolled()) {
      yieldToReader();
      return;
    }

    position();
    settled = { top: owner.scrollTop, height: owner.scrollHeight };
  };

  const mutations = new MutationObserver(update);
  const resizes = new ResizeObserver(update);
  const input = new AbortController();

  const stop = () => {
    isStopped = true;
    mutations.disconnect();
    resizes.disconnect();
    input.abort();
    clearTimeout(revealTimer);
    clearTimeout(limitTimer);
  };

  const yieldToReader = () => {
    if (isStopped) {
      return;
    }

    stop();
    onPositioned();
    onLanded();
  };

  const revealTimer = setTimeout(() => {
    isRevealDue = true;
    update();
    onPositioned();
  }, OPENING_REVEAL_LIMIT_MS);
  const limitTimer = setTimeout(yieldToReader, OPENING_LIMIT_MS);

  const listen = { passive: true, signal: input.signal };
  owner.addEventListener(
    "wheel",
    ({ deltaX, deltaY }) => {
      // A sideways swipe is the browser's Back gesture, not reading.
      if (Math.abs(deltaY) >= Math.abs(deltaX)) {
        yieldToReader();
      }
    },
    listen,
  );
  owner.addEventListener(
    "scroll",
    () => {
      if (hasReaderScrolled()) {
        yieldToReader();
      }
    },
    listen,
  );
  owner.addEventListener("touchmove", yieldToReader, listen);
  owner.addEventListener("pointerdown", yieldToReader, listen);
  owner.ownerDocument.addEventListener(
    "keydown",
    ({ key, target }) => {
      if (SCROLL_KEYS.has(key) && !isTyping(target)) {
        yieldToReader();
      }
    },
    listen,
  );

  mutations.observe(owner, { childList: true, subtree: true });
  update();

  return { update, yieldToReader, stop };
}
