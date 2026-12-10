import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ProposalResponseDto } from "../../api";
import { pendingConversationProposalsQueryOptions } from "../../data/collections/proposals";
import { useSettledFailureLog } from "../../data/query/useSettledFailureLog";
import { getErrorMessage } from "../../utils/errorUtils";
import type { TaskMonitorProjectedNode } from "./useTaskMonitorProjection";

/** A pending proposal made in the session doing one of the run's Tasks. */
export interface RunProposal {
  proposal: ProposalResponseDto;
  taskId: string;
}

export interface RunProposals {
  proposals: readonly RunProposal[];
  /** True until the proposals are known, so nothing claims there are none. */
  isLoading: boolean;
  errorMessage: string | null;
}

/**
 * Reads the pending proposals of the run's task sessions live, so no agent has
 * to record them. Subagents share their session's conversation. The Task
 * Monitor's own conversation is not a task session, so it is never read.
 */
export function useRunProposals(
  organizationId: string,
  projectId: string,
  monitorId: string,
  nodes: readonly TaskMonitorProjectedNode[],
): RunProposals {
  const taskIdByConversation = new Map(
    nodes.flatMap((node) => {
      const conversationId =
        node.session.kind === "loaded"
          ? node.session.session.conversationId
          : null;
      return conversationId ? [[conversationId, node.taskId] as const] : [];
    }),
  );
  const conversationKey = [...taskIdByConversation.keys()].sort().join(",");
  const conversationIds = useMemo(
    () => (conversationKey ? conversationKey.split(",") : []),
    [conversationKey],
  );
  const options = pendingConversationProposalsQueryOptions(
    organizationId,
    projectId,
    conversationIds,
  );
  const query = useQuery({
    ...options,
    enabled: conversationIds.length > 0,
    // A newly linked session changes the key; keep the cards while it reads.
    placeholderData: (previous) => previous,
  });
  useSettledFailureLog({
    queryKey: options.queryKey,
    error: query.error,
    settledAs: "error",
    settledRevision: query.errorUpdateCount,
    message: "Task Monitor session proposals could not be read",
    operation: "task_monitor_run_proposals",
    scope: { organizationId, projectId, monitorId },
  });

  // Filtering here also keeps an API that ignores the conversation filter from
  // listing the rest of the project's proposals.
  const proposals = new Map<string, RunProposal>();
  for (const proposal of query.data ?? []) {
    const taskId =
      proposal.conversationId &&
      taskIdByConversation.get(proposal.conversationId);
    if (taskId) {
      proposals.set(proposal.id, { proposal, taskId });
    }
  }

  const sessionsUnread = nodes.some((node) => node.session.kind === "failed");

  return {
    proposals: [...proposals.values()],
    isLoading:
      query.isLoading || nodes.some((node) => node.session.kind === "loading"),
    errorMessage: sessionsUnread
      ? "Some task sessions could not be read, so their proposals are not shown."
      : query.error
        ? `Proposals could not be loaded: ${getErrorMessage(query.error, "unknown error")}`
        : null,
  };
}
