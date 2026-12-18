import { useApolloClient } from "@apollo/client/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import {
  DecisionSubjectKind,
  SuggestionType,
  type DecisionSubject,
  type SuggestionDecisionResponseDto,
} from "../../api";
import { refreshConversation } from "../../data/graphql/conversationCache";
import { useAgentSession } from "../../data/hooks/useAgentSession";
import { useConversation } from "../../data/hooks/useConversation";
import { recordSuggestionDecision } from "../../data/hooks/useSuggestionDecision";
import { log } from "../../utils/logger";
import { selectSubjectDecisions } from "../Conversation/hooks/useSuggestionDecisions";
import type { StartedSession } from "../FollowOnSession/StartedSessions";
import {
  attemptWithRetries,
  createPendingStorage,
  errorStatus,
} from "../FollowOnSession/pendingDecisionStorage";

/**
 * Sessions started from Review findings, kept as decisions on the reviewed
 * session's conversation. A saved REVIEW report is never rewritten, so the
 * report id and the finding's 1-based position name one finding.
 */

export const reviewFindingSubject = (
  reportId: string,
  position: number,
): DecisionSubject => ({
  kind: DecisionSubjectKind.ReviewFinding,
  id: `${reportId}:${position}`,
});

/** One decision per started session, so a retry never adds a second. */
export const reviewFindingSessionKey = (agentSessionId: string) =>
  `review-finding-session:${agentSessionId}`;

const STORAGE_PREFIX = "hey-hey:review-finding-session-outbox:";

/** One stored entry, as read back from the browser. */
const pendingSessionSchema = z
  .object({
    /** The decision's suggestion id: one per started session. */
    key: z.string(),
    organizationId: z.string().min(1),
    /** The reviewed session's conversation, where the decision is kept. */
    conversationId: z.string().min(1),
    reportId: z.string().min(1),
    /** The finding's 1-based position in the report. */
    position: z.number().int().positive(),
    /** The session that started. */
    agentSessionId: z.string().min(1),
    /** Failed after every retry; waits for Try again or Dismiss. */
    failed: z.boolean(),
  })
  .refine(
    (entry) => entry.key === reviewFindingSessionKey(entry.agentSessionId),
    {
      message: "The key does not belong to the session.",
      path: ["key"],
    },
  );

export type PendingReviewFindingSession = z.infer<typeof pendingSessionSchema>;

const storage = createPendingStorage({
  prefix: STORAGE_PREFIX,
  schema: pendingSessionSchema,
  logEvent: "review_finding_session",
  codePrefix: "REVIEW_FINDING_SESSION",
});

/** Where one pending finding session is kept in localStorage. */
export const reviewFindingSessionStorageKey = storage.storageKey;

/**
 * Sessions started from findings whose decision is not written yet. A start
 * opens the new session straight away, so the save lives here, outside any
 * component, and in localStorage so a reload resumes it with the same key:
 * there is only ever one record, and nothing here starts, opens or navigates
 * to a session or changes the report. Storage failures never stop a save.
 */
export class ReviewFindingSessionOutbox {
  private entries: readonly PendingReviewFindingSession[] | null = null;
  private readonly running = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly recordedListeners = new Set<
    (decision: SuggestionDecisionResponseDto) => void
  >();
  /** Bumped by `reload`, so work started before it stops touching entries. */
  private generation = 0;

