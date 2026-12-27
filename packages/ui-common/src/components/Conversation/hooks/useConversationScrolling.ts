import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";
import type { MessageResponseDto } from "../../../api";
import type { ConversationMessage } from "../../../types/conversation";
import { useDataStateLoading } from "../../shared/dataStateLoadingContext";
import {
  openConversation,
  OPENING_REVEAL_LIMIT_MS,
  type ConversationOpening,
} from "./conversationOpening";
import {
  capturePlace,
  findFirstNewMessage,
  findTimelineElements,
  readConversationPlace,
  writeConversationPlace,
  type NewestMessage,
} from "./conversationPlace";
import { navigateToConversationTarget } from "./conversationScrollController";
import { useSubmittedConversationScroll } from "./useSubmittedConversationScroll";

export type ConversationScrollPolicy =
  | {
      mode: "owned";
      ownerRef: RefObject<HTMLElement | null>;
      /** False leaves the reader's position alone when a conversation opens. */
      revealLatestOnOpen?: boolean;
      /** Height hidden under bars pinned over the owner's top. Unset is none. */
      coveredTop?: () => number;
    }
  | { mode: "disabled" };

export const ConversationScrollPolicyContext =
  createContext<ConversationScrollPolicy | null>(null);
export const useOptionalConversationScrollPolicy =
  (): ConversationScrollPolicy | null =>
    useContext(ConversationScrollPolicyContext);
export const DISABLED_CONVERSATION_SCROLL_POLICY = {
  mode: "disabled",
} as const satisfies ConversationScrollPolicy;

interface UseConversationScrollingProps {
  scrollPolicy: ConversationScrollPolicy;
  conversationTimeline: ConversationMessage[];
  conversationId: string | null;
  /** True once the messages have been brought up to date since opening. */
  messagesRefreshed: boolean;
}
interface UseConversationScrollingReturn {
  handleStepClick: (stepIndex: number, message: MessageResponseDto) => void;
  loadOlderMessages: (loadOlder: () => Promise<void>) => Promise<void>;
  initialScrollReady: boolean;
  /** New messages arrived while the reader was away and are still out of view. */
  hasNewMessagesBelow: boolean;
  showNewMessages: () => void;
}

/** One stay in a conversation, from opening it to leaving it. */
interface Visit {
  conversationId: string;
  /** Held because the ref is already empty when the page is taken down. */
  owner: HTMLElement;
  opening: ConversationOpening | null;
  hasLanded: boolean;
  /** Set while messages after it have not been offered to the reader. */
  unseenAfter: NewestMessage | null;
}

/** Counts everything above the view as seen, however far the reader jumped. */
const SEEN_ABOVE_MARGIN = "1000000px 0px 0px 0px";

const findOwnedMessage = (
  owner: HTMLElement,
  messageId: string,
): HTMLElement | null =>
  Array.from(owner.querySelectorAll<HTMLElement>("[data-message-id]")).find(
    (element) => element.dataset.messageId === messageId,
  ) ?? null;
const findOwnedStep = (
  owner: HTMLElement,
  stepIndex: number,
): HTMLElement | null =>
  Array.from(owner.querySelectorAll<HTMLElement>("[data-step-index]")).find(
    (element) => element.dataset.stepIndex === String(stepIndex),
  ) ?? null;

