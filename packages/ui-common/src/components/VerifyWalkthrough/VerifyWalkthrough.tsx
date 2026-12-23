import {
  Alert,
  Box,
  Button,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import {
  ReportRelatedEntityType,
  ReportType,
  type ValidationAction,
  type ValidationCheckVerdict,
  type ValidationWalkthroughReportPayload,
} from "../../api";
import { useAuth } from "../../contexts/AuthContext";
import { reportKeys } from "../../data/collections/reports";
import {
  isValidationProgressReport,
  saveTestVerdict,
  saveWalkthroughVerdict,
} from "../../data/collections/validationProgress";
import { useReports } from "../../data/hooks/useReports";
import { useWorkItem } from "../../data/hooks/useWorkItem";
import { useRunBrowserOpener } from "../AgentSession/runtime/hooks/useRunBrowserOpener";
import { CommandList } from "./CommandList";
import { OneOffCheckPanel, type OneOffVerdictInput } from "./OneOffCheckPanel";
import {
  TestCheckPanel,
  type SeenTest,
  type TestVerdictInput,
} from "./TestCheckPanel";
import {
  buildPersonTestReport,
  checkRef,
  nextUncheckedIndex,
  resumeIndex,
  upsertVerdict,
  verdictsByKey,
  walkthroughChecks,
  type WalkthroughCheck,
} from "./verifyWalkthroughModel";
import { useProjectAccess } from "../ProjectAccess";

export interface VerifyWalkthroughProps {
  organizationId: string;
  projectId: string;
  agentSessionId: string;
  /** What is being verified, shown in the header. */
  title: string;
  /** The session's Run, for opening its tab in the Shared Browser. */
  runId: string | null;
  sessionMachineId: string | null;
  /** Sends a message to the validation agent on the person's behalf. */
  onSendMessage: (text: string) => Promise<void>;
  /** Leaves the walkthrough, back to where it was opened from. */
  onFinish: () => void;
  /** Opens at this Test instead of the next unchecked check, or null. */
  focusTestId: string | null;
}

const VERDICT_TEXT: Record<ValidationCheckVerdict["verdict"], string> = {
  PASSED: "Passed",
  FAILED: "Something's wrong",
  SKIPPED: "Not run",
};

/**
 * The person checks the finished work in their running app: the work's Tests
 * first, then one-off checks. Each verdict is theirs. A Test's verdict is
 * saved as its result; a one-off verdict stays with the walkthrough.
 */
export const VerifyWalkthrough = ({
  organizationId,
  projectId,
  agentSessionId,
  title,
  runId,
  sessionMachineId,
  onSendMessage,
  onFinish,
  focusTestId,
}: VerifyWalkthroughProps) => {
  const walkthroughRead = useReports(organizationId, {
    projectId,
    entityType: ReportRelatedEntityType.AgentSession,
    entityId: agentSessionId,
    reportType: ReportType.ValidationWalkthrough,
    limit: 1,
  });
  const walkthrough = walkthroughRead.reports[0];
  const walkthroughPayload =
    walkthrough?.payload.reportType === ReportType.ValidationWalkthrough
      ? walkthrough.payload
      : null;

  if (!walkthrough || !walkthroughPayload) {
    return null;
  }

  return (
    <LoadedWalkthrough
      key={walkthrough.id}
      organizationId={organizationId}
      projectId={projectId}
      agentSessionId={agentSessionId}
      title={title}
      runId={runId}
      sessionMachineId={sessionMachineId}
      onSendMessage={onSendMessage}
      onFinish={onFinish}
      focusTestId={focusTestId}
      walkthroughReportId={walkthrough.id}
      payload={walkthroughPayload}
    />
  );
};

interface LoadedWalkthroughProps extends VerifyWalkthroughProps {
  walkthroughReportId: string;
  payload: ValidationWalkthroughReportPayload;
}

const LoadedWalkthrough = ({
  organizationId,
  projectId,
  agentSessionId,
  title,
  runId,
  sessionMachineId,
  onSendMessage,
  onFinish,
  focusTestId,
  walkthroughReportId,
  payload,
}: LoadedWalkthroughProps) => {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const checks = useMemo(() => walkthroughChecks(payload), [payload]);
  const progressRead = useReports(organizationId, {
    projectId,
    parentReportId: walkthroughReportId,
    reportType: ReportType.ValidationProgress,
    limit: 1,
    staleTimeMs: 0,
  });
  const progress =
    progressRead.reports.find(isValidationProgressReport) ?? null;
  const verdicts = useMemo(
    () => verdictsByKey(progress?.payload.verdicts ?? []),
    [progress],
  );

  const focusIndex = checks.findIndex(
    (check) => check.kind === "TEST" && check.testId === focusTestId,
  );
  const [selected, setSelected] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // A Test result that was saved while recording it in this walkthrough
  // failed. Saving again reuses it, so history never holds the verdict twice.
  // Kept per check, so saving another Test never drops one still waiting.
  const [unrecorded, setUnrecorded] = useState<
    Record<string, ValidationCheckVerdict>
  >({});
  const [helpContext, setHelpContext] = useState<string | null>(null);

  if (progressRead.isLoading) {
    return (
      <Typography color="text.secondary">Loading your progress…</Typography>
    );
  }
  if (progressRead.error) {
    return (
      <Alert severity="error" data-testid="verify-progress-unavailable">
        Your progress in this walkthrough could not be read:{" "}
        {progressRead.error.message}
      </Alert>
    );
  }
  if (checks.length === 0) {
    return null;
  }

  // A focused Test opens first only while it still needs a verdict. Once it
  // has one, reopening the same link resumes at the next unchecked item.
  const focusIsOpen =
    focusIndex !== -1 && !verdicts.has(checks[focusIndex]!.key);
  const openingIndex = focusIsOpen ? focusIndex : resumeIndex(checks, verdicts);
  const index = selected ?? openingIndex;
  const current = checks[index]!;
  const allChecked = checks.every((check) => verdicts.has(check.key));

  const record = async (
    check: WalkthroughCheck,
    verdict: ValidationCheckVerdict,
  ) => {
    await saveWalkthroughVerdict(organizationId, {
      projectId,
      agentSessionId,
      walkthroughReportId,
      progress,
      verdict,
    });
    await progressRead.refetch();
    const after = verdictsByKey(
      upsertVerdict(progress?.payload.verdicts ?? [], verdict),
    );
    const next = nextUncheckedIndex(checks, after, checks.indexOf(check));
    setSelected(next ?? checks.indexOf(check));
  };

  const run = async (save: () => Promise<void>) => {
    setSaving(true);
    setSaveError(null);
    try {
      await save();
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : "The verdict was not saved.",
      );
    } finally {
      setSaving(false);
    }
  };

  const recordTestResult = async (
    check: WalkthroughCheck,
    verdict: ValidationCheckVerdict,
  ) => {
    try {
      await record(check, verdict);
    } catch (error) {
      setUnrecorded((all) => ({ ...all, [check.key]: verdict }));
      throw error;
    }
    setUnrecorded(({ [check.key]: _recorded, ...rest }) => rest);
  };

  const retryUnrecorded = (checkKey: string) => {
    const check = checks.find(({ key }) => key === checkKey);
    const verdict = unrecorded[checkKey];
    if (!check || !verdict) {
      return;
    }
    void run(() => recordTestResult(check, verdict));
  };

  const onTestVerdict = (
    check: WalkthroughCheck,
    test: SeenTest,
    input: TestVerdictInput,
  ) =>
    run(async () => {
      const decidedAt = new Date().toISOString();
      if (input.verdict === "SKIPPED") {
        await record(check, {
          check: checkRef(check),
          verdict: "SKIPPED",
          decidedAt,
        });
        return;
      }
      const pending = unrecorded[check.key];
      if (pending && pending.verdict === input.verdict) {
        await recordTestResult(check, pending);
        return;
      }
      if (!user) {
        throw new Error("Sign in again to save your verdict.");
      }

      const testReportId = await saveTestVerdict(organizationId, {
        projectId,
        agentSessionId,
        payload: buildPersonTestReport({
          test: {
            id: test.id,
            version: test.version,
            steps: test.steps,
            requirements: test.requirements,
          },
          userId: user.id,
          target: check.kind === "TEST" ? check.appUrl : null,
          outcome: input,
        }),
      });
      await queryClient.invalidateQueries({
        queryKey: reportKeys.all(organizationId),
      });
      await recordTestResult(check, {
        check: checkRef(check),
        verdict: input.verdict,
        decidedAt,
        testReportId,
      });
    });

  const onOneOffVerdict = (
    check: WalkthroughCheck,
    input: OneOffVerdictInput,
  ) =>
    run(() => {
      const note = input.verdict === "FAILED" ? input.note.trim() : "";
      return record(check, {
        check: checkRef(check),
        verdict: input.verdict,
        decidedAt: new Date().toISOString(),
        ...(note ? { note } : {}),
      });
    });

  const testChecks = checks.filter((check) => check.kind === "TEST");
  const oneOffChecks = checks.filter((check) => check.kind === "ONE_OFF");
  const pageUrl =
    current.kind === "TEST" ? current.appUrl : (current.step.appUrl ?? null);

  return (
    <Box
      data-testid="verify-walkthrough"
      sx={{
        border: 1,
        borderColor: "divider",
        borderRadius: 3,
        bgcolor: "background.paper",
        overflow: "hidden",
      }}
    >
      <Stack
        direction="row"
        spacing={1.5}
        sx={{
          alignItems: "center",
          px: 2.5,
          py: 1.5,
          borderBottom: 1,
          borderColor: "divider",
        }}
      >
        <Typography variant="h6" component="h1" sx={{ flex: 1 }}>
          Verify: {title}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {index + 1} of {checks.length}
        </Typography>
        <Button
          variant="outlined"
          data-testid="verify-finish"
          onClick={onFinish}
        >
          {allChecked ? "Back to the Tests" : "Finish later"}
        </Button>
      </Stack>
      <Stack direction="row" sx={{ flexWrap: "wrap", alignItems: "stretch" }}>
        <Box
          component="nav"
          aria-label="Checks"
          data-testid="verify-check-list"
          sx={{
            flex: "1 1 220px",
            p: 2,
            borderRight: 1,
            borderColor: "divider",
          }}
        >
          {testChecks.length > 0 ? (
            <CheckGroup label="Tests">
              {testChecks.map((check) => (
                <CheckListItem
                  key={check.key}
                  check={check}
                  organizationId={organizationId}
                  projectId={projectId}
                  current={check === current}
                  verdict={verdicts.get(check.key)}
                  onSelect={() => setSelected(checks.indexOf(check))}
                />
              ))}
            </CheckGroup>
          ) : null}
          {oneOffChecks.length > 0 ? (
            <CheckGroup label="Just for this work">
              {oneOffChecks.map((check) => (
                <CheckListItem
                  key={check.key}
                  check={check}
                  organizationId={organizationId}
                  projectId={projectId}
                  current={check === current}
                  verdict={verdicts.get(check.key)}
                  onSelect={() => setSelected(checks.indexOf(check))}
                />
              ))}
            </CheckGroup>
          ) : null}
        </Box>
        <Stack spacing={2} sx={{ flex: "3 1 400px", p: 2.5 }}>
          {unrecorded[current.key] ? (
            <Alert
              severity="warning"
              data-testid="verify-partly-saved"
              action={
                <Button
                  color="inherit"
                  size="small"
                  disabled={saving}
                  data-testid="verify-retry-progress"
                  onClick={() => retryUnrecorded(current.key)}
                >
                  Try again
                </Button>
              }
            >
              Your result was saved to the Test's history, but this walkthrough
              could not record it yet{saveError ? `: ${saveError}` : "."}
            </Alert>
          ) : saveError ? (
            <Alert severity="error" data-testid="verify-save-error">
              Your verdict was not saved: {saveError}
            </Alert>
          ) : null}
          {allChecked ? (
            <Alert severity="info" data-testid="verify-all-checked">
              Every check has a verdict. You can change one by opening it, or go
              back to the Tests.
            </Alert>
          ) : null}
          {current.kind === "TEST" ? (
            <TestCheckPanel
              key={current.key}
              organizationId={organizationId}
              projectId={projectId}
              testId={current.testId}
              saving={saving}
              onVerdict={(test, input) =>
                void onTestVerdict(current, test, input)
              }
              onAskForHelp={setHelpContext}
            />
          ) : (
            <OneOffCheckPanel
              key={current.key}
              step={current.step}
              saving={saving}
              onVerdict={(input) => void onOneOffVerdict(current, input)}
              onAskForHelp={setHelpContext}
              onTurnIntoTest={() =>
                void onSendMessage(
                  `Turn this one-off check into a Test I can review: "${current.step.title}". ${current.step.description}`,
                )
              }
            />
          )}
          {helpContext !== null ? (
            <HelpRequest
              context={helpContext}
              onCancel={() => setHelpContext(null)}
              onSend={async (question) => {
                await onSendMessage(
                  `I'm checking ${helpContext}. ${question}`.trim(),
                );
                setHelpContext(null);
              }}
            />
          ) : null}
        </Stack>
        <YourApp
          runId={runId}
          sessionMachineId={sessionMachineId}
          pageUrl={pageUrl}
          appBaseUrl={payload.appBaseUrl ?? null}
          hasInterface={current.hasInterface}
          testActions={current.kind === "TEST" ? current.actions : null}
          onAskHowToStart={() =>
            void onSendMessage(
              "The app isn't running. How do I start it for these checks?",
            )
          }
        />
      </Stack>
    </Box>
  );
};

