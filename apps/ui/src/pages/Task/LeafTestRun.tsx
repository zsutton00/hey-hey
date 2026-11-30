import { useEffect, useMemo, useState } from "react";
import {
  Alert,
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
} from "@hey-hey/ui-common/data";
import { WebPathService } from "@hey-hey/ui-common/services";
import { TEST_HISTORY_PAGE_SIZE } from "@hey-hey/ui-common/utils";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import { TestResultHistory } from "./TestResultHistory";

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
  const [sessionId, setSessionId] = useState<string>();
  const [settledSessionId, setSettledSessionId] = useState<string>();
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
    }
  }, [currentState, markStale, revision, sessionId, settled]);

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
                ...(prompt ? { guidance: prompt } : {}),
              },
            }) satisfies RunCreatePayloadTestRunner,
        },
      }
    : null;
  const launcher = useLaunchAgentSession(binding ?? undefined);

  const handleRun = async () => {
    if (launching || !machineId || !binding || servicesLoading) {
      return;
    }
    setLaunching(true);
    setError(null);
    try {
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
      setLaunching(false);
    }
  };

  return (
    <Stack gap={1} data-testid="leaf-test-run">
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
          onClick={handleRun}
        >
          {t("testRun.start")}
        </Button>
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
    </Stack>
  );
}
