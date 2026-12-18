import { z } from "zod";
import {
  AgentSessionType,
  DecisionSubjectKind,
  SuggestionType,
  type SuggestionDecisionResponseDto,
} from "../../api";
import { resolveWorkItemCoordinator } from "../../data/hooks/useResolveWorkItemCoordinator";
import { recordSuggestionDecision } from "../../data/hooks/useSuggestionDecision";
import { log } from "../../utils/logger";
import {
  attemptWithRetries,
  createPendingStorage,
  errorStatus,
  type Attempt,
} from "../FollowOnSession/pendingDecisionStorage";

/**
 * Discussions started from a Task Monitor's Follow-ups pane whose decision is
 * not written yet. Discuss opens the new session straight away, which removes
 * the monitor, so the save lives here, outside any component, and in
 * localStorage so a reload resumes it. Each session is stored under its own
 * item, so tabs never rewrite each other's entries. Each entry finds the
 * monitor's coordinating conversation itself and writes one decision under
 * the session's own key, so retries never add a second record. Nothing here
 * starts or opens a session, and storage failures never stop a save.
 */

const STORAGE_PREFIX = "hey-hey:follow-up-discussion-outbox:";

export const followUpDiscussionKey = (agentSessionId: string) =>
  `follow-up-discussion:${agentSessionId}`;

/** One stored entry, as read back from the browser. */
const pendingDiscussionSchema = z
  .object({
    /** The decision's suggestion id: one per started session. */
    key: z.string(),
    organizationId: z.string().min(1),
    projectId: z.string().min(1),
    monitorId: z.string().min(1),
    /** The monitor's coordinator session date, used to find its conversation. */
    sessionDate: z.string().nullable(),
    agentSessionId: z.string().min(1),
    followUpIds: z.array(z.string().min(1)).min(1),
    /** The coordinating conversation, once known. */
    conversationId: z.string().min(1).optional(),
    /** The monitor's kind had not loaded, so it may have no coordinator. */
    awaitingKind: z.boolean(),
    /** Failed after every retry; waits for Try again or Dismiss. */
    failed: z.boolean(),
  })
  .refine(
    (entry) => entry.key === followUpDiscussionKey(entry.agentSessionId),
    {
      message: "The key does not belong to the session.",
      path: ["key"],
    },
  );

export type PendingFollowUpDiscussion = z.infer<typeof pendingDiscussionSchema>;

const storage = createPendingStorage({
  prefix: STORAGE_PREFIX,
  schema: pendingDiscussionSchema,
  logEvent: "follow_up_discussion",
  codePrefix: "FOLLOW_UP_DISCUSSION",
});

/** Where one pending discussion is kept in localStorage. */
export const followUpDiscussionStorageKey = storage.storageKey;

export class FollowUpDiscussionOutbox {
  private entries: readonly PendingFollowUpDiscussion[] | null = null;
  private readonly running = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly recordedListeners = new Set<
    (decision: SuggestionDecisionResponseDto) => void
  >();
  /** Bumped by `reload`, so work started before it stops touching entries. */
  private generation = 0;