  getSnapshot = (): readonly PendingReviewFindingSession[] => {
    this.entries ??= storage.readAll();
    return this.entries;
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Called with each decision once it is written. */
  onRecorded = (
    listener: (decision: SuggestionDecisionResponseDto) => void,
  ) => {
    this.recordedListeners.add(listener);
    return () => {
      this.recordedListeners.delete(listener);
    };
  };

  /** Keeps a started session until its decision is written. */
  add(entry: Omit<PendingReviewFindingSession, "key" | "failed">): void {
    const key = reviewFindingSessionKey(entry.agentSessionId);
    if (this.find(key)) {
      return;
    }

    this.put({ ...entry, key, failed: false });
    void this.run(key);
  }

  /** Starts every entry that is waiting and not already being saved. */
  resume(): void {
    for (const entry of this.getSnapshot()) {
      if (!entry.failed) {
        void this.run(entry.key);
      }
    }
  }

  retry(key: string): void {
    this.update(key, { failed: false });
    void this.run(key);
  }

  dismiss(key: string): void {
    const entry = this.find(key);
    if (!entry) {
      return;
    }

    log.warn("ui", "review_finding_session.dismissed", {
      code: "REVIEW_FINDING_SESSION_DISMISSED",
      reportId: entry.reportId,
      position: entry.position,
      conversationId: entry.conversationId,
      agentSessionId: entry.agentSessionId,
    });
    this.remove(key);
  }

  /** Forgets memory and reads storage again, as a page reload does. */
  reload(): void {
    this.generation += 1;
    this.running.clear();
    this.entries = null;
    this.notify();
  }

  private async run(key: string): Promise<void> {
    if (this.running.has(key)) {
      return;
    }

    this.running.add(key);
    const generation = this.generation;
    const isCurrent = () => generation === this.generation;

    try {
      const entry = this.find(key);
      if (!entry) {
        return;
      }

      const written = await attemptWithRetries(
        () =>
          recordSuggestionDecision({
            organizationId: entry.organizationId,
            type: SuggestionType.ReviewFindingSession,
            suggestionId: key,
            accepted: true,
            sourceConversationId: entry.conversationId,
            metadata: {
              kind: "REVIEW_FINDING_SESSION",
              agentSessionId: entry.agentSessionId,
              subjects: [reviewFindingSubject(entry.reportId, entry.position)],
            },
          }),
        {
          isCurrent,
          onFailure: (error, attempt, retrying) =>
            log.error("ui", "review_finding.session_record_failed", {
              code: "REVIEW_FINDING_SESSION_RECORD_FAILED",
              reportId: entry.reportId,
              position: entry.position,
              conversationId: entry.conversationId,
              agentSessionId: entry.agentSessionId,
              status: errorStatus(error),
              error: error instanceof Error ? error.message : String(error),
              attempt,
              retrying,
            }),
        },
      );
      if (!isCurrent() || !this.find(key)) {
        return;
      }
      if (!written.ok) {
        this.update(key, { failed: true });
        return;
      }

      this.remove(key);
      for (const listener of this.recordedListeners) {
        listener(written.value);
      }
    } finally {
      if (isCurrent()) {
        this.running.delete(key);
      }
    }
  }

  private find(key: string) {
    return this.getSnapshot().find((entry) => entry.key === key);
  }

  private update(key: string, change: Partial<PendingReviewFindingSession>) {
    const entry = this.find(key);
    if (entry) {
      this.put({ ...entry, ...change });
    }
  }

  private put(entry: PendingReviewFindingSession) {
    const entries = this.getSnapshot();
    this.entries = entries.some(({ key }) => key === entry.key)
      ? entries.map((existing) =>
          existing.key === entry.key ? entry : existing,
        )
      : [...entries, entry];
    storage.write(entry);
    this.notify();
  }

  private remove(key: string) {
    this.entries = this.getSnapshot().filter((entry) => entry.key !== key);
    storage.remove(key);
    this.notify();
  }

  private notify() {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const reviewFindingSessionOutbox = new ReviewFindingSessionOutbox();

/** A started session whose link to its finding could not be saved. */
export interface UnsavedFindingSession {
  key: string;
  agentSessionId: string;
}

export interface ReviewFindingSessions {
  /** Sessions started from the finding at this position, newest first. */
  sessionsFor: (position: number) => StartedSession[];
  /** Sessions started from this finding whose link could not be saved. */
  unsavedFor: (position: number) => UnsavedFindingSession[];
  retry: (key: string) => void;
  dismiss: (key: string) => void;
}

/**
 * The sessions started from one report's findings, read from the reviewed
 * session's conversation, and those still waiting to be linked. Opening a
 * report resumes links left from before a reload. A finding with none, or a
 * conversation that cannot be read, has none.
 */
export function useReviewFindingSessions({
  organizationId,
  projectId,
  agentSessionId,
  reportId,
}: {
  organizationId: string;
  projectId: string;
  agentSessionId: string;
  reportId: string;
}): ReviewFindingSessions {
  const { agentSession } = useAgentSession(
    organizationId,
    projectId,
    agentSessionId,
  );
  const conversationId = agentSession?.conversationId ?? null;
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
  const errorMessage = conversation.error?.message ?? null;
  const apollo = useApolloClient();
  // Written while the report is open: shown at once, even if the load that
  // is already in flight returns without them.
  const [recorded, setRecorded] = useState<SuggestionDecisionResponseDto[]>([]);
  const decisions = useMemo(() => {
    const loaded = conversation.data?.suggestionDecisions ?? [];
    const missing = recorded.filter(
      (decision) =>
        decision.sourceConversationId === conversationId &&
        !loaded.some(({ id }) => id === decision.id),
    );
    return [...loaded, ...missing];
  }, [conversation.data?.suggestionDecisions, conversationId, recorded]);
  const pending = useSyncExternalStore(
    reviewFindingSessionOutbox.subscribe,
    reviewFindingSessionOutbox.getSnapshot,
  );

  // Links left from before a reload continue when a report opens again.
  useEffect(() => reviewFindingSessionOutbox.resume(), []);

  useEffect(
    () =>
      reviewFindingSessionOutbox.onRecorded((decision) => {
        if (
          !conversationId ||
          decision.sourceConversationId !== conversationId
        ) {
          return;
        }

        setRecorded((previous) => [...previous, decision]);
        void refreshConversation(apollo, conversationId);
      }),
    [apollo, conversationId],
  );

  useEffect(() => {
    if (errorMessage) {
      log.warn("conversation_viewer", "review_finding.sessions_unreadable", {
        code: "REVIEW_FINDING_SESSIONS_UNREADABLE",
        reportId,
        agentSessionId,
        conversationId,
        error: errorMessage,
      });
    }
  }, [agentSessionId, conversationId, errorMessage, reportId]);

  const retry = useCallback(
    (key: string) => reviewFindingSessionOutbox.retry(key),
    [],
  );
  const dismiss = useCallback(
    (key: string) => reviewFindingSessionOutbox.dismiss(key),
    [],
  );

  return useMemo(
    () => ({
      sessionsFor: (position: number) =>
        selectSubjectDecisions(
          decisions,
          reviewFindingSubject(reportId, position),
        ).flatMap(({ metadata, createdAt }) =>
          metadata?.kind === "REVIEW_FINDING_SESSION"
            ? [
                {
                  agentSessionId: metadata.agentSessionId,
                  startedAt: createdAt,
                },
              ]
            : [],
        ),
      unsavedFor: (position: number) =>
        pending
          .filter(
            (entry) =>
              entry.failed &&
              entry.reportId === reportId &&
              entry.position === position,
          )
          .map(({ key, agentSessionId: started }) => ({
            key,
            agentSessionId: started,
          })),
      retry,
      dismiss,
    }),
    [decisions, dismiss, pending, reportId, retry],
  );
}
