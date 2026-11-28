import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Button, Chip, CircularProgress, Typography } from "@mui/material";
import { useProjectChangeCommitOutcome } from "@hey-hey/ui-common/data";
import type { ProjectChangeCommitOutcome } from "@hey-hey/ui-common/api";
import { CommitTargetRow } from "./CommitTargetRow";
import type { CommitRow } from "./useBulkCommitRun";

const STATUS_COLOR = {
  queued: "default",
  running: "default",
  waiting: "default",
  committed: "success",
  skipped: "warning",
  changed: "warning",
  failed: "error",
} as const;

/**
 * One confirmed target's progress and outcome: Retry when it failed, Refresh
 * when its records changed after confirming, and Check again when its result
 * could not be read. Check again only re-reads; it never sends the commit again.
 */
export function CommitResultRow({
  organizationId,
  projectId,
  row,
  onResolved,
  onRetry,
  onRefresh,
  onReadStateChange,
}: {
  organizationId: string;
  projectId: string;
  row: CommitRow;
  onResolved: (
    key: string,
    outcome: ProjectChangeCommitOutcome,
    fallbackReason: string,
  ) => void;
  onRetry: (key: string) => void;
  onRefresh: () => void;
  onReadStateChange: (key: string, unreadable: boolean) => void;
}) {
  const { t } = useTranslation();
  const { status } = row;
  const {
    outcome,
    error: readError,
    isFetching,
    refetch,
  } = useProjectChangeCommitOutcome(
    status.kind === "waiting"
      ? {
          organizationId,
          projectId,
          agentSessionId: row.target.agentSessionId,
          serviceId: row.target.serviceId,
          requestId: status.requestId,
        }
      : null,
  );

  useEffect(() => {
    if (status.kind === "waiting" && outcome && outcome.status !== "pending") {
      onResolved(row.key, outcome, t("changes.bulkCommit.failedUnknown"));
    }
  }, [onResolved, outcome, row.key, status.kind, t]);

  const unreadable = status.kind === "waiting" && readError !== null;

  useEffect(() => {
    if (status.kind === "waiting") {
      onReadStateChange(row.key, unreadable);
    }
  }, [onReadStateChange, row.key, status.kind, unreadable]);
  const inProgress =
    (status.kind === "running" || status.kind === "waiting") && !unreadable;

  const handleCheckAgain = () => {
    void refetch();
  };
  const label = t(
    unreadable
      ? "changes.bulkCommit.status.unreadable"
      : `changes.bulkCommit.status.${inProgress ? "running" : status.kind}`,
  );

  return (
    <CommitTargetRow target={row.target}>
      {status.kind === "committed" ? (
        <Chip
          size="small"
          variant="outlined"
          label={status.hash.slice(0, 8)}
          data-testid="commit-result-hash"
          sx={{ fontFamily: "monospace" }}
        />
      ) : null}
      {status.kind === "skipped" ||
      status.kind === "changed" ||
      status.kind === "failed" ? (
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid="commit-result-reason"
          sx={{ maxWidth: 260 }}
        >
          {status.reason}
        </Typography>
      ) : null}
      {unreadable ? (
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid="commit-result-unreadable"
          sx={{ maxWidth: 260 }}
        >
          {t("changes.bulkCommit.resultUnreadable")}
        </Typography>
      ) : null}
      {inProgress || (unreadable && isFetching) ? (
        <CircularProgress size={16} />
      ) : null}
      <Chip
        size="small"
        color={unreadable ? "warning" : STATUS_COLOR[status.kind]}
        label={label}
        data-testid="commit-result-status"
        data-status={inProgress ? "running" : status.kind}
      />
      {unreadable ? (
        <Button
          size="small"
          onClick={handleCheckAgain}
          disabled={isFetching}
          data-testid="commit-result-check-again"
        >
          {t("changes.bulkCommit.checkAgain")}
        </Button>
      ) : null}
      {status.kind === "changed" ? (
        <Button
          size="small"
          onClick={onRefresh}
          data-testid="commit-result-refresh"
        >
          {t("changes.bulkCommit.refresh")}
        </Button>
      ) : null}
      {status.kind === "failed" ? (
        <Button
          size="small"
          onClick={() => onRetry(row.key)}
          data-testid="commit-result-retry"
        >
          {t("changes.bulkCommit.retry")}
        </Button>
      ) : null}
    </CommitTargetRow>
  );
}
