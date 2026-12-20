import { Alert, Box, Typography } from "@mui/material";
import { TaskSortBy, TaskSortDir, WorkStatus } from "@hey-hey/contracts/api";
import { useWorkItems } from "@hey-hey/ui-common/data";
import { compareTestTreeOrder } from "@hey-hey/ui-common/utils";
import { useTranslation } from "react-i18next";
import { SuiteTestRow } from "./SuiteTestRow";

interface SuiteTestsListProps {
  organizationId: string;
  projectId: string;
  suite: { id: string; type: string; directTestCount?: number };
}

/** A suite page lists at most its first 500 direct Tests, in tree order. */
const CHILD_PAGE_SIZE = 500;

/** A suite's child Tests in tree order, the order a run takes them. */
export function SuiteTestsList({
  organizationId,
  projectId,
  suite,
}: SuiteTestsListProps) {
  const { t } = useTranslation();
  const { workItems, isLoading, error } = useWorkItems(
    organizationId,
    "task",
    projectId,
    undefined,
    {
      parentTaskId: suite.id,
      taskType: suite.type,
      limit: CHILD_PAGE_SIZE,
      sortBy: TaskSortBy.CreatedAt,
      sortDir: TaskSortDir.Asc,
      enabled: !!organizationId && !!projectId,
    },
  );
  const tests = workItems
    .filter((child) => child.status !== WorkStatus.Archived)
    .sort(compareTestTreeOrder);

  const total = suite.directTestCount;
  const capacityNotice =
    total === CHILD_PAGE_SIZE
      ? t("testSuite.capacityFull")
      : total !== undefined && total > CHILD_PAGE_SIZE
        ? t("testSuite.capacityExceeded", { limit: CHILD_PAGE_SIZE, total })
        : null;

  return (
    <Box data-testid="suite-tests">
      <Typography variant="subtitle1" fontWeight={600}>
        {t("testSuite.testsTitle")}
      </Typography>
      {capacityNotice && (
        <Typography
          data-testid="suite-capacity-notice"
          variant="body2"
          sx={{
            my: 1,
            px: 1.25,
            py: 1,
            bgcolor: "action.hover",
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
          }}
        >
          {capacityNotice}
        </Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {t("testSuite.testsHint")}
      </Typography>
      {error ? (
        <Alert severity="error">{t("testSuite.testsUnavailable")}</Alert>
      ) : tests.length === 0 && !isLoading ? (
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="suite-tests-empty"
        >
          {t("testSuite.testsEmpty")}
        </Typography>
      ) : (
        <Box
          component="ul"
          data-testid="suite-test-list"
          sx={{ listStyle: "none", m: 0, p: 0 }}
        >
          {tests.map((test) => (
            <SuiteTestRow
              key={test.id}
              organizationId={organizationId}
              projectId={projectId}
              test={test}
            />
          ))}
        </Box>
      )}
    </Box>
  );
}