/** Native anchoring owns layout changes; this hook performs explicit moves only. */
export const useConversationScrolling = ({
  scrollPolicy,
  conversationTimeline,
  conversationId,
  messagesRefreshed,
}: UseConversationScrollingProps): UseConversationScrollingReturn => {
  const isOwned = scrollPolicy.mode === "owned";
  const ownerRef = isOwned ? scrollPolicy.ownerRef : null;
  const openingOwnerRef =
    isOwned && scrollPolicy.revealLatestOnOpen !== false ? ownerRef : null;

  const [revealedConversation, setRevealedConversation] = useState<
    string | null
  >(null);
  const [landedConversation, setLandedConversation] = useState<string | null>(
    null,
  );
  const [newMessageId, setNewMessageId] = useState<string | null>(null);
  const [isNewMessageBelow, setIsNewMessageBelow] = useState(false);
  const visitRef = useRef<Visit | null>(null);

  const latestRef = useRef({
    messages: conversationTimeline,
    isRefreshed: messagesRefreshed,
    scrollPolicy,
  });
  latestRef.current = {
    messages: conversationTimeline,
    isRefreshed: messagesRefreshed,
    scrollPolicy,
  };
  const readCoveredTop = useCallback((): number => {
    const { scrollPolicy: policy } = latestRef.current;
    return policy.mode === "owned" ? (policy.coveredTop?.() ?? 0) : 0;
  }, []);
  const yieldOpening = useCallback(
    () => visitRef.current?.opening?.yieldToReader(),
    [],
  );

  const isRevealed = revealedConversation === conversationId;
  const hasMessages = conversationTimeline.length > 0;
  const ready =
    !conversationId || !openingOwnerRef || !hasMessages || isRevealed;
  // Messages may come and go within a visit without opening it again.
  const isOpen = hasMessages || isRevealed;
  useDataStateLoading(!ready);
  useSubmittedConversationScroll(ownerRef, conversationId, {
    readCoveredTop,
    onSubmitted: yieldOpening,
  });

  useLayoutEffect(() => {
    if (!conversationId || !openingOwnerRef || !isOpen) {
      return;
    }

    let visit: Visit | null = null;
    let frame = 0;
    const reveal = () => setRevealedConversation(conversationId);
    const waitForOwner = () => {
      const owner = openingOwnerRef.current;
      if (!owner) {
        frame = requestAnimationFrame(waitForOwner);
        return;
      }

      clearTimeout(ownerLimit);
      const place = readConversationPlace(conversationId);
      const current: Visit = {
        conversationId,
        owner,
        opening: null,
        hasLanded: false,
        unseenAfter: place?.newest ?? null,
      };
      visit = current;
      visitRef.current = current;
      current.opening = openConversation({
        owner,
        place,
        read: () => ({
          messages: latestRef.current.messages,
          isRefreshed: latestRef.current.isRefreshed,
          coveredTop: readCoveredTop(),
        }),
        onPositioned: reveal,
        onLanded: () => {
          current.hasLanded = true;
          setLandedConversation(conversationId);
        },
      });
    };
    frame = requestAnimationFrame(waitForOwner);
    const ownerLimit = setTimeout(reveal, OPENING_REVEAL_LIMIT_MS);

    const savePlace = () => {
      if (!visit?.hasLanded) {
        return;
      }

      const place = capturePlace(
        visit.owner,
        latestRef.current.messages,
        readCoveredTop(),
        visit.unseenAfter,
      );
      if (place) {
        writeConversationPlace(conversationId, place);
      }
    };
    window.addEventListener("pagehide", savePlace);

    return () => {
      // A layout cleanup runs while the old page still has its scroll position.
      savePlace();
      window.removeEventListener("pagehide", savePlace);
      cancelAnimationFrame(frame);
      clearTimeout(ownerLimit);
      visit?.opening?.stop();
      visitRef.current = null;
      setLandedConversation(null);
      setNewMessageId(null);
      setIsNewMessageBelow(false);
    };
  }, [openingOwnerRef, conversationId, isOpen, readCoveredTop]);

  useLayoutEffect(() => {
    visitRef.current?.opening?.update();
  }, [conversationTimeline, messagesRefreshed]);

  // Decided once per visit: later arrivals are offered as they come in.
  const canFindNewMessages =
    landedConversation !== null &&
    landedConversation === conversationId &&
    messagesRefreshed;
  useLayoutEffect(() => {
    const visit = visitRef.current;
    if (!canFindNewMessages || !visit?.unseenAfter) {
      return;
    }

    const { messages } = latestRef.current;
    const firstNew = findFirstNewMessage(
      findTimelineElements(visit.owner, messages),
      messages,
      visit.unseenAfter,
    );
    if (firstNew?.dataset.messageId) {
      setNewMessageId(firstNew.dataset.messageId);
    } else {
      visit.unseenAfter = null;
    }
  }, [canFindNewMessages]);

  const markNewMessagesSeen = useCallback(() => {
    if (visitRef.current) {
      visitRef.current.unseenAfter = null;
    }
    setNewMessageId(null);
    setIsNewMessageBelow(false);
  }, []);

  useEffect(() => {
    const owner = visitRef.current?.owner;
    const target =
      owner && newMessageId ? findOwnedMessage(owner, newMessageId) : null;
    if (!owner || !target) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) {
          markNewMessagesSeen();
        } else {
          setIsNewMessageBelow(true);
        }
      },
      { root: owner, rootMargin: SEEN_ABOVE_MARGIN },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [newMessageId, markNewMessagesSeen]);

  const showNewMessages = useCallback(() => {
    const owner = visitRef.current?.owner;
    const target =
      owner && newMessageId ? findOwnedMessage(owner, newMessageId) : null;
    yieldOpening();
    if (owner && target) {
      navigateToConversationTarget(owner, target, {
        coveredTop: readCoveredTop(),
        behavior: "instant",
      });
    }
    markNewMessagesSeen();
  }, [newMessageId, markNewMessagesSeen, readCoveredTop, yieldOpening]);

  const loadOlderMessages = useCallback(
    (loadOlder: () => Promise<void>) => loadOlder(),
    [],
  );
  const handleStepClick = useCallback(
    (stepIndex: number, message: MessageResponseDto) => {
      const owner = ownerRef?.current;
      if (!owner) {
        return;
      }

      const target =
        findOwnedMessage(owner, message.id) ?? findOwnedStep(owner, stepIndex);
      if (target) {
        yieldOpening();
        navigateToConversationTarget(owner, target, {
          coveredTop: readCoveredTop(),
        });
      }
    },
    [ownerRef, readCoveredTop, yieldOpening],
  );

  return {
    handleStepClick,
    loadOlderMessages,
    initialScrollReady: ready,
    hasNewMessagesBelow: isNewMessageBelow,
    showNewMessages,
  };
};
