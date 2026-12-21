import type { SystemMessageData } from "../../../api";
import { useConversationMessages } from "../../../data/hooks/useConversationMessages";
import type { FieldComponentContext } from "./types";

/**
 * Some cards are posted again whenever their state changes, under the same
 * request ID. Only the newest copy is the live one.
 */
export function useIsSupersededCardCopy(
  {
    organizationId,
    projectId,
    conversationId,
    messageId,
  }: FieldComponentContext,
  elementType: string,
  requestId: string,
): boolean {
  const { orderedData } = useConversationMessages(
    organizationId,
    projectId,
    conversationId,
  );
  const newest = orderedData
    .filter((message) =>
      (message.data as SystemMessageData | undefined)?.uiElements?.some(
        (element) =>
          element.type === elementType &&
          (element.payload as { requestId?: unknown } | undefined)
            ?.requestId === requestId,
      ),
    )
    .at(-1);
  return newest !== undefined && newest.id !== messageId;
}
