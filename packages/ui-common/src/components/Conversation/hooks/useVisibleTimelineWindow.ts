import { useCallback, useLayoutEffect, useState } from "react";
import type { ConversationMessage } from "../../../types/conversation";

interface UseVisibleTimelineWindowProps {
  timeline: ConversationMessage[];
  /** How many of the newest messages show on open. Unset shows everything. */
  maxVisibleMessages: number | undefined;
  /** True once the messages have been brought up to date since opening. */
  isSettled: boolean;
  /** A message still awaiting a reply, which must not be hidden. */
  requiredMessageId: string | undefined;
}

interface UseVisibleTimelineWindowReturn {
  firstVisibleIndex: number;
  revealLoadedMessages: () => void;
}

/**
 * Limits what an opened conversation shows. Once settled, the first visible
 * message stays put, so later messages never push earlier ones out of view.
 */
export const useVisibleTimelineWindow = ({
  timeline,
  maxVisibleMessages,
  isSettled,
  requiredMessageId,
}: UseVisibleTimelineWindowProps): UseVisibleTimelineWindowReturn => {
  const [isRevealed, setIsRevealed] = useState(false);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const isLimited = maxVisibleMessages !== undefined && !isRevealed;
  const indexOfMessage = (messageId: string): number =>
    timeline.findIndex(({ message }) => message.id === messageId);

  let firstVisibleIndex = 0;
  if (isLimited) {
    const anchorIndex = anchorId ? indexOfMessage(anchorId) : -1;
    firstVisibleIndex =
      anchorIndex >= 0
        ? anchorIndex
        : Math.max(0, timeline.length - maxVisibleMessages);

    const requiredIndex = requiredMessageId
      ? indexOfMessage(requiredMessageId)
      : -1;
    if (requiredIndex >= 0) {
      firstVisibleIndex = Math.min(firstVisibleIndex, requiredIndex);
    }
  }

  const firstVisibleId = timeline[firstVisibleIndex]?.message.id;
  useLayoutEffect(() => {
    if (isLimited && isSettled && firstVisibleId) {
      setAnchorId(firstVisibleId);
    }
  }, [isLimited, isSettled, firstVisibleId]);

  const revealLoadedMessages = useCallback(() => setIsRevealed(true), []);

  return { firstVisibleIndex, revealLoadedMessages };
};
