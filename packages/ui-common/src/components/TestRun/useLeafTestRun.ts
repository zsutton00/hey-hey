import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  selectTestRunServices,
  selectTestingServices,
} from "./testRunServices";
import {
  AgentSessionConfigV2TypeEnum,
  AgentSessionConfigV2VersionEnum,
  AgentSessionCurrentState,
  EntityType,
  ReportRelatedEntityType,
  ReportType,
  WorkflowName,
  type AgentSessionConfigV2,
  type RunCreatePayloadTestRunner,
  type ServicePlaceChoice,
  type TestRunFreshness,
} from "../../api";
import { useAgentSessionCurrentState } from "../../data/hooks/useAgentSessionCurrentState";
import { useReportHistory } from "../../data/hooks/useReportHistory";
import { useReports } from "../../data/hooks/useReports";
import { useServices } from "../../data/hooks/useServices";
import {
  useConfirmTestFreshness,
  useLeafTestFreshness,
  useTestRunFreshness,
} from "../../data/hooks/useTestRunFreshness";
import { useProposalStartUpdates } from "../../data/hooks/useProposalStart";
import {
  useTestRunServiceNeedsReader,
  type TestRunServiceNeeds,
} from "../../data/hooks/useTestRunServiceNeeds";
import { useWorkItemTypeByKey } from "../../data/hooks/useWorkItemTypes";
import { toOpenApiProposalId } from "../../clients/contractIdentifierAdapters";
import { WebPathService } from "../../services/webPathService";
import { TEST_HISTORY_PAGE_SIZE } from "../../utils/testResults";
import type { AgentSessionLaunchBinding } from "../AgentSession/operations/launchAgentSession";
import { useLaunchAgentSession } from "../AgentSession/operations/useLaunchAgentSession";
import { supportsFastMode } from "../AgentSession/capabilityCatalog";
import { buildLaunchPlaces } from "../AgentSession/launchPlaceChoices";
import { useOpenNameFields } from "../AgentSession/useOpenNameFields";
import { useMachineResolution } from "../AgentSession/runtime/coding/useMachineResolution";
import {
  buildDefaultSurfaceSelection,
  isRuntimeAllowed,
  reconcileSurfaceSelection,
  type RuntimeAllowlist,
  type SurfaceSelection,
} from "../AgentSession/surfaceSelectionMemory";
import { useRuntimeModelCatalog } from "../AgentSession/useRuntimeModelCatalog";
import {
  monitorKindByKey,
  TASK_MONITOR_TYPE_KEY,
} from "../TaskMonitor/useMonitorKind";

export interface UseLeafTestRunOptions {
  organizationId: string;
  projectId: string;
  taskId: string;
  taskName: string;
  preferredServiceIds: readonly string[];
  /** The approved proposal the run is started from, which then links to it. */
  sourceProposalId?: string;
}

/** The Task Monitor kind whose runtime limits apply to Test runs. */
const TEST_MONITOR_KIND_KEY = "test";

/** The runtime picked in the run dialog; empty until the catalog loads. */
interface RuntimeChoice {
  provider: SurfaceSelection["provider"] | null;
  model: string | null;
  reasoningEffort: SurfaceSelection["reasoningEffort"];
  fastMode: boolean;
}

const EMPTY_CHOICE: RuntimeChoice = {
  provider: null,
  model: null,
  reasoningEffort: null,
  fastMode: false,
};

/**
 * What a run launches with: the picked runtime, or the machine's default when
 * nothing has been picked. Null while the catalog or limits load, or when the
 * pick is not one Test runs allow. Fast mode is sent only where the model
 * supports it.
 */
