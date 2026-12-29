import { Alert, Link, List, ListItem, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import type { ReportDto, TestReportPayload } from "../../../api";
import { TestRequirementCitationsSection } from "../../shared/TestRequirementCitationsSection";
import { CheckedByPerson } from "../../TestResults/CheckedByPerson";
import { ReportLabeledText } from "./reportPrimitives";
import { TestRunMediaSection } from "./TestRunMediaSection";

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

const originLabels = {
  FOUND: "testRun.scriptFound",
  BROUGHT_OVER: "testRun.scriptBroughtOver",
  WRITTEN: "testRun.scriptWritten",
} as const;

/** What is known about the Test wording the script came from, when it was not the current one. */
type ScriptWording =
  { state: "OLDER"; version?: string } | { state: "UNKNOWN" };

/**
 * Read from the script that ran, because the check before a run cannot see the
 * branch it works on. Reports saved before the origin was recorded have only
 * that check to go by.
 */
const readScriptWording = ({
  script,
  freshness,
  ranAnyway,
}: TestReportPayload): ScriptWording | null => {
  if (!freshness || script?.origin === "WRITTEN") {
    return null;
  }

  if (script?.origin && script.wordingFingerprint) {
    return script.wordingFingerprint === freshness.wordingFingerprint
      ? null
      : { state: "OLDER", version: script.testVersion };
  }

  if (script?.origin) {
    const checkedAsCurrent =
      freshness.scriptState === "CURRENT" &&
      freshness.scriptVersion === script.testVersion;
    return checkedAsCurrent ? null : { state: "UNKNOWN" };
  }

  if (ranAnyway && freshness.scriptState === "OLDER") {
    return { state: "OLDER", version: freshness.scriptVersion };
  }
  return ranAnyway && freshness.scriptState === "UNKNOWN"
    ? { state: "UNKNOWN" }
    : null;
};

export function TestRunReport({
  report,
  payload,
}: {
  report: ReportDto;
  payload: TestReportPayload;
}) {
  const { t } = useTranslation();
  const { failedStep, requirementsInDoubt, script } = payload;
  const scriptWording = readScriptWording(payload);
  const changedItems = payload.freshness?.changedItems ?? [];
  // Running anyway is not running behind when the script that ran was current after all.
  const ranBehind =
    changedItems.length > 0 ||
    scriptWording !== null ||
    (payload.ranAnyway && !script?.origin);
  return (
    <Stack spacing={1.5} data-testid="test-run-report">
      {payload.freshness && ranBehind && (
        <Alert severity="warning" data-testid="test-run-report-behind">
          <Typography>Ran while behind</Typography>
          {(payload.ranAnyway || changedItems.length > 0) && (
            <Typography>
              {payload.ranAnyway
                ? t("testRun.choseRunAnyway")
                : t("testRun.regenerated")}
            </Typography>
          )}
          {changedItems.map(({ label, item }) => (
            <Typography key={JSON.stringify(item)}>
              {t("testRun.changedItem", { label })}
            </Typography>
          ))}
          {scriptWording && (
            <Typography data-testid="test-run-report-script-wording">
              {scriptWording.state === "OLDER"
                ? t("testRun.scriptOlder", { version: scriptWording.version })
                : t("testRun.scriptUnknown")}
            </Typography>
          )}
        </Alert>
      )}
      <Typography fontWeight={600}>
        {t(outcomeLabels[payload.outcome])}
      </Typography>
      <Typography variant="body2" data-testid="test-run-report-checked-by">
        {payload.checkedBy ? (
          <CheckedByPerson
            organizationId={report.organizationId}
            userId={payload.checkedBy.userId}
            at={report.createdAt}
          />
        ) : (
          t("testRun.checkedByAgent")
        )}
      </Typography>
      {failedStep && (
        <ReportLabeledText
          label={t("testRun.failedStep")}
          value={`${String(failedStep.index + 1)}. ${payload.steps[failedStep.index]?.name ?? ""}${failedStep.note ? ` — ${failedStep.note}` : ""}`}
          testId="test-run-report-failed-step"
        />
      )}
      {payload.media && <TestRunMediaSection media={payload.media} />}
      {requirementsInDoubt &&
        requirementsInDoubt.length > 0 &&
        report.projectId && (
          <Stack data-testid="test-run-report-in-doubt">
            <Typography fontWeight={600}>
              {t("testRun.requirementsInDoubt")}
            </Typography>
            <TestRequirementCitationsSection
              content={{ citations: requirementsInDoubt }}
              organizationId={report.organizationId}
              projectId={report.projectId}
            />
          </Stack>
        )}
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
      {script?.origin && (
        <ReportLabeledText
          label={t("testRun.scriptUsed")}
          value={[
            script.path,
            t(originLabels[script.origin]),
            script.commit
              ? t("testRun.scriptCommitted", { commit: script.commit })
              : t("testRun.scriptNotSaved"),
          ].join(" · ")}
          testId="test-run-report-script"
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
