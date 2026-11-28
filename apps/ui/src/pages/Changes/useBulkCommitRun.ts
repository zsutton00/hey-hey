import { useCallback, useEffect, useRef, useState } from "react";
import {
  submitScopedCommit,
  useAgentSessionInteractionAccessResolver,
  type ScopedCommitRuntime,
} from "@hey-hey/ui-common/components";
import type {
  ProjectChangeCommitOutcome,
  ProjectChangeCommitTarget,
} from "@hey-hey/ui-common/api";
import {
  revalidateCommitTarget,
  targetKey,
  type ExternalReason,
  type partitionCommitTargets,
} from "./commitTargetSelection";

export type CommitRowStatus =
  | { kind: "queued" }
  | { kind: "running" }
  /** `unreadable` when its result could not be read; the queue stays stopped behind it. */
  | { kind: "waiting"; requestId: string; unreadable?: boolean }
  | { kind: "committed"; hash: string }
  | { kind: "skipped"; reason: string }
  /** The records changed after the user confirmed; nothing was staged. */
  | { kind: "changed"; reason: string }
  | { kind: "failed"; reason: string };

export interface CommitRow {
  key: string;
  target: ProjectChangeCommitTarget;
  status: CommitRowStatus;
}

export interface BulkCommitRequest {
  organizationId: string;
  projectId: string;
  machineId: string;
  selection: Parameters<typeof partitionCommitTargets>[1];
  instructions: string;
  runtime: ScopedCommitRuntime;
}

interface UseBulkCommitRunOptions {
  /** Re-reads the preview so each target is checked just before it is sent. */
  readFreshTargets: () => Promise<readonly ProjectChangeCommitTarget[] | null>;
  describeReason: (
    reason: ExternalReason | "already_committed" | "changed",
  ) => string;
  onCommitted: () => void;
}

const isActive = (row: CommitRow) =>
  row.status.kind === "running" || row.status.kind === "waiting";

/**
 * Commits confirmed targets one at a time, so two commits never overlap in a
 * shared checkout. Each row ends committed, skipped or failed on its own; a
 * failed row can be retried and is checked again before it is re-sent.
 */
export function useBulkCommitRun({
  readFreshTargets,
  describeReason,
  onCommitted,
}: UseBulkCommitRunOptions) {
  const accessResolver = useAgentSessionInteractionAccessResolver();
  const [rows, setRows] = useState<CommitRow[] | null>(null);
  const requestRef = useRef<BulkCommitRequest | null>(null);

  const setStatus = useCallback((key: string, status: CommitRowStatus) => {
    setRows((current) =>
      current
        ? current.map((row) => (row.key === key ? { ...row, status } : row))
        : current,
    );
  }, []);

  const start = useCallback(
    (
      targets: readonly ProjectChangeCommitTarget[],
      request: BulkCommitRequest,
    ) => {
      requestRef.current = request;
      setRows(
        targets.map((target) => ({
          key: targetKey(target),
          target,
          status: { kind: "queued" },
        })),
      );
    },
    [],
  );

  const send = useCallback(
    async (row: CommitRow) => {
      const request = requestRef.current;
      if (!request) {
        return;
      }

      const fresh = await readFreshTargets();
      if (!fresh) {
        setStatus(row.key, {
          kind: "failed",
          reason: describeReason("changed"),
        });
        return;
      }
      const stale = revalidateCommitTarget(
        row.target,
        fresh,
        request.selection,
      );
      if (stale) {
        console.info("[bulk-commit] target changed before sending", {
          agentSessionId: row.target.agentSessionId,
          serviceId: row.target.serviceId,
          status: stale.status,
          reason:
            typeof stale.reason === "string" ? stale.reason : stale.reason.kind,
        });
        setStatus(row.key, {
          kind: stale.status,
          reason: describeReason(stale.reason),
        });
        return;
      }

      const access = accessResolver.getAccess(request.machineId);
      if (!access.isDeviceEnabled) {
        setStatus(row.key, {
          kind: "failed",
          reason: access.unavailable.message,
        });
        return;
      }
      const place = row.target.pendingPlace.place;
      if (!row.target.conversationId || !place) {
        setStatus(row.key, {
          kind: "failed",
          reason: describeReason({ kind: "no_conversation" }),
        });
        return;
      }

      // A fresh id per send, so a retry never reads an earlier attempt's result.
      const submission = await submitScopedCommit(access.interactions, {
        organizationId: request.organizationId,
        projectId: request.projectId,
        requestId: crypto.randomUUID(),
        target: {
          agentSessionId: row.target.agentSessionId,
          conversationId: row.target.conversationId,
          serviceId: row.target.serviceId,
          place,
          implementReportIds: row.target.implementReportIds,
        },
        instructions: request.instructions,
        runtime: request.runtime,
      });
      setStatus(
        row.key,
        submission.status === "accepted"
          ? { kind: "waiting", requestId: submission.requestId }
          : { kind: "failed", reason: submission.reason },
      );
    },
    [accessResolver, describeReason, readFreshTargets, setStatus],
  );

  useEffect(() => {
    if (!rows || rows.some(isActive)) {
      return;
    }
    const next = rows.find((row) => row.status.kind === "queued");
    if (!next) {
      return;
    }
    setStatus(next.key, { kind: "running" });
    void send(next);
  }, [rows, send, setStatus]);

  const resolve = useCallback(
    (
      key: string,
      outcome: ProjectChangeCommitOutcome,
      fallbackReason: string,
    ) => {
      if (outcome.status === "committed") {
        setStatus(key, { kind: "committed", hash: outcome.hash ?? "" });
        onCommitted();
        return;
      }
      if (
        outcome.status === "skipped" ||
        outcome.status === "changed" ||
        outcome.status === "failed"
      ) {
        setStatus(key, {
          kind: outcome.status,
          reason: outcome.reason ?? fallbackReason,
        });
      }
    },
    [onCommitted, setStatus],
  );

  const markUnreadable = useCallback((key: string, unreadable: boolean) => {
    setRows((current) =>
      current
        ? current.map((row) =>
            row.key === key &&
            row.status.kind === "waiting" &&
            Boolean(row.status.unreadable) !== unreadable
              ? { ...row, status: { ...row.status, unreadable } }
              : row,
          )
        : current,
    );
  }, []);

  const retry = useCallback(
    (key: string) => setStatus(key, { kind: "queued" }),
    [setStatus],
  );

  /** Back to the preview, which re-reads the targets. */
  const reset = useCallback(() => {
    requestRef.current = null;
    setRows(null);
  }, []);

  /**
   * True while confirmed work is still being sent or awaited. Closing would drop
   * every target not yet sent, so the dialog cannot close meanwhile. A queue
   * stopped behind a result that cannot be read is not progressing, so the
   * user may close it rather than be trapped.
   */
  const inFlight =
    rows !== null &&
    rows.some(
      (row) =>
        row.status.kind === "queued" ||
        row.status.kind === "running" ||
        (row.status.kind === "waiting" && !row.status.unreadable),
    ) &&
    !rows.some(
      (row) => row.status.kind === "waiting" && row.status.unreadable === true,
    );

  return { rows, start, resolve, retry, reset, markUnreadable, inFlight };
}
