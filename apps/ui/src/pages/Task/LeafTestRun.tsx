import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Link,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import {
  AgentSessionConfigV2TypeEnum,
  AgentSessionConfigV2VersionEnum,
  AgentSessionCurrentState,
  EntityType,
  ReportRelatedEntityType,
  ReportType,
  WorkflowName,
  type RunCreatePayloadTestRunner,
} from "@hey-hey/ui-common/api";
import {
  buildDefaultSurfaceSelection,
  CatalogUnavailableAlert,
  useLaunchAgentSession,
  type AgentSessionLaunchBinding,
  useMachineResolution,
  useRuntimeModelCatalog,
} from "@hey-hey/ui-common/components";
import {
  useAgentSessionCurrentState,
  useReportHistory,
  useReports,
  useServices,
  useTestRunFreshness,
  useLeafTestFreshness,
  useConfirmTestFreshness,
} from "@hey-hey/ui-common/data";
import { WebPathService } from "@hey-hey/ui-common/services";
import { TEST_HISTORY_PAGE_SIZE } from "@hey-hey/ui-common/utils";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import { TestResultHistory } from "./TestResultHistory";

import type { TestRunFreshness } from "@hey-hey/ui-common/api";

interface LeafTestRunProps {
  organizationId: string;
  projectId: string;
  taskId: string;
  taskName: string;
  preferredServiceIds: readonly string[];
  /** The Test's last-updated time, which runs record as its version. */
  currentVersion: string | Date | undefined;
}

