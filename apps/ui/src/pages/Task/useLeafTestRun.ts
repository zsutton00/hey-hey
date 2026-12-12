import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AgentSessionConfigV2TypeEnum,
  AgentSessionConfigV2VersionEnum,
  AgentSessionCurrentState,
  EntityType,
  ReportRelatedEntityType,
  ReportType,
  WorkflowName,
  type RunCreatePayloadTestRunner,
  type TestRunFreshness,
} from "@hey-hey/ui-common/api";
import {
  buildDefaultSurfaceSelection,
  useLaunchAgentSession,
  type AgentSessionLaunchBinding,
  useMachineResolution,
  useRuntimeModelCatalog,
} from "@hey-hey/ui-common/components";
import {
  useAgentSessionCurrentState,
  useConfirmTestFreshness,
  useLeafTestFreshness,
  useReportHistory,
  useReports,
  useServices,
  useTestRunFreshness,
  useTestRunServiceNeedsReader,
} from "@hey-hey/ui-common/data";
import { WebPathService } from "@hey-hey/ui-common/services";
import { TEST_HISTORY_PAGE_SIZE } from "@hey-hey/ui-common/utils";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { selectTestRunServices } from "./testRunServices";

export interface UseLeafTestRunOptions {
  organizationId: string;
  projectId: string;
  taskId: string;
  taskName: string;
  preferredServiceIds: readonly string[];
}

/** Whether a comparison leaves the Test or its script behind. */
export const isBehind = (comparison: TestRunFreshness): boolean =>
  comparison.changedItems.length > 0 ||
  comparison.scriptState === "OLDER" ||
  comparison.scriptState === "UNKNOWN";

/**
 * Everything a leaf Test page needs to run the Test on its own: the launch, the
 * check before running, reviewing what changed, its latest result and history,
 * and following a started run until it settles.
 */
export function useLeafTestRun({
  organizationId,
  projectId,
  taskId,
  taskName,
  preferredServiceIds,
}: UseLeafTestRunOptions) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [guidance, setGuidance] = useState("");
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updateSessionId, setUpdateSessionId] = useState<string>();
  const [sessionId, setSessionId] = useState<string>();
  const [settledSessionId, setSettledSessionId] = useState<string>();
  const [behind, setBehind] = useState<TestRunFreshness>();
  const getFreshness = useTestRunFreshness();
  const readServiceNeeds = useTestRunServiceNeedsReader();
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
  const boundServiceIds = services
    .filter((service) => boundIds.has(service.id))
    .map((service) => service.id);
  const serviceIds = selectTestRunServices(
    null,
    boundServiceIds,
    preferredServiceIds,
  );
  const launchServiceId = serviceIds[0];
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
      const needsDecision = isBehind(comparison);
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
      // Only the Services the run needs, the testing Service first as the launch Service.
      const needs = await readServiceNeeds(
        { organizationId, projectId },
        taskId,
      );
      const runServiceIds = selectTestRunServices(
        needs,
        boundServiceIds,
        preferredServiceIds,
      );
      const started = await launcher.launch(
        { machineId, prompt: guidance },
        runServiceIds[0]
          ? {
              ...binding,
              session: {
                ...binding.session,
                serviceIds: runServiceIds,
                launchServiceId: runServiceIds[0],
              },
            }
          : binding,
      );
      if (started.ok) {
        setSessionId(started.session.id);
        launcher.resetLaunch();
        navigate(
          WebPathService.agentSession({
            projectId,
            agentSessionId: started.session.id,
          }),
        );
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

  /** Regenerates the script and runs, from the Test tab rather than the dialog. */
  const handleRegenerate = (reviewed: TestRunFreshness) => {
    setDialogOpen(true);
    void handleRun("regenerate", reviewed.revision);
  };

  const openDialog = useCallback(() => setDialogOpen(true), []);
  const closeDialog = () => {
    if (launching) {
      return;
    }
    setDialogOpen(false);
    setBehind(undefined);
  };

  /** Why Run cannot start now, or null when it can. */
  const unavailableReason: string | null =
    machine.isReady && !machine.executionReadyMachines.length
      ? t("testRun.machineUnavailable")
      : catalog.status === "error"
        ? catalog.error
        : catalog.status === "ready" && !runtime
          ? t("testRun.runtimeUnavailable")
          : null;

  return {
    // run dialog
    dialogOpen,
    openDialog,
    closeDialog,
    guidance,
    setGuidance,
    // launching and its outcome
    launching,
    error,
    canRun: Boolean(machineId && runtime && !servicesLoading),
    unavailableReason,
    machine,
    machineId,
    catalog,
    runtime,
    binding,
    sessionId,
    running: sessionId !== undefined && !settled,
    settled,
    endedWithoutReport,
    reportCheckFailed: settled && Boolean(runReports.error),
    updateSessionId,
    // freshness and the check before running
    freshness,
    comparisonError,
    behind,
    handleRun,
    handleRegenerate,
    handleReview,
    // results
    history,
    latest,
    result,
  };
}

export type LeafTestRunState = ReturnType<typeof useLeafTestRun>;
