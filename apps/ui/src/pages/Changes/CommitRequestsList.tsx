import { useTranslation } from "react-i18next";
import { Alert, Button, Chip, Stack, Typography } from "@mui/material";
import {
  ProjectChangeCommitRequestStatusEnum,
  type ProjectChangeCommitRequest,
} from "@hey-hey/ui-common/api";
import { useModal } from "@hey-hey/ui-common/context";
import {
  useProjectChangeCommitRequests,
  useUserPairedMachines,
} from "@hey-hey/ui-common/data";
import { useCommitRequestLabels } from "../../components/CommitChanges/useCommitRequestLabels";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

export interface CommitRequestsListProps {
  organizationId: string;
  projectId: string;
}

const STATUS_COLOR = {
  [ProjectChangeCommitRequestStatusEnum.Running]: "info",
  [ProjectChangeCommitRequestStatusEnum.Done]: "success",
  [ProjectChangeCommitRequestStatusEnum.Failed]: "error",
} as const;

/**
 * The caller's recent commit requests with the status the listing reports.
 * View opens a request's results and Retry opens the form refilled from it,
 * both in the Commit changes dialog.
 */
export function CommitRequestsList({
  organizationId,
  projectId,
}: CommitRequestsListProps) {
  const { startAgentSessions } = useProjectAccess();
  const { t } = useTranslation();
  const modal = useModal();
  const { machines } = useUserPairedMachines();
  const { describeRequest } = useCommitRequestLabels(machines);
  const requests = useProjectChangeCommitRequests({
    organizationId,
    projectId,
    enabled: true,
  });

  const detailOf = (request: ProjectChangeCommitRequest): string => {
    const commits = t("changes.commitAgent.commitCount", {
      count: request.commits.length,
    });
    if (request.status === ProjectChangeCommitRequestStatusEnum.Running) {
      return t("changes.commitAgent.requestRunning", { commits });
    }
    if (request.status === ProjectChangeCommitRequestStatusEnum.Failed) {
      return request.reason ?? t("changes.commitAgent.failed");
    }
    const records = request.commits.reduce(
      (total, commit) => total + commit.implementReportIds.length,
      request.unlinkedRecords.length,
    );
    return t("changes.commitAgent.requestDone", {
      commits,
      records,
      left: request.leftUncommitted.length,
    });
  };

  const handleView = (request: ProjectChangeCommitRequest) => {
    modal?.openModal({
      type: "commit",
      organizationId,
      projectId,
      requestId: request.requestId,
    });
  };

  const handleRetry = (request: ProjectChangeCommitRequest) => {
    modal?.openModal({
      type: "commit",
      organizationId,
      projectId,
      retry: {
        requestId: request.requestId,
        machineId: request.machineId,
        serviceId: request.serviceId,
        serviceName: request.serviceName,
        place: request.place,
        ...(request.instructions ? { instructions: request.instructions } : {}),
      },
    });
  };

  if (requests.readFailed && !requests.requests) {
    return (
      <Alert
        severity="error"
        data-testid="commit-requests-error"
        action={
          <Button
            color="inherit"
            size="small"
            onClick={() => void requests.refetch()}
            data-testid="commit-requests-retry"
          >
            {t("changes.commitAgent.checkAgain")}
          </Button>
        }
      >
        {t("changes.commitAgent.requestsLoadFailed")}
      </Alert>
    );
  }

  if (!requests.requests) {
    return <Typography>{t("changes.loading")}</Typography>;
  }

  if (requests.requests.length === 0) {
    return (
      <Typography color="text.secondary" data-testid="commit-requests-empty">
        {t("changes.commitAgent.requestsEmpty")}
      </Typography>
    );
  }

  return (
    <Stack spacing={1} data-testid="commit-requests">
      {requests.requests.map((request) => (
        <Stack
          key={request.requestId}
          direction="row"
          spacing={1.25}
          alignItems="center"
          sx={{
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
            bgcolor: "background.paper",
            px: 1.5,
            py: 1,
          }}
          data-testid="commit-request"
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
              {t("changes.commitAgent.requestStarted", {
                time: new Date(request.createdAt).toLocaleString(),
                detail: detailOf(request),
              })}
            </Typography>
          </Stack>
          <Button
            size="small"
            disabled={!modal}
            onClick={() => handleView(request)}
            data-testid="commit-request-view"
          >
            {t("changes.commitAgent.view")}
          </Button>
          {startAgentSessions &&
          request.status === ProjectChangeCommitRequestStatusEnum.Failed ? (
            <Button
              size="small"
              disabled={!modal}
              onClick={() => handleRetry(request)}
              data-testid="commit-request-retry"
            >
              {t("changes.commitAgent.retry")}
            </Button>
          ) : null}
        </Stack>
      ))}
    </Stack>
  );
}