const CheckGroup = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <Box sx={{ mb: 2 }}>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
      {label}
    </Typography>
    <Stack spacing={1}>{children}</Stack>
  </Box>
);

interface CheckListItemProps {
  check: WalkthroughCheck;
  organizationId: string;
  projectId: string;
  current: boolean;
  verdict: ValidationCheckVerdict | undefined;
  onSelect: () => void;
}

const CheckListItem = ({
  check,
  organizationId,
  projectId,
  current,
  verdict,
  onSelect,
}: CheckListItemProps) => {
  const status = verdict
    ? VERDICT_TEXT[verdict.verdict]
    : current
      ? "In progress"
      : "Not run";

  return (
    <Box
      component="button"
      type="button"
      data-testid="verify-check-item"
      data-check-key={check.key}
      data-current={current ? "true" : "false"}
      data-verdict={verdict?.verdict ?? ""}
      onClick={onSelect}
      sx={{
        display: "grid",
        gap: 0.25,
        textAlign: "left",
        font: "inherit",
        color: "text.primary",
        bgcolor: "background.paper",
        cursor: "pointer",
        px: 1.5,
        py: 1.25,
        borderRadius: 2,
        border: current ? 2 : 1,
        borderColor: current ? "test.main" : "divider",
      }}
    >
      <Typography component="span" variant="body2" sx={{ fontWeight: 600 }}>
        {check.kind === "TEST" ? (
          <TestName
            organizationId={organizationId}
            projectId={projectId}
            testId={check.testId}
          />
        ) : (
          check.step.title
        )}
      </Typography>
      <Typography
        component="span"
        variant="caption"
        sx={{
          color:
            verdict?.verdict === "PASSED"
              ? "success.main"
              : verdict?.verdict === "FAILED"
                ? "error.main"
                : "text.secondary",
        }}
      >
        {status}
      </Typography>
    </Box>
  );
};

