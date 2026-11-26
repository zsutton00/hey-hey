import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate } from "react-router-dom";
import {
  AgentSessionStatus,
  AgentSessionType,
  type AgentSessionDto,
} from "@hey-hey/ui-common/api";
import {
  AgentSessionMetadata,
  CatalogNotices,
  CatalogUnavailableAlert,
  DesktopBridgeActions,
  selectedMachineDesktopState,
  useDesktopBridgeConnection,
  ModelSelectorMachineSelection,
  RuntimeModelSelector,
  readSurfaceSelection,
  reconcileSurfaceSelection,
  resolveAgentBridgeRecoveryState,
  useAgentSessionInteractionAccessResolver,
  useMachineResolution,
  useRuntimeModelCatalog,
  writeSurfaceSelection,
  type SurfaceSelection,
} from "@hey-hey/ui-common/components";
import { useAgentSessions } from "@hey-hey/ui-common/data";
import { WebPathService } from "@hey-hey/ui-common/services";

import {
  LOCAL_ONBOARDING_SURFACE_ID,
  savedOnboardingRuntime,
} from "../LocalOnboarding/localOnboardingRuntime";
import { LocalOnboardingLaunchButton } from "./LocalOnboardingLaunchButton";
import { buildLowCostSurfaceSelection } from "../../utils/lowCostModelDefault";
import {
  buildLocalOnboardingBinding,
  type LocalOnboardingTarget,
} from "./useLocalOnboardingLaunch";

/** The CLI may connect after `/welcome` opens; keep looking until it does. */
const MACHINE_POLL_MS = 2000;

const isSameRuntime = (a: SurfaceSelection, b: SurfaceSelection): boolean =>
  a.provider === b.provider &&
  a.model === b.model &&
  a.reasoningEffort === b.reasoningEffort &&
  (a.fastMode ?? false) === (b.fastMode ?? false);

/**
 * The local `/welcome` choice of machine, provider and model, and the start
 * of onboarding with exactly that choice. A choice is fixed once its session
 * is saved; only the machine can still change.
 */