  getSnapshot = (): readonly PendingFollowUpDiscussion[] => {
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

  /** Keeps a started discussion until its decision is written. */
  add(entry: Omit<PendingFollowUpDiscussion, "key" | "failed">): void {
    const key = followUpDiscussionKey(entry.agentSessionId);
    if (this.find(key)) {
      return;
    }

    if (entry.followUpIds.length === 0) {
      log.error("ui", "follow_up_discussion.not_recorded", {
        monitorId: entry.monitorId,
        agentSessionId: entry.agentSessionId,
        code: "FOLLOW_UP_DISCUSSION_WITHOUT_FOLLOW_UPS",
      });
      return;
    }

    this.put({ ...entry, key, failed: false });
    if (!entry.awaitingKind) {
      void this.run(key);
    }
  }

  /** Starts every entry that is waiting and not already being saved. */
  resume(): void {
    for (const entry of this.getSnapshot()) {
      if (!entry.failed && !entry.awaitingKind) {
        void this.run(entry.key);
      }
    }
  }

  /**
   * The monitor's kind has loaded: keep its waiting entries if it has a
   * coordinating conversation, or drop them if it is accepted directly.
   */
  confirmKind(monitorId: string, usesCoordinator: boolean): void {
    const waiting = this.getSnapshot().filter(
      (entry) => entry.monitorId === monitorId && entry.awaitingKind,
    );
    if (waiting.length === 0) {
      return;
    }

    if (!usesCoordinator) {
      for (const { agentSessionId, followUpIds } of waiting) {
        log.warn("ui", "follow_up_discussion.not_recorded", {
          monitorId,
          agentSessionId,
          followUpIds,
          code: "TASK_MONITOR_NO_COORDINATING_CONVERSATION",
        });
      }
      for (const { key } of waiting) {
        this.remove(key);
      }
      return;
    }

    for (const { key } of waiting) {
      this.update(key, { awaitingKind: false });
    }
    this.resume();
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

    log.warn("ui", "follow_up_discussion.dismissed", {
      monitorId: entry.monitorId,
      agentSessionId: entry.agentSessionId,
      followUpIds: entry.followUpIds,
      code: "FOLLOW_UP_DISCUSSION_DISMISSED",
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
    const current = () => (isCurrent() ? this.find(key) : undefined);

    try {
      const entry = current();
      if (!entry) {
        return;
      }

      const conversationId =
        entry.conversationId ??
        (await this.lookUpConversation(entry, isCurrent));
      if (!current()) {
        return;
      }
      if (!conversationId) {
        this.update(key, { failed: true });
        return;
      }
      this.update(key, { conversationId });

      const written = await this.attempt(entry, "write", isCurrent, () =>
        recordSuggestionDecision({
          organizationId: entry.organizationId,
          type: SuggestionType.FollowUpDiscussion,
          suggestionId: key,
          accepted: true,
          sourceConversationId: conversationId,
          metadata: {
            kind: "FOLLOW_UP_DISCUSSION",
            agentSessionId: entry.agentSessionId,
            subjects: entry.followUpIds.map((id) => ({
              kind: DecisionSubjectKind.TaskMonitorFollowUp,
              id,
            })),
          },
        }),
      );
      if (!current()) {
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
      if (generation === this.generation) {
        this.running.delete(key);
      }
    }
  }

  private async lookUpConversation(
    entry: PendingFollowUpDiscussion,
    isCurrent: () => boolean,
  ): Promise<string | null> {
    const { sessionDate } = entry;
    if (!sessionDate) {
      log.error("ui", "follow_up_discussion.record_failed", {
        monitorId: entry.monitorId,
        agentSessionId: entry.agentSessionId,
        code: "TASK_MONITOR_COORDINATOR_SESSION_DATE_MISSING",
      });
      return null;
    }

    const found = await this.attempt(entry, "lookup", isCurrent, async () => {
      const { agentSession } = await resolveWorkItemCoordinator({
        organizationId: entry.organizationId,
        projectId: entry.projectId,
        body: {
          type: AgentSessionType.TaskMonitor,
          workItemType: "TASK_MONITOR",
          workItemId: entry.monitorId,
          sessionDate,
        },
      });
      const conversationId = agentSession.conversationId?.trim();
      if (!conversationId) {
        throw new Error("The Task Monitor coordinator has no conversation.");
      }
      return conversationId;
    });
    return found.ok ? found.value : null;
  }

  private attempt<T>(
    entry: PendingFollowUpDiscussion,
    step: "lookup" | "write",
    isCurrent: () => boolean,
    request: () => Promise<T>,
  ): Promise<Attempt<T>> {
    return attemptWithRetries(request, {
      isCurrent,
      onFailure: (error, attempt, retrying) =>
        log.error("ui", "follow_up_discussion.record_failed", {
          monitorId: entry.monitorId,
          agentSessionId: entry.agentSessionId,
          followUpIds: entry.followUpIds,
          code:
            step === "lookup"
              ? "TASK_MONITOR_COORDINATOR_UNRESOLVED"
              : "FOLLOW_UP_DISCUSSION_RECORD_FAILED",
          status: errorStatus(error),
          error: error instanceof Error ? error.message : String(error),
          attempt,
          retrying,
        }),
    });
  }

  private find(key: string) {
    return this.getSnapshot().find((entry) => entry.key === key);
  }

  private update(key: string, change: Partial<PendingFollowUpDiscussion>) {
    const entry = this.find(key);
    if (entry) {
      this.put({ ...entry, ...change });
    }
  }

  /** Writes one session's entry; other sessions' entries are never touched. */
  private put(entry: PendingFollowUpDiscussion) {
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

export const followUpDiscussionOutbox = new FollowUpDiscussionOutbox();
