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

/** How long to wait for any message to mount before showing the page anyway. */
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
  /** The loaded messages can be shown, even if the view may still move once. */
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
  /** False while newer messages could still change the choice. */
  isFinal: boolean;
}

interface Target {
  element: HTMLElement;
  /** How far into the element the reading line falls. */
  offset: number;
  /** False while the saved block is still loading. */
  isExact: boolean;
}

/** Until it is final, a landing only shows the best position available. */
interface Landing extends Destination, Target {
  /** Where the element came to rest, relative to the reading line. */
  restingTop: number;
  messageHeight: number;
  messageCount: number;
}

function chooseDestination(
  elements: HTMLElement[],
  place: ConversationPlace | null,
  { messages, isRefreshed }: OpeningConversation,
): Destination | null {
  const latestId = messages.at(-1)?.message.id;
  const isCurrent =
    isRefreshed &&
    elements.some((element) => element.dataset.messageId === latestId);
  const isSavedLoaded = elements.some(
    (element) => element.dataset.messageId === place?.messageId,
  );

  if (place && isSavedLoaded) {
    const firstNewId =
      place.reachedEnd && isCurrent
        ? findFirstNewMessage(elements, messages, place.newest)?.dataset
            .messageId
        : undefined;
    return firstNewId
      ? { messageId: firstNewId, place: null, isFinal: true }
      : {
          messageId: place.messageId,
          place,
          isFinal: isCurrent || !place.reachedEnd,
        };
  }

  const finalId = findFinalMessage(elements)?.dataset.messageId;
  return finalId
    ? { messageId: finalId, place: null, isFinal: isCurrent }
    : null;
}

function findTarget(
  message: HTMLElement,
  place: ConversationPlace | null,
): Target {
  if (!place) {
    return { element: message, offset: 0, isExact: true };
  }

  const block = findSavedBlock(message, place);
  if (block) {
    return { element: block, offset: place.blockOffset, isExact: true };
  }

  const { height } = message.getBoundingClientRect();
  return {
    element: message,
    offset: Math.min(place.messageOffset, height),
    isExact: false,
  };
}

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches("input, textarea, select, [contenteditable]"));

/**
 * Shows a conversation at the best position its loaded messages allow, then
 * moves once if the landing place only becomes known later. It holds that place
 * while content loads, and gives way to the reader.
 */
export function openConversation({
  owner,
  place,
  read,
  onPositioned,
  onLanded,
}: ConversationOpeningOptions): ConversationOpening {
  let isStopped = false;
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
    target: Target,
    message: HTMLElement,
    { coveredTop, messages }: OpeningConversation,
  ) => {
    observeSizes(target.element);
    moveTo(target.element, target.offset, coveredTop);
    landing = {
      ...destination,
      ...target,
      isFinal: destination.isFinal && target.isExact,
      restingTop: topFromLine(target.element, coveredTop),
      messageHeight: message.getBoundingClientRect().height,
      messageCount: messages.length,
    };
    onPositioned();
    if (landing.isFinal) {
      onLanded();
    }
  };

  /** Late content may shift what the reader landed on, or bring it in reach. */
  const hold = (
    current: Landing,
    message: HTMLElement,
    { coveredTop, messages }: OpeningConversation,
  ) => {
    const target = current.element.isConnected
      ? current
      : findTarget(message, current.place);
    if (current.isFinal && !target.isExact) {
      return;
    }

    const { element, offset } = target;
    observeSizes(element);
    const messageHeight = message.getBoundingClientRect().height;
    const isReplyArriving =
      messages.length !== current.messageCount ||
      messages.at(-1)?.state === "system_processing";
    const hasLoadedMore =
      current.place !== null || messageHeight !== current.messageHeight;
    const wantedTop =
      current.isFinal && !isReplyArriving && hasLoadedMore
        ? 0 - offset
        : current.restingTop;

    if (Math.abs(topFromLine(element, coveredTop) - wantedTop) > DRIFT_PX) {
      moveTo(element, -wantedTop, coveredTop);
    }

    landing = {
      ...current,
      element,
      offset,
      messageHeight,
      restingTop: isReplyArriving
        ? current.restingTop
        : topFromLine(element, coveredTop),
    };
  };

  const position = () => {
    const conversation = read();
    const elements = findTimelineElements(owner, conversation.messages);
    const findMessage = ({ messageId }: Destination) =>
      elements.find((element) => element.dataset.messageId === messageId);

    if (!landing?.isFinal) {
      const destination = chooseDestination(elements, place, conversation);
      const message = destination && findMessage(destination);
      if (!message) {
        return;
      }

      const target = findTarget(message, destination.place);
      if (!landing || (destination.isFinal && target.isExact)) {
        land(destination, target, message, conversation);
        return;
      }
    }

    const message = findMessage(landing);
    if (message) {
      hold(landing, message, conversation);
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

  const revealTimer = setTimeout(onPositioned, OPENING_REVEAL_LIMIT_MS);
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
