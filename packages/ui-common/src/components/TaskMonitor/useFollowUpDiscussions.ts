import { useApolloClient } from "@apollo/client/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  DecisionSubjectKind,
  type SuggestionDecisionResponseDto,
} from "../../api";
import { refreshConversation } from "../../data/graphql/conversationCache";
import { useConversation } from "../../data/hooks/useConversation";
import { log } from "../../utils/logger";
import { selectSubjectDecisions } from "../Conversation/hooks/useSuggestionDecisions";
import type { StartedSession } from "../FollowOnSession/StartedSessions";
import {
  followUpDiscussionOutbox,
  type PendingFollowUpDiscussion,
} from "./followUpDiscussionOutbox";

/** A session someone started about a follow-up with Discuss. */
export type FollowUpDiscussion = StartedSession;

/** What the workspace knows about the monitor's coordinating conversation. */
export interface FollowUpDiscussionMonitor {
  /** False until the monitor's kind has loaded. */
  kindLoaded: boolean;
  /** False for a monitor accepted directly, which has no coordinator. */
  usesCoordinator: boolean;
  /** The coordinator session date that finds its conversation. */
  sessionDate: string | null;
  /** The coordinating conversation, once the workspace has it. */
  conversationId: string | null;
}

export interface FollowUpDiscussions {
  /** Every discussion about the follow-up, newest first. */
  discussionsFor: (followUpId: string) => FollowUpDiscussion[];
  /**
   * Keeps a session that already started about the follow-ups until its
   * decision is written, even after the monitor closes. It changes no
   * follow-up and never opens or navigates to the session.
   */
  record: (agentSessionId: string, followUpIds: readonly string[]) => void;
  /** This monitor's started discussions whose link could not be saved. */
  unsaved: readonly PendingFollowUpDiscussion[];
  retry: (key: string) => void;
  dismiss: (key: string) => void;
}

/**
 * Discussions started from the Follow-ups pane, kept as decisions on the
 * monitor's coordinating conversation. A monitor without one shows and
 * records none.
 */
export function useFollowUpDiscussions({
  organizationId,
  projectId,
  monitorId,
  monitor,
}: {
  organizationId: string;
  projectId: string;
  monitorId: string;
  monitor: FollowUpDiscussionMonitor;
}): FollowUpDiscussions {
  const { kindLoaded, usesCoordinator, sessionDate, conversationId } = monitor;
  const conversation = useConversation(
    organizationId,
    projectId,
    { conversationId: conversationId ?? "" },
    {
      enabled: Boolean(conversationId),
      enablePolling: false,
      includeSuggestionDecisions: true,
      refetchOnMount: true,
    },
  );
  // Written while the monitor is open: shown at once, even if the load that
  // is already in flight returns without them.
  const [recorded, setRecorded] = useState<SuggestionDecisionResponseDto[]>([]);
  const decisions = useMemo(() => {
    if (!conversationId) {
      return undefined;
    }

    const loaded = conversation.data?.suggestionDecisions ?? [];
    const missing = recorded.filter(
      (decision) =>
        decision.sourceConversationId === conversationId &&
        !loaded.some(({ id }) => id === decision.id),
    );
    return [...loaded, ...missing];
  }, [conversation.data?.suggestionDecisions, conversationId, recorded]);
  const apollo = useApolloClient();
  const pending = useSyncExternalStore(
    followUpDiscussionOutbox.subscribe,
    followUpDiscussionOutbox.getSnapshot,
  );
  const unsaved = useMemo(
    () =>
      pending.filter((entry) => entry.monitorId === monitorId && entry.failed),
    [monitorId, pending],
  );

  // Saves left from before a reload continue when the monitor opens again.
  useEffect(() => followUpDiscussionOutbox.resume(), []);

  useEffect(() => {
    if (kindLoaded) {
      followUpDiscussionOutbox.confirmKind(monitorId, usesCoordinator);
    }
  }, [kindLoaded, monitorId, usesCoordinator]);

  useEffect(
    () =>
      followUpDiscussionOutbox.onRecorded((decision) => {
        if (decision.sourceConversationId !== conversationId) {
          return;
        }

        setRecorded((previous) => [...previous, decision]);
        void refreshConversation(apollo, conversationId);
      }),
    [apollo, conversationId],
  );

  const discussionsFor = (followUpId: string): FollowUpDiscussion[] =>
    selectSubjectDecisions(decisions, {
      kind: DecisionSubjectKind.TaskMonitorFollowUp,
      id: followUpId,
    }).flatMap(({ metadata, createdAt }) =>
      metadata?.kind === "FOLLOW_UP_DISCUSSION"
        ? [{ agentSessionId: metadata.agentSessionId, startedAt: createdAt }]
        : [],
    );

  const record = useCallback(
    (agentSessionId: string, followUpIds: readonly string[]) => {
      if (kindLoaded && !usesCoordinator) {
        log.warn("ui", "follow_up_discussion.not_recorded", {
          monitorId,
          agentSessionId,
          followUpIds,
          code: "TASK_MONITOR_NO_COORDINATING_CONVERSATION",
        });
        return;
      }

      followUpDiscussionOutbox.add({
        organizationId,
        projectId,
        monitorId,
        sessionDate,
        agentSessionId,
        followUpIds: [...followUpIds],
        ...(conversationId ? { conversationId } : {}),
        // A known coordinating conversation already settles the kind question.
        awaitingKind: !kindLoaded && !conversationId,
      });
    },
    [
      conversationId,
      kindLoaded,
      monitorId,
      organizationId,
      projectId,
      sessionDate,
      usesCoordinator,
    ],
  );

  const retry = useCallback(
    (key: string) => followUpDiscussionOutbox.retry(key),
    [],
  );
  const dismiss = useCallback(
    (key: string) => followUpDiscussionOutbox.dismiss(key),
    [],
  );

  return { discussionsFor, record, unsaved, retry, dismiss };
}