const TestName = ({
  organizationId,
  projectId,
  testId,
}: {
  organizationId: string;
  projectId: string;
  testId: string;
}) => {
  const { workItem, error } = useWorkItem(organizationId, "task", testId, {
    projectId,
  });
  if (error) {
    return <>Test could not be read</>;
  }

  return <>{workItem?.name ?? "Loading…"}</>;
};

const HelpRequest = ({
  context,
  onCancel,
  onSend,
}: {
  context: string;
  onCancel: () => void;
  onSend: (question: string) => Promise<void>;
}) => {
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);

  return (
    <Stack spacing={1} data-testid="verify-help-request">
      <TextField
        label="What do you need help with?"
        multiline
        minRows={2}
        value={question}
        onChange={(event) => setQuestion(event.target.value)}
        helperText={`The agent sees that you're checking ${context}. It explains, helps you get set up or looks into a problem; the verdict stays yours.`}
        slotProps={{ htmlInput: { "data-testid": "verify-help-question" } }}
      />
      <Stack direction="row" spacing={1}>
        <Button
          variant="contained"
          disabled={sending || !question.trim()}
          data-testid="verify-help-send"
          onClick={() => {
            setSending(true);
            void onSend(question).finally(() => setSending(false));
          }}
        >
          Ask
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </Stack>
    </Stack>
  );
};

