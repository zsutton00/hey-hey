import {
  Alert,
  Box,
  Button,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AgentSessionDto } from "../../api";
import { FunctionalDialog } from "../Modals/FunctionalDialog";
import { ModalActions } from "../Modals/ModalActions";
import { AgentBridgeRecoveryNotice } from "./AgentBridgeRecoveryNotice";
import { resolveAgentBridgeRecoveryState } from "./agentBridgeRecoveryState";
import { listEfforts } from "./capabilityCatalog";
import { LoadingPanel } from "./LoadingPanel";
import { MachinePicker } from "./MachinePicker";
import { RuntimeModelSelector } from "./RuntimeModelSelector";
import { useMachineResolution } from "./runtime/coding/useMachineResolution";
import {
  reconcileSurfaceSelection,
  VALIDATION_SURFACE_ID,
  writeSurfaceSelection,
  type SurfaceSelection,
} from "./surfaceSelectionMemory";
import { useRuntimeModelCatalog } from "./useRuntimeModelCatalog";
import { useSurfaceSelection } from "./useSurfaceSelection";
import {
  useValidationLauncher,
  type ValidationTarget,
} from "./useValidationLauncher";

const MACHINE_POLL_MS = 3000;

export interface StartValidationDialogProps {
  organizationId: string;
  projectId: string;
  target: ValidationTarget;
  /** Preselected when several computers are ready, such as the one that did the work. */
  preferredMachineId: string | null;
  /** A validation session that never started, to continue instead of creating one. */
  session: AgentSessionDto | null;
  /** The approved proposal the session is started from, which then links to it. */
  sourceProposalId?: string;
  /** Called once the session has started; a failed start never calls it. */
  onStarted: (session: AgentSessionDto) => void;
  onClose: () => void;
}

const isComplete = (selection: SurfaceSelection | null) =>
  selection !== null &&
  (selection.reasoningEffort !== null ||
    listEfforts(selection.provider, selection.model).length === 0);

/**
 * Starts a validation session on one of the person's computers. With a single
 * ready computer it starts by itself; otherwise the person chooses. A start
 * that fails keeps the window open with the reason and a retry.
 */
