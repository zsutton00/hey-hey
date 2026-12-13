import { Chip, Typography } from "@mui/material";
import {
  useSuiteTestResult,
  type SuiteTestResultState,
} from "@hey-hey/ui-common/components";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

interface SuiteResultChipProps {
  organizationId: string;
  projectId: string;
  suite: { id: string; type: string };
  /** Also show how many Tests the suite holds, as a child suite row does. */
  showCount?: boolean;
}

type ReadySuiteResult = Extract<SuiteTestResultState, { status: "ready" }>;

const suiteResultLabel = (
  { result }: ReadySuiteResult,
  t: TFunction,
): string => {
  switch (result.outcome) {
    case "PASSED":
      return t("testSuite.chipPassed", { total: result.total });
    case "FAILED":
      return result.notRun > 0
        ? t("testSuite.chipFailedNotRun", {
            failed: result.failed,
            notRun: result.notRun,
          })
        : t("testSuite.chipFailed", { failed: result.failed });
    case "SETUP_NEEDED":
      return result.notRun > 0
        ? t("testSuite.chipSetupNeededNotRun", {
            setupNeeded: result.setupNeeded,
            notRun: result.notRun,
          })
        : t("testSuite.chipSetupNeeded", { setupNeeded: result.setupNeeded });
    case "INCOMPLETE":
      return t("testSuite.chipIncomplete", {
        notRun: result.notRun,
        total: result.total,
      });
    case "EMPTY":
      return t("testSuite.chipEmpty");
  }
};

const outcomeColor = {
  PASSED: "success",
  FAILED: "error",
  SETUP_NEEDED: "warning",
  INCOMPLETE: "default",
  EMPTY: "default",
} as const;

/** A suite's result, derived from the latest result of each of its leaves. */
export function SuiteResultChip({
  organizationId,
  projectId,
  suite,
  showCount = false,
}: SuiteResultChipProps) {
  const { t } = useTranslation();
  const state = useSuiteTestResult({ organizationId, projectId, suite });

  if (state.status === "error") {
    return (
      <Chip
        size="small"
        variant="outlined"
        color="error"
        label={t("testSuite.resultUnavailable")}
        data-testid="test-suite-result"
        data-outcome="UNAVAILABLE"
      />
    );
  }

  if (state.status === "loading") {
    return (
      <Chip
        size="small"
        label={t("testSuite.resultLoading")}
        data-testid="test-suite-result"
        data-outcome="LOADING"
      />
    );
  }

  return (
    <>
      {showCount && (
        <Typography
          component="span"
          variant="caption"
          color="text.secondary"
          data-testid="test-suite-count"
        >
          {t("testSuite.testCount", { count: state.result.total })}
        </Typography>
      )}
      <Chip
        size="small"
        color={outcomeColor[state.result.outcome]}
        label={suiteResultLabel(state, t)}
        data-testid="test-suite-result"
        data-outcome={state.result.outcome}
      />
    </>
  );
}
