import { useTranslation } from "react-i18next";
import { Button, Chip, Stack, Typography } from "@mui/material";
import {
  ProjectChangeCommitRequestStatusEnum,
  type ProjectChangeCommitRequest,
} from "@hey-hey/ui-common/api";

export interface RecentCommitRequestsProps {
  requests: readonly ProjectChangeCommitRequest[];
  describeRequest: (request: ProjectChangeCommitRequest) => string;
  onView: (request: ProjectChangeCommitRequest) => void;
  onRetry: (request: ProjectChangeCommitRequest) => void;
}

const STATUS_COLOR = {
  [ProjectChangeCommitRequestStatusEnum.Running]: "info",
  [ProjectChangeCommitRequestStatusEnum.Done]: "success",
  [ProjectChangeCommitRequestStatusEnum.Failed]: "error",
} as const;

/** The caller's recent commit requests, each running, done or failed. */
export function RecentCommitRequests({
  requests,
  describeRequest,
  onView,
  onRetry,
}: RecentCommitRequestsProps) {
  const { t } = useTranslation();

  const detailOf = (request: ProjectChangeCommitRequest): string => {
    const commits = t("changes.commitAgent.commitCount", {
      count: request.commits.length,
    });
    if (request.status === ProjectChangeCommitRequestStatusEnum.Running) {
      return t("changes.commitAgent.recentRunning", {
        time: new Date(request.createdAt).toLocaleTimeString(),
        commits,
      });
    }
    if (request.status === ProjectChangeCommitRequestStatusEnum.Failed) {
      return request.reason ?? t("changes.commitAgent.failed");
    }
    const records = request.commits.reduce(
      (total, commit) => total + commit.implementReportIds.length,
      0,
    );
    return t("changes.commitAgent.recentDone", {
      commits,
      records,
      left: request.leftUncommitted.length,
    });
  };

  return (
    <Stack spacing={1} data-testid="commit-recent-requests">
      <Typography variant="subtitle2">
        {t("changes.commitAgent.recentHeading")}
      </Typography>
      {requests.map((request) => (
        <Stack
          key={request.requestId}
          direction="row"
          spacing={1.25}
          alignItems="center"
          sx={{
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
            px: 1.25,
            py: 1,
          }}
          data-testid="commit-recent-request"
          data-status={request.status}
        >
          <Chip
            size="small"
            color={STATUS_COLOR[request.status]}
            label={t(`changes.commitAgent.status.${request.status}`)}
          />
          <Stack sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="body2" fontWeight={600}>
              {describeRequest(request)}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {detailOf(request)}
            </Typography>
          </Stack>
          <Button
            size="small"
            onClick={() => onView(request)}
            data-testid="commit-recent-view"
          >
            {t("changes.commitAgent.view")}
          </Button>
          {request.status === ProjectChangeCommitRequestStatusEnum.Failed ? (
            <Button
              size="small"
              onClick={() => onRetry(request)}
              data-testid="commit-recent-retry"
            >
              {t("changes.commitAgent.retry")}
            </Button>
          ) : null}
        </Stack>
      ))}
    </Stack>
  );
}
