import { Button, Stack } from "@mui/material";
import type { TestRunFreshness } from "@hey-hey/ui-common/api";
import { useTranslation } from "react-i18next";
import type { LeafTestRunState } from "./useLeafTestRun";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

interface TestReviewButtonsProps {
  run: LeafTestRunState;
  /** The comparison the person is looking at. */
  comparison: TestRunFreshness;
}

/** Update Test or It still holds, for a Test whose checked items changed. */
export function TestReviewButtons({ run, comparison }: TestReviewButtonsProps) {
  const { changeContent } = useProjectAccess();
  const { t } = useTranslation();

  if (!changeContent || comparison.changedItems.length === 0) {
    return null;
  }

  return (
    <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
      <Button
        size="small"
        variant="outlined"
        data-testid="test-update"
        disabled={!run.machineId || !run.binding || run.launching}
        onClick={() => void run.handleReview("update", comparison)}
      >
        {t("testRun.update")}
      </Button>
      <Button
        size="small"
        data-testid="test-confirm"
        disabled={run.launching}
        onClick={() => void run.handleReview("confirm", comparison)}
      >
        {t("testRun.confirm")}
      </Button>
    </Stack>
  );
}