const resolveRuntime = (
  ready: boolean,
  choice: RuntimeChoice,
  allowlist: RuntimeAllowlist | undefined,
): SurfaceSelection | null => {
  if (!ready) {
    return null;
  }

  const picked =
    choice.provider && choice.model
      ? reconcileSurfaceSelection(
          {
            provider: choice.provider,
            model: choice.model,
            reasoningEffort: choice.reasoningEffort,
            fastMode: choice.fastMode,
          },
          allowlist,
        )
      : buildDefaultSurfaceSelection(undefined, allowlist);
  if (!picked) {
    return null;
  }
  if (
    allowlist &&
    !isRuntimeAllowed(picked.provider, picked.reasoningEffort, allowlist)
  ) {
    return null;
  }

  return {
    ...picked,
    fastMode: supportsFastMode(picked.provider, picked.model)
      ? (picked.fastMode ?? false)
      : undefined,
  };
};

/** Where the person chose the testing Services work, on the machine they chose it for. */
interface PlaceSelection {
  machineId: string | undefined;
  choices: Readonly<Record<string, ServicePlaceChoice>>;
}

const NO_PLACES: PlaceSelection = { machineId: undefined, choices: {} };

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
  sourceProposalId,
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
  const proposalRun = useProposalStartUpdates(
    organizationId,
    "TEST_PROPOSAL_RUN",
  );
  const {
    data: freshness,
    error: comparisonError,
    refetch: refreshComparison,
  } = useLeafTestFreshness(organizationId, projectId, taskId);
  const checking = useRef(false);
  const acceptedRevision = useRef<string | undefined>(undefined);
  const regenerate = useRef(false);
  // The dialog was opened from Regenerate script, so its run regenerates.
  const [regenerating, setRegenerating] = useState(false);
  const machine = useMachineResolution(null, undefined, 2000);
  const machineId = machine.selectedMachine?.machineId;
  const { setSelectedMachineId } = machine;
  // Undefined until read for this opening; null inside when they cannot be read.
  const [serviceNeeds, setServiceNeeds] = useState<{
    needs: TestRunServiceNeeds | null;
  }>();
  const [placeSelection, setPlaceSelection] =
    useState<PlaceSelection>(NO_PLACES);
  const [placesUnavailable, setPlacesUnavailable] = useState(false);
  const { nameOpen, registerOpenNameField } = useOpenNameFields();
  useEffect(() => {
    if (!dialogOpen) {
      return;
    }

    let current = true;
    void readServiceNeeds({ organizationId, projectId }, taskId).then(
      (needs) => {
        if (current) {
          setServiceNeeds({ needs });
        }
      },
    );
    return () => {
      current = false;
      setServiceNeeds(undefined);
    };
  }, [dialogOpen, organizationId, projectId, readServiceNeeds, taskId]);
  const source = useMemo(
    () => (machineId ? { organizationId, projectId, machineId } : null),
    [organizationId, projectId, machineId],
  );
  const catalog = useRuntimeModelCatalog(source);

  // Test runs offer only what the project's Test monitor kind allows.
  const monitorType = useWorkItemTypeByKey(
    organizationId,
    projectId,
    TASK_MONITOR_TYPE_KEY,
  );
  const testKind = monitorKindByKey(
    monitorType.workItemTypeDefinition?.capabilities?.monitorKinds,
    TEST_MONITOR_KIND_KEY,
  );
  const limitsSettled = monitorType.isFetched || Boolean(monitorType.error);
  // A failed read with nothing cached is unknown, not "unrestricted": offer
  // nothing until a retry reads the limits.
  const limitsUnreadable =
    Boolean(monitorType.error) && !monitorType.workItemTypeDefinition;
  const limitsMissing = limitsSettled && !limitsUnreadable && !testKind;
  useEffect(() => {
    if (limitsUnreadable) {
      console.error(
        "Test run offers no runtime: the Test monitor kind's limits could not be read",
        { cause: monitorType.error?.message },
      );
    }
  }, [limitsUnreadable, monitorType.error]);
  useEffect(() => {
    if (!limitsMissing) {
      return;
    }
    console.warn(
      "Test run offers every runtime: the project's TASK_MONITOR type declares no Test kind",
      {
        cause: `${TASK_MONITOR_TYPE_KEY} type has no "${TEST_MONITOR_KIND_KEY}" kind`,
      },
    );
  }, [limitsMissing]);
  const { refetch: refetchLimits } = monitorType;
  const handleRetryLimits = useCallback(() => {
    void refetchLimits();
  }, [refetchLimits]);

  // Empty until the picker adopts the machine's default; not remembered.
  const [selection, setSelection] = useState<RuntimeChoice>(EMPTY_CHOICE);
  const handleProviderChange = useCallback(
    (provider: RuntimeChoice["provider"]) =>
      setSelection((current) => ({ ...current, provider })),
    [],
  );
  const handleModelChange = useCallback(
    (model: string) => setSelection((current) => ({ ...current, model })),
    [],
  );
  const handleReasoningEffortChange = useCallback(
    (reasoningEffort: RuntimeChoice["reasoningEffort"]) =>
      setSelection((current) => ({ ...current, reasoningEffort })),
    [],
  );
  const handleFastModeChange = useCallback(
    (fastMode: boolean) =>
      setSelection((current) => ({ ...current, fastMode })),
    [],
  );
  const runtime = resolveRuntime(
    catalog.status === "ready" && limitsSettled && !limitsUnreadable,
    selection,
    testKind,
  );
  const runtimeChoice = {
    catalogSource: source,
    runtimeAllowlist: testKind,
    provider: selection.provider,
    model: selection.model,
    reasoningEffort: selection.reasoningEffort,
    fastMode: selection.fastMode,
    onProviderChange: handleProviderChange,
    onModelChange: handleModelChange,
    onReasoningEffortChange: handleReasoningEffortChange,
    onFastModeChange: handleFastModeChange,
    limitsLoading: !limitsSettled,
    limitsUnreadable,
    onRetryLimits: handleRetryLimits,
  };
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
  // Only the Services the run is known to need, the testing Service first as the launch Service.
  const runServiceIds = serviceNeeds
    ? selectTestRunServices(
        serviceNeeds.needs,
        boundServiceIds,
        preferredServiceIds,
      )
    : [];
  const testingServiceIds = selectTestingServices(
    serviceNeeds?.needs ?? null,
    runServiceIds,
  );
  // A place belongs to one machine's folders, so another machine starts again.
  const placeChoices =
    placeSelection.machineId === machineId ? placeSelection.choices : {};
  const handlePlaceChange = (choice: ServicePlaceChoice) =>
    setPlaceSelection({
      machineId,
      choices: { ...placeChoices, [choice.serviceId]: choice },
    });
  const handleMachineChange = (nextMachineId: string) => {
    setPlaceSelection(NO_PLACES);
    setSelectedMachineId(nextMachineId);
  };

  const title = t("testRun.sessionTitle", { name: taskName });
  const runtimeConfig: AgentSessionConfigV2 | null = runtime
    ? {
        type: AgentSessionConfigV2TypeEnum.CodingSession,
        version: AgentSessionConfigV2VersionEnum.V2,
        model: runtime.model,
        ...(runtime.reasoningEffort ? { effort: runtime.reasoningEffort } : {}),
        ...(runtime.fastMode === undefined
          ? {}
          : { fastMode: runtime.fastMode }),
      }
    : null;
  const binding: AgentSessionLaunchBinding | null =
    runtime && runtimeConfig
      ? {
          organizationId,
          projectId,
          session: {
            title,
            entityType: EntityType.Task,
            entityId: taskId,
          },
          runtime: {
            provider: runtime.provider,
            model: runtime.model,
            ...(runtime.reasoningEffort
              ? { reasoningEffort: runtime.reasoningEffort }
              : {}),
            ...(runtime.fastMode === undefined
              ? {}
              : { fastMode: runtime.fastMode }),
            config: runtimeConfig,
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
  // Updating the Test is not a run: it gets every bound Service, the Test's own first.
  const authoringServiceIds = [
    ...new Set([
      ...preferredServiceIds.filter((id) => boundServiceIds.includes(id)),
      ...boundServiceIds,
    ]),
  ];
  const updater = useLaunchAgentSession(
    binding
      ? {
          ...binding,
          session: {
            ...binding.session,
            title: t("testRun.update"),
            ...(authoringServiceIds[0]
              ? {
                  serviceIds: authoringServiceIds,
                  launchServiceId: authoringServiceIds[0],
                }
              : {}),
          },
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

  const handleRun = async (choice?: "run" | "regenerate") => {
    if (
      checking.current ||
      launching ||
      !machineId ||
      !binding ||
      !runtimeConfig ||
      !serviceNeeds ||
      servicesLoading
    ) {
      return;
    }
    checking.current = true;
    setLaunching(true);
    setError(null);
    try {
      const comparison = await getFreshness(organizationId, projectId, taskId);
      // Regenerating already settles the script; only what the Test checks is left to ask about.
      const needsDecision = regenerating
        ? comparison.changedItems.length > 0
        : isBehind(comparison);
      if (
        needsDecision &&
        (!choice || behind?.revision !== comparison.revision)
      ) {
        setBehind(comparison);
        return;
      }
      regenerate.current = regenerating || choice === "regenerate";
      // The CLI requires the current comparison for every regeneration, behind or not.
      acceptedRevision.current =
        needsDecision || regenerate.current ? comparison.revision : undefined;
      setBehind(undefined);
      const places = buildLaunchPlaces(runServiceIds, {
        sessionChoice: null,
        perServiceChoices: placeChoices,
        lockedBranch: null,
      });
      const runBinding: AgentSessionLaunchBinding = {
        ...binding,
        ...(sourceProposalId
          ? {
              sourceCard: {
                kind: "TEST_PROPOSAL_RUN",
                proposalId: toOpenApiProposalId(sourceProposalId),
              },
            }
          : {}),
        ...(runServiceIds[0]
          ? {
              session: {
                ...binding.session,
                serviceIds: runServiceIds,
                launchServiceId: runServiceIds[0],
              },
              runtime: {
                ...binding.runtime,
                config: { ...runtimeConfig, ...places },
              },
              places,
            }
          : {}),
      };
      const started = await launcher.launch(
        { machineId, prompt: guidance },
        runBinding,
      );
      if (started.ok) {
        if (sourceProposalId) {
          await proposalRun.markStarted(sourceProposalId, started.session.id);
        }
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
        if (sourceProposalId) {
          void proposalRun.refresh(sourceProposalId);
        }
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : t("testRun.launchFailed"),
      );
      if (sourceProposalId) {
        void proposalRun.refresh(sourceProposalId);
      }
    } finally {
      checking.current = false;
      setLaunching(false);
    }
  };

  // Each opening starts again from the machine's default and its main folder.
  const openDialog = useCallback(() => {
    setSelection(EMPTY_CHOICE);
    setPlaceSelection(NO_PLACES);
    setRegenerating(false);
    setDialogOpen(true);
  }, []);
  /** Opens the dialog for a run that regenerates the script; nothing starts until Run. */
  const handleRegenerate = () => {
    openDialog();
    setRegenerating(true);
  };
  const closeDialog = () => {
    if (launching) {
      return;
    }
    setDialogOpen(false);
    setBehind(undefined);
  };

  /** Why Run cannot start now when the runtime picker cannot say it. */
  const unavailableReason: string | null =
    machine.isReady && !machine.executionReadyMachines.length
      ? t("testRun.machineUnavailable")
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
    // The dialog opens without a runtime so an unreadable-limits retry is reachable.
    canOpen: Boolean(machineId && !servicesLoading),
    canRun: Boolean(
      machineId &&
      runtime &&
      !servicesLoading &&
      serviceNeeds &&
      !placesUnavailable &&
      !nameOpen,
    ),
    unavailableReason,
    machine,
    machineId,
    handleMachineChange,
    regenerating,
    place: {
      organizationId,
      projectId,
      loading: !serviceNeeds || servicesLoading,
      services: services
        .filter(({ id }) => testingServiceIds.includes(id))
        .map(({ id, name }) => ({ serviceId: id, name })),
      choices: placeChoices,
      registerOpenNameField,
      onChange: handlePlaceChange,
      onUnavailableChange: setPlacesUnavailable,
    },
    runtimeChoice,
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