interface YourAppProps {
  runId: string | null;
  sessionMachineId: string | null;
  /** The page where this check happens, when known. */
  pageUrl: string | null;
  /** Where the running app is, used when the check's page is unknown. */
  appBaseUrl: string | null;
  /** False for a check with no interface: it shows the commands to run instead. */
  hasInterface: boolean;
  /** A Test's request or command; null for a one-off, whose panel shows its own. */
  testActions: ValidationAction[] | null;
  onAskHowToStart: () => void;
}

/** The person's running app, in its own window in the Shared Browser. */
const YourApp = ({
  runId,
  sessionMachineId,
  pageUrl,
  appBaseUrl,
  hasInterface,
  testActions,
  onAskHowToStart,
}: YourAppProps) => {
  const { startAgentSessions } = useProjectAccess();
  const { localCli, opening, failure, blockedReason, open } =
    useRunBrowserOpener(runId, sessionMachineId);

  const destination = pageUrl ?? appBaseUrl;

  return (
    <Stack
      component="aside"
      aria-label="Your app"
      data-testid="verify-your-app"
      spacing={1.5}
      sx={{ flex: "2 1 280px", p: 2, bgcolor: "action.hover" }}
    >
      <Typography variant="body2" color="text.secondary">
        Your app, in its own window
      </Typography>
      {hasInterface ? (
        <>
          {destination ? (
            <Button
              variant="outlined"
              data-testid="verify-open-app"
              data-app-url={destination}
              disabled={
                blockedReason !== null ||
                localCli.status === "checking" ||
                opening
              }
              onClick={() => void open(destination)}
            >
              {pageUrl ? "Open app at this page" : "Open app"}
            </Button>
          ) : (
            <Typography
              variant="body2"
              color="text.secondary"
              data-testid="verify-app-address-unknown"
            >
              The agent didn't say where your app runs. Open it in your browser
              yourself, or ask how to start it.
            </Typography>
          )}
          {blockedReason ? (
            <Typography variant="body2" color="text.secondary">
              {blockedReason}
            </Typography>
          ) : null}
          {failure ? (
            <Alert severity="warning" data-testid="verify-open-app-failed">
              {failure.reason}
            </Alert>
          ) : null}
          <Typography variant="body2" color="text.secondary">
            If the app isn't running yet, start it first.{" "}
            {startAgentSessions && (
              <Button
                size="small"
                data-testid="verify-how-to-start"
                onClick={onAskHowToStart}
              >
                How do I start it?
              </Button>
            )}
          </Typography>
        </>
      ) : testActions ? (
        <Stack spacing={1} data-testid="verify-no-interface">
          <Typography variant="body2" color="text.secondary">
            This Test has no screen to open. Run the request or command below,
            then follow its steps.
          </Typography>
          <CommandList actions={testActions} />
        </Stack>
      ) : (
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="verify-no-interface"
        >
          This check has no screen to open. Run the command shown beside it.
        </Typography>
      )}
    </Stack>
  );
};
