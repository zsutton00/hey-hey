import { Alert, Box, Typography } from "@mui/material";
import { TargetEntityType } from "@hey-hey/contracts/api";
import {
  EntityListItem,
  InteractionComponent,
  taskAdapter,
  useSuiteLeaves,
  useSuiteMonitorRuns,
} from "@hey-hey/ui-common/components";
import { useTranslation } from "react-i18next";

interface SuiteRunsTabProps {
  organizationId: string;
  projectId: string;
  suite: { id: string; type: string };
}

/**
 * The Test monitors that covered this suite, newest first: any that ran one of
 * its Tests, wherever it was started from, and any set up from the suite.
 */
export function SuiteRunsTab({
  organizationId,
  projectId,
  suite,
}: SuiteRunsTabProps) {
  const { t } = useTranslation();
  const leaves = useSuiteLeaves({ organizationId, projectId, suite });
  // A suite whose children are all archived expands to itself; it has no Tests.
  const leafIds = leaves.data?.ids.filter((id) => id !== suite.id);
  const runs = useSuiteMonitorRuns({
    organizationId,
    projectId,
    suiteId: suite.id,
    leafIds,
  });
  const failed = leaves.isError || runs.isError;

  return (
    <Box sx={{ p: 3 }} data-testid="suite-runs-tab">
      {failed ? (
        <Alert severity="error">{t("testSuite.runsUnavailable")}</Alert>
      ) : runs.data?.length === 0 ? (
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="suite-runs-empty"
        >
          {t("testSuite.runsEmpty")}
        </Typography>
      ) : (
        <Box
          sx={{ display: "flex", flexDirection: "column", gap: 1 }}
          data-testid="suite-runs-list"
        >
          {runs.data?.map((monitor) => (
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
        </Box>
      )}
    </Box>
  );
}