export function LeafTestRun({
  organizationId,
  projectId,
  taskId,
  taskName,
  preferredServiceIds,
  currentVersion,
}: LeafTestRunProps) {
  const { t } = useTranslation();
  const [guidance, setGuidance] = useState("");
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updateSessionId, setUpdateSessionId] = useState<string>();
  const [sessionId, setSessionId] = useState<string>();
  const [settledSessionId, setSettledSessionId] = useState<string>();
  const [behind, setBehind] = useState<TestRunFreshness>();
  const getFreshness = useTestRunFreshness();
  const {
    data: freshness,
    error: comparisonError,
    refetch: refreshComparison,
  } = useLeafTestFreshness(organizationId, projectId, taskId);
  const checking = useRef(false);
  const acceptedRevision = useRef<string | undefined>(undefined);
  const regenerate = useRef(false);
  const machine = useMachineResolution(null, undefined, 2000);
  const machineId = machine.selectedMachine?.machineId;
  const source = useMemo(
    () => (machineId ? { organizationId, projectId, machineId } : null),
    [organizationId, projectId, machineId],
  );
  const catalog = useRuntimeModelCatalog(source);
  const runtime =
    catalog.status === "ready" ? buildDefaultSurfaceSelection() : null;
  const { services, isLoading: servicesLoading } = useServices(organizationId, {
    projectId,
    status: "ACTIVE",
  });
  const history = useReportHistory(organizationId, {
    projectId,
    entityType: ReportRelatedEntityType.Task,
    entityId: taskId,
    reportType: ReportType.TestReport,
    limit: TEST_HISTORY_PAGE_SIZE,
  });
  const { markStale } = history;

  const latest = history.reports[0];
  const result =
    latest?.payload.reportType === "TEST_REPORT" ? latest.payload : null;
  const { currentState, revision } = useAgentSessionCurrentState(
    organizationId,
    projectId,
    sessionId,
  );
  const settled = sessionId !== undefined && sessionId === settledSessionId;
  useEffect(() => {
    // Revision zero is the initial idle read for a session with no runtime observation.
    if (
      sessionId &&
      !settled &&
      currentState === AgentSessionCurrentState.Idle &&
      (revision ?? 0) > 0
    ) {
      setSettledSessionId(sessionId);
      markStale();
      void refreshComparison();
    }
  }, [
    currentState,
    markStale,
    revision,
    sessionId,
    settled,
    refreshComparison,
  ]);

  const runReports = useReports(organizationId, {
    projectId,
    entityType: ReportRelatedEntityType.AgentSession,
    entityId: sessionId,
    reportType: ReportType.TestReport,
    limit: 1,
    enabled: settled,
    staleTimeMs: 0,
  });
  const endedWithoutReport =
    settled &&
    runReports.isFetched &&
    !runReports.isFetching &&
    !runReports.error &&
    runReports.reports.length === 0;

  const boundIds = new Set(
    machine.selectedMachine?.bindings?.map((binding) => binding.serviceId),
  );
  const serviceIds = services
    .filter((service) => boundIds.has(service.id))
    .map((service) => service.id);
  const launchServiceId =
    preferredServiceIds.find((id) => serviceIds.includes(id)) ?? serviceIds[0];
  const title = t("testRun.sessionTitle", { name: taskName });
  const binding: AgentSessionLaunchBinding | null = runtime
    ? {
        organizationId,
        projectId,
        session: {
          title,
          entityType: EntityType.Task,
          entityId: taskId,
          ...(launchServiceId ? { serviceIds, launchServiceId } : {}),
        },
        runtime: {
          provider: runtime.provider,
          model: runtime.model,
          ...(runtime.reasoningEffort
            ? { reasoningEffort: runtime.reasoningEffort }
            : {}),
          config: {
            type: AgentSessionConfigV2TypeEnum.CodingSession,
            version: AgentSessionConfigV2VersionEnum.V2,
            model: runtime.model,
            ...(runtime.reasoningEffort
              ? { effort: runtime.reasoningEffort }
              : {}),
          },
        },
        conversation: {
          kind: "new",
          body: { workflowType: WorkflowName.AgentSession, title },
        },
        start: {
          handlerPromptType: "test_runner",
          payload: (prompt) =>
            ({
              promptType: "test_runner",
              testRun: {
                targetItemId: taskId,
                ...(regenerate.current
                  ? { scriptAction: "REGENERATE" as const }
                  : {}),
                ...(acceptedRevision.current
                  ? { acceptedFreshnessRevision: acceptedRevision.current }
                  : {}),
                ...(prompt ? { guidance: prompt } : {}),
              },
            }) satisfies RunCreatePayloadTestRunner,
        },
      }
    : null;
  const confirm = useConfirmTestFreshness();
  const updater = useLaunchAgentSession(
    binding
      ? {
          ...binding,
          session: { ...binding.session, title: t("testRun.update") },
          start: {
            handlerPromptType: "test_authoring",
            payload: (prompt) => ({
              promptType: "test_authoring",
              entity: { entityType: "TASK", entityId: taskId },
              userMessage: prompt,
            }),
          },
        }
      : undefined,
  );

  const handleReview = async (
    action: "update" | "confirm",
    reviewed: TestRunFreshness,
  ) => {
    setLaunching(true);
    setError(null);
    try {
      if (action === "confirm") {
        await confirm(organizationId, projectId, taskId, reviewed.revision);
      } else if (machineId) {
        const started = await updater.launch({
          machineId,
          prompt: JSON.stringify(reviewed.changedItems),
        });
        if (!started.ok) {
          throw new Error(started.error);
        }
        setUpdateSessionId(started.session.id);
        updater.resetLaunch();
      }
      setBehind(undefined);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : t("testRun.launchFailed"),
      );
    } finally {
      setLaunching(false);
    }
  };
  const reviewButtons = (comparison: TestRunFreshness) =>
    comparison.changedItems.length > 0 && (
      <Stack direction="row">
        <Button
          data-testid="test-update"
          disabled={!machineId || !binding || launching}
          onClick={() => handleReview("update", comparison)}
        >
          {t("testRun.update")}
        </Button>
        <Button
          data-testid="test-confirm"
          disabled={launching}
          onClick={() => handleReview("confirm", comparison)}
        >
          {t("testRun.confirm")}
        </Button>
      </Stack>
    );
  const launcher = useLaunchAgentSession(binding ?? undefined);

  const handleRun = async (
    choice?: "run" | "regenerate",
    reviewedRevision = behind?.revision,
  ) => {
    if (
      checking.current ||
      launching ||
      !machineId ||
      !binding ||
      servicesLoading
    ) {
      return;
    }
    checking.current = true;
    setLaunching(true);
    setError(null);
    try {
      const comparison = await getFreshness(organizationId, projectId, taskId);
      const needsDecision =
        comparison.changedItems.length > 0 ||
        ["OLDER", "UNKNOWN"].includes(comparison.scriptState);
      if (
        needsDecision &&
        (!choice || reviewedRevision !== comparison.revision)
      ) {
        setBehind(comparison);
        return;
      }
      acceptedRevision.current = needsDecision
        ? comparison.revision
        : undefined;
      regenerate.current = choice === "regenerate";
      setBehind(undefined);
      const started = await launcher.launch({ machineId, prompt: guidance });
      if (started.ok) {
        setSessionId(started.session.id);
        launcher.resetLaunch();
      } else {
        setError(started.error);
        if (started.operation) {
          launcher.resetLaunch();
        }
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : t("testRun.launchFailed"),
      );
    } finally {
      checking.current = false;
      setLaunching(false);
    }
  };

  return (
    <Stack gap={1} data-testid="leaf-test-run">
      {comparisonError && (
        <Alert severity="error">{comparisonError.message}</Alert>
      )}
      {freshness && (
        <Stack gap={0.5} data-testid="test-freshness-status">
          {freshness.changedItems.length > 0 && (
            <Typography fontWeight={600}>{t("testRun.needsReview")}</Typography>
          )}
          {freshness.changedItems.length === 0 &&
            freshness.scriptState === "CURRENT" && (
              <Typography>{t("testRun.upToDate")}</Typography>
            )}
          {reviewButtons(freshness)}
          {freshness.changedItems.map(({ label, item }) => (
            <Alert key={JSON.stringify(item)} severity="warning">
              {t("testRun.changedItem", { label })}
            </Alert>
          ))}
          {freshness.scriptState === "OLDER" && (
            <Alert severity="warning">
              {t("testRun.scriptOlder", { version: freshness.scriptVersion })}
            </Alert>
          )}
          {(freshness.scriptState === "OLDER" ||
            freshness.scriptState === "UNKNOWN") && (
            <Button
              disabled={!machineId || !binding || launching}
              onClick={() => handleRun("regenerate", freshness.revision)}
            >
              {t("testRun.regenerateAndRun")}
            </Button>
          )}
          {freshness.scriptState === "UNKNOWN" && (
            <Alert severity="warning">{t("testRun.scriptUnknown")}</Alert>
          )}
        </Stack>
      )}
      {result && latest && (
        <Stack gap={0.5} data-testid="test-latest-result">
          <Link
            component={RouterLink}
            to={WebPathService.report({ projectId, reportId: latest.id })}
          >
            {t(
              result.outcome === "PASSED"
                ? "testRun.latestPassed"
                : "testRun.latestFailed",
            )}
          </Link>
          {result.failureReason && (
            <Typography variant="body2">{result.failureReason}</Typography>
          )}
        </Stack>
      )}
      {history.error && !history.olderFailed && (
        <Alert severity="error">{t("testRun.resultUnavailable")}</Alert>
      )}
      {history.isFetched && (!history.error || history.reports.length > 0) && (
        <TestResultHistory
          projectId={projectId}
          reports={history.reports}
          currentVersion={currentVersion}
          hasOlder={history.hasOlder}
          isLoadingOlder={history.isLoadingOlder}
          olderFailed={history.olderFailed}
          onLoadOlder={history.loadOlder}
        />
      )}
      {endedWithoutReport && (
        <Alert severity="info" data-testid="test-run-ended-without-report">
          {t("testRun.endedWithoutReport")}
        </Alert>
      )}
      {settled && runReports.error && (
        <Alert severity="error">{t("testRun.reportCheckUnavailable")}</Alert>
      )}
      {machine.executionReadyMachines.length > 1 && (
        <TextField
          select
          size="small"
          label={t("testRun.machine")}
          value={machineId ?? ""}
          onChange={(event) => machine.setSelectedMachineId(event.target.value)}
          data-testid="test-run-machine"
          disabled={launching}
        >
          {machine.executionReadyMachines.map((item) => (
            <MenuItem key={item.machineId} value={item.machineId}>
              {item.name}
            </MenuItem>
          ))}
        </TextField>
      )}
      {machine.isReady && !machine.executionReadyMachines.length && (
        <Typography variant="body2">
          {t("testRun.machineUnavailable")}
        </Typography>
      )}
      {catalog.status === "error" && (
        <CatalogUnavailableAlert
          testIdPrefix="test-run"
          error={catalog.error}
        />
      )}
      {catalog.status === "ready" && !runtime && (
        <Typography variant="body2">
          {t("testRun.runtimeUnavailable")}
        </Typography>
      )}
      <TextField
        multiline
        size="small"
        label={t("testRun.guidance")}
        value={guidance}
        onChange={(event) => setGuidance(event.target.value)}
        disabled={launching}
        data-testid="test-run-guidance"
      />
      {error && <Alert severity="error">{error}</Alert>}
      <Stack direction="row" gap={1} alignItems="center">
        <Button
          variant="contained"
          data-testid="test-run-start"
          disabled={!machineId || !runtime || servicesLoading || launching}
          onClick={() => handleRun()}
        >
          {t("testRun.start")}
        </Button>
        {updateSessionId && (
          <Link
            component={RouterLink}
            to={WebPathService.agentSession({
              projectId,
              agentSessionId: updateSessionId,
            })}
          >
            {t("testRun.openUpdate")}
          </Link>
        )}
        {sessionId && (
          <Link
            component={RouterLink}
            data-testid="test-run-session-link"
            to={WebPathService.agentSession({
              projectId,
              agentSessionId: sessionId,
            })}
          >
            {t("testRun.openSession")}
          </Link>
        )}
      </Stack>
      <Dialog
        data-testid="test-run-freshness-dialog"
        open={Boolean(behind)}
        onClose={() => {
          if (!launching) {
            setBehind(undefined);
          }
        }}
      >
        <DialogTitle>{t("testRun.checkBeforeRun")}</DialogTitle>
        {behind && (
          <DialogContent>
            {behind.changedItems.map(({ label, item }) => (
              <Typography key={JSON.stringify(item)}>
                {t("testRun.changedItem", { label })}
              </Typography>
            ))}
            {behind.scriptState === "OLDER" && (
              <Typography>
                {t("testRun.scriptOlder", { version: behind.scriptVersion })}
              </Typography>
            )}
            {behind.scriptState === "UNKNOWN" && (
              <Typography>{t("testRun.scriptUnknown")}</Typography>
            )}
          </DialogContent>
        )}
        <DialogActions>
          {behind && reviewButtons(behind)}
          <Button disabled={launching} onClick={() => setBehind(undefined)}>
            {t("testRun.reviewFirst")}
          </Button>
          {behind && ["OLDER", "UNKNOWN"].includes(behind.scriptState) && (
            <Button
              disabled={launching}
              onClick={() => handleRun("regenerate")}
            >
              {t("testRun.regenerateAndRun")}
            </Button>
          )}
          <Button
            data-testid="test-run-anyway"
            disabled={
              launching ||
              (behind?.scriptState === "UNKNOWN" && !behind.scriptCommit)
            }
            onClick={() => handleRun("run")}
          >
            {t("testRun.runAnyway")}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