export const StartValidationDialog = ({
  organizationId,
  projectId,
  target,
  preferredMachineId,
  session,
  sourceProposalId,
  onStarted,
  onClose,
}: StartValidationDialogProps) => {
  const { t } = useTranslation();
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const { launch, isPending, error, preparedSession } = useValidationLauncher({
    organizationId,
    projectId,
    sourceProposalId,
    onStarted,
  });

  const { machines, mode, isReady, selectedMachine, setSelectedMachineId } =
    useMachineResolution(preferredMachineId, undefined, MACHINE_POLL_MS);
  const machineId = selectedMachine?.machineId ?? null;
  const recoveryState = resolveAgentBridgeRecoveryState({
    type: "inventory",
    isLoading: !isReady,
    machines,
    selectedMachineId: machineId,
  });

  const catalogSource = useMemo(
    () => (machineId ? { organizationId, projectId, machineId } : null),
    [organizationId, projectId, machineId],
  );
  const catalog = useRuntimeModelCatalog(catalogSource);
  const { selection: chosen, updateSelection } = useSurfaceSelection({
    surfaceId: VALIDATION_SURFACE_ID,
    catalogSource,
    resetKey: null,
  });

  // A session keeps the provider it was first saved with.
  const savedSession = preparedSession ?? session;
  const savedProvider = savedSession?.provider ?? null;
  const savedConfig =
    savedSession?.config?.type === "VALIDATION" ? savedSession.config : null;
  const selection =
    savedProvider && chosen && chosen.provider !== savedProvider
      ? reconcileSurfaceSelection({
          provider: savedProvider,
          model: savedConfig?.model ?? "",
          reasoningEffort: savedConfig?.effort ?? null,
          fastMode: savedConfig?.fastMode,
        })
      : chosen;
  const changeSelection = (patch: Partial<SurfaceSelection>) =>
    updateSelection((previous) => {
      const next = { ...previous, ...patch };
      writeSurfaceSelection(VALIDATION_SURFACE_ID, next);
      return next;
    });

  const canStart =
    machineId !== null && catalog.status === "ready" && isComplete(selection);

  const start = () => {
    if (!machineId || !selection) {
      return;
    }
    void launch({ target, machineId, selection, session });
  };

  // Starts by itself once, and never after the person was offered a choice.
  const autoStartSpent = useRef(false);
  useEffect(() => {
    if (mode === "many") {
      autoStartSpent.current = true;
    }
    if (mode !== "one" || !canStart || autoStartSpent.current) {
      return;
    }
    autoStartSpent.current = true;
    start();
  });

  const handleClose = () => {
    if (!isPending) {
      onClose();
    }
  };

  return (
    <FunctionalDialog
      open
      fullWidth
      maxWidth="sm"
      data-testid="start-validation-dialog"
      workTitle={t("startValidation.title")}
      ownerKey={`start-validation:${target.scope}:${target.entityId}`}
      onClose={handleClose}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <DialogTitle>{t("startValidation.title")}</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">
            {t("startValidation.description")}
          </Typography>
          {!isReady ? (
            <LoadingPanel label={t("startValidation.checkingComputers")} />
          ) : null}
          {isReady && mode === "zero" ? (
            <AgentBridgeRecoveryNotice
              state={recoveryState}
              presentation="inline"
              testId="start-validation-connect"
            />
          ) : null}
          {mode === "many" ? (
            <Box sx={{ pt: 1 }}>
              <MachinePicker
                machines={machines}
                selectedMachineId={machineId}
                onSelect={setSelectedMachineId}
                disabled={isPending}
                mobileMode="editor"
              />
            </Box>
          ) : null}
          {catalogSource ? (
            <Box
              inert={isPending || savedProvider !== null}
              data-testid="start-validation-model"
              sx={{ opacity: savedProvider ? 0.6 : 1 }}
            >
              <RuntimeModelSelector
                key={catalogAttempt}
                testIdPrefix="start-validation"
                catalogSource={catalogSource}
                provider={selection?.provider ?? null}
                model={selection?.model ?? null}
                reasoningEffort={selection?.reasoningEffort ?? null}
                fastMode={selection?.fastMode ?? false}
                onProviderChange={(provider) => changeSelection({ provider })}
                onModelChange={(model) => changeSelection({ model })}
                onReasoningEffortChange={(reasoningEffort) =>
                  changeSelection({ reasoningEffort })
                }
                onFastModeChange={(fastMode) => changeSelection({ fastMode })}
              />
            </Box>
          ) : null}
          {catalog.status === "error" ? (
            <Button
              data-testid="start-validation-retry-models"
              onClick={() => setCatalogAttempt((attempt) => attempt + 1)}
              sx={{ alignSelf: "flex-start" }}
            >
              {t("startValidation.retryModels")}
            </Button>
          ) : null}
          {savedProvider && !isPending ? (
            <Typography variant="caption" color="text.secondary">
              {t("startValidation.modelKept")}
            </Typography>
          ) : null}
          {isPending ? (
            <Typography
              variant="body2"
              role="status"
              data-testid="start-validation-starting"
            >
              {t("startValidation.starting")}
            </Typography>
          ) : null}
          {error ? (
            <Alert severity="error" data-testid="start-validation-error">
              {error}
            </Alert>
          ) : null}
        </Stack>
      </DialogContent>
      <ModalActions>
        <Button
          data-testid="start-validation-cancel"
          disabled={isPending}
          onClick={handleClose}
        >
          {t("startValidation.cancel")}
        </Button>
        <Button
          variant="contained"
          data-testid="start-validation-submit"
          disabled={isPending || !canStart}
          loading={isPending}
          onClick={start}
        >
          {error ? t("startValidation.retry") : t("startValidation.submit")}
        </Button>
      </ModalActions>
    </FunctionalDialog>
  );
};
