import { Alert, Link, List, ListItem, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import type { TestReportPayload } from "../../../api";
import { ReportLabeledText } from "./reportPrimitives";

const stepLabels = {
  PASSED: "testRun.stepPassed",
  FAILED: "testRun.stepFailed",
  NOT_RUN: "testRun.stepNotRun",
} as const;

const outcomeLabels = {
  PASSED: "testRun.stepPassed",
  FAILED: "testRun.stepFailed",
  SETUP_NEEDED: "testRun.outcomeSetupNeeded",
} as const;

export function TestRunReport({ payload }: { payload: TestReportPayload }) {
  const { t } = useTranslation();
  return (
    <Stack spacing={1.5} data-testid="test-run-report">
      {payload.freshness &&
        (payload.ranAnyway || payload.freshness.changedItems.length > 0) && (
          <Alert severity="warning">
            <Typography>Ran while behind</Typography>
            <Typography>
              {payload.ranAnyway
                ? t("testRun.choseRunAnyway")
                : t("testRun.regenerated")}
            </Typography>
            {payload.freshness.changedItems.map(({ label, item }) => (
              <Typography key={JSON.stringify(item)}>
                {t("testRun.changedItem", { label })}
              </Typography>
            ))}
            {payload.ranAnyway && payload.freshness.scriptState === "OLDER" && (
              <Typography>
                {t("testRun.scriptOlder", {
                  version: payload.freshness.scriptVersion,
                })}
              </Typography>
            )}
            {payload.ranAnyway &&
              payload.freshness.scriptState === "UNKNOWN" && (
                <Typography>{t("testRun.scriptUnknown")}</Typography>
              )}
          </Alert>
        )}
      <Typography fontWeight={600}>
        {t(outcomeLabels[payload.outcome])}
      </Typography>
      <ReportLabeledText
        label={t("testRun.version")}
        value={payload.testVersion}
        testId="test-run-report-version"
      />
      {payload.target && (
        <ReportLabeledText
          label={t("testRun.target")}
          value={payload.target}
          testId="test-run-report-target"
        />
      )}
      {payload.guidance && (
        <ReportLabeledText
          label={t("testRun.guidanceUsed")}
          value={payload.guidance}
          testId="test-run-report-guidance"
        />
      )}
      {payload.failureReason && (
        <ReportLabeledText
          label={t(
            payload.outcome === "SETUP_NEEDED"
              ? "testRun.setupMissing"
              : "testRun.failure",
          )}
          value={payload.failureReason}
          testId="test-run-report-failure"
        />
      )}
      {!!payload.steps.length && (
        <List
          component="ol"
          disablePadding
          sx={{ listStyle: "decimal", pl: 3 }}
        >
          {payload.steps.map((step, index) => (
            <ListItem key={index} disableGutters sx={{ display: "list-item" }}>
              <Typography fontWeight={600}>
                {step.name} · {t(stepLabels[step.outcome])}
              </Typography>
              <Typography variant="body2">{step.detail}</Typography>
            </ListItem>
          ))}
        </List>
      )}
      {!!payload.evidence.length && (
        <Stack>
          <Typography fontWeight={600}>{t("testRun.evidence")}</Typography>
          {payload.evidence.map(({ label, url }, index) =>
            /^https?:\/\//i.test(url) ? (
              <Link
                key={index}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {label}
              </Link>
            ) : null,
          )}
        </Stack>
      )}
    </Stack>
  );
}
