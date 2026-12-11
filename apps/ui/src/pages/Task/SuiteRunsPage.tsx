import { Alert, Box, Button, Typography } from "@mui/material";
import {
  TargetEntityType,
  TaskSortBy,
  TaskSortDir,
  WorkStatus,
} from "@hey-hey/contracts/api";
import {
  EntityListItem,
  InteractionComponent,
  taskAdapter,
} from "@hey-hey/ui-common/components";
import { useWorkItems } from "@hey-hey/ui-common/data";
import { useTranslation } from "react-i18next";
import { WORK_ITEM_TYPE_KEYS } from "../../types/workItemTypes";

/** How many runs one page of the suite's Runs tab loads. */
export const SUITE_RUNS_PAGE_SIZE = 50;

interface SuiteRunsPageProps {
  organizationId: string;
  projectId: string;
  suiteId: string;
  page: number;
  isLastPage: boolean;
  onLoadOlder: () => void;
}

/**
 * One page of the runs started from a suite, newest first. The last loaded
 * page offers older runs while the server returned a full page.
 */
export function SuiteRunsPage({
  organizationId,
  projectId,
  suiteId,
  page,
  isLastPage,
  onLoadOlder,
}: SuiteRunsPageProps) {
  const { t } = useTranslation();
  const { workItems, isLoading, error } = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    {
      parentTaskId: suiteId,
      taskType: WORK_ITEM_TYPE_KEYS.TaskMonitor,
      page,
      limit: SUITE_RUNS_PAGE_SIZE,
      sortBy: TaskSortBy.CreatedAt,
      sortDir: TaskSortDir.Desc,
      enabled: !!organizationId && !!projectId,
    },
  );
  const runs = workItems.filter(
    (monitor) => monitor.status !== WorkStatus.Archived,
  );
  const hasOlderRuns =
    isLastPage && !isLoading && workItems.length === SUITE_RUNS_PAGE_SIZE;

  if (error) {
    return <Alert severity="error">{t("testSuite.runsUnavailable")}</Alert>;
  }

  if (page === 1 && workItems.length === 0 && !isLoading) {
    return (
      <Typography
        variant="body2"
        color="text.secondary"
        data-testid="suite-runs-empty"
      >
        {t("testSuite.runsEmpty")}
      </Typography>
    );
  }

  return (
    <>
      {runs.map((monitor) => (
        <InteractionComponent
          key={monitor.id}
          entityId={monitor.id}
          entityType={TargetEntityType.Task}
          entitySubtype={monitor.type}
          hasProposalSupport={monitor.hasProposalSupport ?? false}
          entityTitle={monitor.name}
          organizationId={organizationId}
          projectId={projectId}
        >
          <EntityListItem
            {...taskAdapter.toEntityListItemProps(monitor, {
              projectId,
              initiativeId: monitor.initiativeId ?? undefined,
            })}
          />
        </InteractionComponent>
      ))}
      {hasOlderRuns && (
        <Box>
          <Button
            variant="text"
            onClick={onLoadOlder}
            data-testid="suite-runs-load-older"
          >
            {t("testSuite.runsLoadOlder")}
          </Button>
        </Box>
      )}
    </>
  );
}
