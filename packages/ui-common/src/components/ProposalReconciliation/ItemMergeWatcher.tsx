import { useEffect, useRef } from "react";
import {
  MessageStatus,
  type MessageResponseDto,
  type ProposalAgentFixRequest,
  type ProposalItemMergeResult,
  type WorkItemTypeDefinitionDto,
} from "../../api";
import { useConversationMessages } from "../../data/hooks/useConversationMessages";
import { getWorkItemStatusChoices } from "../../utils/workItemStatusVocabulary";
import { records, type ResolutionItem } from "./scopedResolution";

export type ItemMergeOutcome =
  | { kind: "merged"; messageId: string; value: unknown }
  | { kind: "failed"; message: string };

/**
 * Whether an agent's merged value can stand in for this item: a requirement record with the
 * item's identity, one of the type's statuses, or the same kind of content as the versions.
 */
export function mergedValueProblem(
  item: ResolutionItem,
  result: ProposalItemMergeResult,
  definition: WorkItemTypeDefinitionDto | undefined,
): string | null {
  if (
    result.path !== item.path ||
    (result.requirementId ?? undefined) !== item.requirementId
  ) {
    return "The agent returned a merge for a different item.";
  }
  if (item.requirementId) {
    const record = records({ records: [result.value] })?.[0];
    return record?.id === item.requirementId
      ? null
      : "The agent’s merge is not a valid requirement for this item.";
  }
  if (item.path === "status" && definition) {
    return typeof result.value === "string" &&
      getWorkItemStatusChoices(definition).includes(result.value)
      ? null
      : "The agent’s merge is not one of this item’s statuses.";
  }
  const version = item.proposed === undefined ? item.current : item.proposed;
  const expectsText = typeof version === "string";
  const isText = typeof result.value === "string";
  const isObject = typeof result.value === "object" && result.value !== null;
  return (expectsText ? isText : isObject)
    ? null
    : "The agent’s merge is not the same kind of content as this item.";
}

/** The newest merge or failure in the conversation; the caller skips the one already shown. */
function latestOutcome(
  messages: readonly MessageResponseDto[],
  item: ResolutionItem,
  definition: WorkItemTypeDefinitionDto | undefined,
): (ItemMergeOutcome & { messageId: string }) | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.type !== "SYSTEM") {
      continue;
    }

    const { data } = message;
    if (data.proposalItemMerge) {
      const problem = mergedValueProblem(
        item,
        data.proposalItemMerge,
        definition,
      );
      return problem
        ? { kind: "failed", message: problem, messageId: message.id }
        : {
            kind: "merged",
            value: data.proposalItemMerge.value,
            messageId: message.id,
          };
    }
    if (message.status === MessageStatus.Failed || data.type === "ERROR") {
      return {
        kind: "failed",
        message: data.response?.trim()
          ? `The agent couldn’t finish the merge: ${data.response}`
          : "The agent couldn’t finish the merge.",
        messageId: message.id,
      };
    }
  }

  return null;
}

/**
 * Follows one Ask agent conversation while the editor is open and reports each new merge or
 * failure. Unmounting (Cancel, Update proposal, a hand edit) stops it, so a late reply is ignored.
 */
export function ItemMergeWatcher({
  request,
  item,
  definition,
  appliedMessageId,
  onOutcome,
}: {
  request: ProposalAgentFixRequest;
  item: ResolutionItem;
  definition: WorkItemTypeDefinitionDto | undefined;
  appliedMessageId: string | undefined;
  onOutcome: (outcome: ItemMergeOutcome) => void;
}) {
  const messages = useConversationMessages(
    request.organizationId,
    request.projectId,
    request.conversationId,
  );
  const outcome = latestOutcome(messages.orderedData, item, definition);
  const reported = useRef<string | undefined>(appliedMessageId);
  const report = useRef(onOutcome);
  report.current = onOutcome;

  useEffect(() => {
    if (!outcome || outcome.messageId === reported.current) {
      return;
    }

    reported.current = outcome.messageId;
    report.current(outcome);
  }, [outcome]);

  return null;
}
