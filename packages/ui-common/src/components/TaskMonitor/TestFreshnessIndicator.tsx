import { Alert, Chip, Link, Stack } from "@mui/material";
import { WebPathService } from "../../services/webPathService";
import { useTranslation } from "react-i18next";
import { useLeafTestFreshness } from "../../data/hooks/useTestRunFreshness";

export function TestFreshnessIndicator({
  organizationId,
  projectId,
  taskId,
  testName,
}: {
  organizationId: string;
  projectId: string;
  taskId: string;
  testName?: string;
}) {
  const { t } = useTranslation();
  const { data, error } = useLeafTestFreshness(
    organizationId,
    projectId,
    taskId,
  );
  if (error) {
    return <Alert severity="error">{error.message}</Alert>;
  }
  if (!data) {
    return null;
  }
  const review = data.changedItems.length > 0;
  const script = data.scriptState === "OLDER" || data.scriptState === "UNKNOWN";
  if (!review && !script) {
    return null;
  }
  return (
    <Stack direction="row" spacing={1} alignItems="center">
      {testName && (
        <Link href={WebPathService.task({ projectId, taskId })}>
          {testName}
        </Link>
      )}
      {review && <Chip size="small" label={t("testRun.needsReview")} />}
      {script && <Chip size="small" label={t("testRun.scriptBehind")} />}
    </Stack>
  );
}
