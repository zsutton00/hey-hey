import { Alert, Link, Stack, Typography } from "@mui/material";
import {
  TestFreshnessIndicator,
  useSuiteTestResult,
} from "@hey-hey/ui-common/components";
import { WebPathService } from "@hey-hey/ui-common/services";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";

interface SuiteTestResultProps {
  organizationId: string;
  projectId: string;
  suite: { id: string; type: string };
}

const outcomeKeys = {
  PASSED: "testSuite.resultPassed",
  FAILED: "testSuite.resultFailed",
  INCOMPLETE: "testSuite.resultIncomplete",
  EMPTY: "testSuite.resultEmpty",
} as const;

/** A suite's result, derived from the latest result of each of its Tests. */
export function SuiteTestResult(props: SuiteTestResultProps) {
  const { t } = useTranslation();
  const state = useSuiteTestResult(props);

  if (state.status === "error") {
    return (
      <Alert severity="error" data-testid="test-suite-result-error">
        {t("testSuite.resultUnavailable")}
      </Alert>
    );
  }

  if (state.status === "loading") {
    return (
      <Typography variant="body2" data-testid="test-suite-result-loading">
        {t("testSuite.resultLoading")}
      </Typography>
    );
  }

  const { result, notRunTests } = state;
  return (
    <Stack
      gap={0.25}
      alignItems="flex-start"
      data-testid="test-suite-result"
      data-outcome={result.outcome}
    >
      <Typography variant="body2" fontWeight={600}>
        {t(outcomeKeys[result.outcome], { ...result })}
      </Typography>
      {state.leaves.map((test) => (
        <TestFreshnessIndicator
          key={test.id}
          organizationId={props.organizationId}
          projectId={props.projectId}
          taskId={test.id}
          testName={test.name}
        />
      ))}
      {notRunTests.map((test) => (
        <Link
          key={test.id}
          variant="body2"
          component={RouterLink}
          to={WebPathService.task({
            projectId: props.projectId,
            taskId: test.id,
          })}
          data-testid="test-suite-not-run-test"
          data-test-id={test.id}
        >
          {test.name}
        </Link>
      ))}
    </Stack>
  );
}