export function LocalOnboardingStart({
  target,
}: {
  target: LocalOnboardingTarget;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { organizationId, projectId, conversationId } = target;

  const sessions = useAgentSessions(organizationId, projectId, {
    conversationId,
    type: AgentSessionType.Coding,
  });
  const [createdSession, setCreatedSession] = useState<AgentSessionDto | null>(
    null,
  );
  const savedSession = sessions.agentSessions[0] ?? createdSession;

  const [selection, setSelection] = useState<SurfaceSelection | null>(() =>
    readSurfaceSelection(LOCAL_ONBOARDING_SURFACE_ID),
  );
  const runtime = useMemo(
    () => (savedSession ? savedOnboardingRuntime(savedSession) : selection),
    [savedSession, selection],
  );

  const desktopConnection = useDesktopBridgeConnection();
  const machine = useMachineResolution(
    savedSession?.machineId ?? null,
    undefined,
    MACHINE_POLL_MS,
  );
  const machineId = machine.selectedMachine?.machineId ?? null;
  // Only this Mac's own outage blocks Welcome; another machine answers for itself.
  const desktopState = selectedMachineDesktopState(
    desktopConnection,
    machineId,
  );
  const catalogSource = useMemo(
    () =>
      machineId && desktopState !== "disconnected"
        ? { organizationId, projectId, machineId }
        : null,
    [organizationId, projectId, machineId, desktopState],
  );
  const catalog = useRuntimeModelCatalog(catalogSource);
  const catalogReady = catalog.status === "ready";
  const access =
    useAgentSessionInteractionAccessResolver().getAccess(machineId);

  const reconciled =
    runtime && catalog.status === "ready"
      ? reconcileSurfaceSelection(runtime)
      : null;
  const providerReady =
    !!runtime && !!reconciled && isSameRuntime(runtime, reconciled);
  const readyMachineId =
    providerReady &&
    access.isDeviceEnabled &&
    !sessions.isLoading &&
    desktopState !== "disconnected" &&
    desktopState !== "unknown"
      ? machineId
      : null;

  const binding = useMemo(
    () => (runtime ? buildLocalOnboardingBinding(target, runtime) : null),
    [target, runtime],
  );

  const handleSelectionChange = useCallback(
    (patch: Partial<SurfaceSelection>) =>
      setSelection((current) => {
        const provider = patch.provider ?? current?.provider;
        if (!provider) {
          return current;
        }
        const next: SurfaceSelection = {
          provider,
          model: patch.model ?? current?.model ?? "",
          reasoningEffort:
            patch.reasoningEffort !== undefined
              ? patch.reasoningEffort
              : (current?.reasoningEffort ?? null),
          fastMode: patch.fastMode ?? current?.fastMode ?? false,
        };
        writeSurfaceSelection(LOCAL_ONBOARDING_SURFACE_ID, next);
        return next;
      }),
    [],
  );
  // Onboarding does not need a costly model: with nothing remembered or chosen,
  // start on the provider's low-cost model once the machine's catalog is known.
  const lowCostDefault = useMemo(
    () =>
      catalogReady && !savedSession && !selection
        ? buildLowCostSurfaceSelection()
        : null,
    // The default is read from the active catalog, which `catalog` stands for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalogReady, catalog, savedSession, selection],
  );
  useEffect(() => {
    if (lowCostDefault) {
      handleSelectionChange(lowCostDefault);
    }
  }, [lowCostDefault, handleSelectionChange]);
  const pickerSelection = selection ?? lowCostDefault;

  const handleStarted = useCallback(() => {
    navigate(WebPathService.onboarding({ projectId, isNew: true }));
  }, [navigate, projectId]);

  if (savedSession && savedSession.status !== AgentSessionStatus.NotStarted) {
    return <Navigate to={WebPathService.onboarding({ projectId })} replace />;
  }

  const machineSelection = {
    machines: machine.machines,
    machineMode: machine.mode,
    selectedMachineId: machineId,
    onSelectMachine: machine.setSelectedMachineId,
    recoveryState: resolveAgentBridgeRecoveryState({
      type: "inventory",
      isLoading: !machine.isReady,
      machines: machine.machines,
      selectedMachineId: machineId,
    }),
  };

  return (
    <Stack spacing={2} data-testid="local-onboarding-start">
      {savedSession ? (
        <>
          <ModelSelectorMachineSelection
            testIdPrefix="onboarding-machine"
            machineSelection={machineSelection}
          />
          {runtime && (
            <AgentSessionMetadata
              placement="below-conversation"
              provider={runtime.provider}
              model={runtime.model}
              {...(runtime.reasoningEffort
                ? { effort: runtime.reasoningEffort }
                : {})}
              {...(runtime.fastMode !== undefined
                ? { fastMode: runtime.fastMode }
                : {})}
            />
          )}
          {catalog.status === "error" && (
            <CatalogUnavailableAlert
              testIdPrefix="onboarding-model"
              error={catalog.error}
            />
          )}
          {catalog.status === "ready" && (
            <CatalogNotices testIdPrefix="onboarding-model" />
          )}
          {catalog.status === "ready" && !providerReady && (
            <Alert severity="error">
              {t("onboarding.local.runtimeUnavailable")}
            </Alert>
          )}
        </>
      ) : (
        <RuntimeModelSelector
          disabled={sessions.isLoading}
          provider={pickerSelection?.provider ?? null}
          model={pickerSelection?.model ?? null}
          reasoningEffort={pickerSelection?.reasoningEffort ?? null}
          fastMode={pickerSelection?.fastMode ?? false}
          onProviderChange={(provider) => handleSelectionChange({ provider })}
          onModelChange={(model) => handleSelectionChange({ model })}
          onReasoningEffortChange={(reasoningEffort) =>
            handleSelectionChange({ reasoningEffort })
          }
          onFastModeChange={(fastMode) => handleSelectionChange({ fastMode })}
          catalogSource={catalogSource}
          machineSelection={machineSelection}
          testIdPrefix="onboarding-model"
        />
      )}
      {machineId && desktopState === "unknown" && (
        <Typography data-testid="onboarding-desktop-bridge-waiting">
          {t("desktopBridge.connecting")}
        </Typography>
      )}
      {desktopState === "disconnected" && <DesktopBridgeActions showBrowser />}
      {desktopState === "connected" && catalog.status === "error" && (
        <DesktopBridgeActions browserOnly />
      )}
      {sessions.error && (
        <Alert severity="error">{sessions.error.message}</Alert>
      )}
      {machineId && !access.isDeviceEnabled && (
        <Alert severity="warning">{access.unavailable.message}</Alert>
      )}
      {binding && (
        <LocalOnboardingLaunchButton
          binding={binding}
          machineId={readyMachineId}
          onSessionSaved={setCreatedSession}
          onStarted={handleStarted}
        />
      )}
    </Stack>
  );
}
