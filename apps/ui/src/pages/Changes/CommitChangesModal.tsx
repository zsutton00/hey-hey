import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Box,
  Button,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import {
  RuntimeModelSelector,
  resolveAgentBridgeRecoveryState,
  supportsFastMode,
  useMachineResolution,
  useSurfaceSelection,
  writeSurfaceSelection,
  type SurfaceSelection,
} from "@hey-hey/ui-common/components";
import type { ProjectChangeCommitTarget } from "@hey-hey/ui-common/api";
import {
  commitPlaceOptions,
  defaultCommitMachineId,
  partitionCommitTargets,
  type ExternalReason,
} from "./commitTargetSelection";
import { CommitTargetRow } from "./CommitTargetRow";
import { CommitResultRow } from "./CommitResultRow";
import { useBulkCommitRun } from "./useBulkCommitRun";

const BULK_COMMIT_SURFACE_ID = "bulk-commit";

export interface CommitChangesModalProps {
  organizationId: string;
  projectId: string;
  onClose: () => void;
  targets: readonly ProjectChangeCommitTarget[] | null;
  hasMore: boolean;
  loadFailed: boolean;
  readFreshTargets: () => Promise<readonly ProjectChangeCommitTarget[] | null>;
  onCommitted: () => void;
}

/**
 * Previews and runs a bulk commit for one machine and one branch or worktree.
 * Everything else in the list is shown as External work with its reason.
 */
export function CommitChangesModal({
  organizationId,
  projectId,
  onClose,
  targets,
  hasMore,
  loadFailed,
  readFreshTargets,
  onCommitted,
}: CommitChangesModalProps) {
  const { t } = useTranslation();
  const detachedLabel = t("changes.placeDetached");
  const [instructions, setInstructions] = useState("");
  const [externalOpen, setExternalOpen] = useState(false);
  const [chosenPlaceKey, setChosenPlaceKey] = useState<string | null>(null);

  const listed = useMemo(() => targets ?? [], [targets]);
  const pairedMachines = useMachineResolution(null);
  const preferredMachineId = useMemo(
    () => defaultCommitMachineId(listed, pairedMachines.executionReadyMachines),
    [listed, pairedMachines.executionReadyMachines],
  );
  const machines = useMachineResolution(preferredMachineId);
  const machineId = machines.selectedMachine?.machineId ?? null;

  const { selection, updateSelection: patchSelection } = useSurfaceSelection({
    surfaceId: BULK_COMMIT_SURFACE_ID,
    catalogSource: machineId ? { organizationId, projectId, machineId } : null,
    resetKey: machineId,
  });
  const updateSelection = useCallback(
    (patch: (current: SurfaceSelection) => SurfaceSelection) =>
      patchSelection((current) => {
        const next = patch(current);
        writeSurfaceSelection(BULK_COMMIT_SURFACE_ID, next);
        return next;
      }),
    [patchSelection],
  );

  const placeOptions = useMemo(
    () => commitPlaceOptions(listed, machineId, detachedLabel),
    [detachedLabel, listed, machineId],
  );
  const place =
    placeOptions.find((option) => option.key === chosenPlaceKey) ??
    placeOptions[0] ??
    null;
  const partitionSelection = useMemo(
    () => ({
      machineId,
      place,
      machines: machines.machines,
      readyMachineIds: new Set(
        machines.executionReadyMachines.map((machine) => machine.machineId),
      ),
      detachedLabel,
    }),
    [
      detachedLabel,
      machineId,
      machines.executionReadyMachines,
      machines.machines,
      place,
    ],
  );
  const { included, external } = useMemo(
    () => partitionCommitTargets(listed, partitionSelection),
    [listed, partitionSelection],
  );

  const describeReason = useCallback(
    (reason: ExternalReason | "already_committed" | "changed"): string => {
      if (reason === "already_committed") {
        return t("changes.bulkCommit.reason.alreadyCommitted");
      }
      if (reason === "changed") {
        return t("changes.bulkCommit.reason.changed");
      }
      const unknownMachine = t("changes.bulkCommit.reason.unknownMachineName");
      switch (reason.kind) {
        case "machine_unknown":
          return t("changes.bulkCommit.reason.machineUnknown");
        case "machine_unavailable":
          return t("changes.bulkCommit.reason.machineUnavailable", {
            machine: reason.machineName ?? unknownMachine,
          });
        case "other_machine":
          return t("changes.bulkCommit.reason.otherMachine", {
            machine: reason.machineName ?? unknownMachine,
          });
        case "no_conversation":
          return t("changes.bulkCommit.reason.noConversation");
        case "place_unknown":
          return t("changes.bulkCommit.reason.placeUnknown");
        case "place_mixed":
          return t("changes.bulkCommit.reason.placeMixed");
        case "other_place":
          return t("changes.bulkCommit.reason.otherPlace", {
            place: reason.placeLabel,
          });
        case "active_place_mismatch":
          return reason.placeLabel
            ? t("changes.bulkCommit.reason.activePlaceMismatch", {
                place: reason.placeLabel,
              })
            : t("changes.bulkCommit.reason.activePlaceUnknown");
      }
    },
    [t],
  );

  const run = useBulkCommitRun({
    readFreshTargets,
    describeReason,
    onCommitted,
  });
  const running = run.rows?.some(
    (row) =>
      row.status.kind === "queued" ||
      row.status.kind === "running" ||
      row.status.kind === "waiting",
  );

  const handleConfirm = () => {
    if (!machineId || !selection || included.length === 0) {
      return;
    }
    run.start(included, {
      organizationId,
      projectId,
      machineId,
      selection: partitionSelection,
      instructions,
      runtime: {
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
        ...(supportsFastMode(selection.provider, selection.model)
          ? { fastMode: selection.fastMode ?? false }
          : {}),
      },
    });
  };

  // Back to the preview only once nothing is still on its way.
  const handleRefresh = () => {
    if (running) {
      return;
    }
    run.reset();
    void readFreshTargets();
  };

  // Closing would drop every target not yet sent, so it waits for the run.
  const handleResultsClose = () => {
    if (run.inFlight) {
      return;
    }
    onClose();
  };

  if (run.rows) {
    return (
      <Dialog open onClose={handleResultsClose} maxWidth="md" fullWidth>
        <DialogTitle>{t("changes.bulkCommit.resultsTitle")}</DialogTitle>
        <DialogContent>
          <Stack spacing={1} data-testid="commit-results">
            {run.rows.map((row) => (
              <CommitResultRow
                key={row.key}
                organizationId={organizationId}
                projectId={projectId}
                row={row}
                onResolved={run.resolve}
                onRetry={run.retry}
                onRefresh={handleRefresh}
                onReadStateChange={run.markUnreadable}
              />
            ))}
            <Typography variant="caption" color="text.secondary">
              {t(
                run.inFlight
                  ? "changes.bulkCommit.resultsInFlightNote"
                  : "changes.bulkCommit.resultsNote",
              )}
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button
            variant="contained"
            onClick={handleResultsClose}
            disabled={run.inFlight}
            data-testid="commit-results-close"
          >
            {t("changes.bulkCommit.close")}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>{t("changes.bulkCommit.title")}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} data-testid="commit-changes-modal">
          <Typography variant="body2" color="text.secondary">
            {t("changes.bulkCommit.lead")}
          </Typography>
          {loadFailed ? (
            <Alert severity="error">{t("changes.bulkCommit.loadFailed")}</Alert>
          ) : null}
          {hasMore ? (
            <Alert severity="info">{t("changes.bulkCommit.tooMany")}</Alert>
          ) : null}

          <Stack spacing={1}>
            <Typography variant="subtitle2">
              {t("changes.bulkCommit.machineHeading")}
            </Typography>
            <RuntimeModelSelector
              testIdPrefix="bulk-commit"
              catalogSource={
                machineId ? { organizationId, projectId, machineId } : null
              }
              provider={selection?.provider ?? null}
              model={selection?.model ?? null}
              reasoningEffort={selection?.reasoningEffort ?? null}
              fastMode={selection?.fastMode ?? false}
              onProviderChange={(provider) =>
                updateSelection((current) => ({ ...current, provider }))
              }
              onModelChange={(model) =>
                updateSelection((current) => ({ ...current, model }))
              }
              onReasoningEffortChange={(reasoningEffort) =>
                updateSelection((current) => ({ ...current, reasoningEffort }))
              }
              onFastModeChange={(fastMode) =>
                updateSelection((current) => ({ ...current, fastMode }))
              }
              machineSelection={{
                machines: machines.machines,
                machineMode: machines.mode,
                selectedMachineId: machineId,
                onSelectMachine: (id) => {
                  setChosenPlaceKey(null);
                  machines.setSelectedMachineId(id);
                },
                recoveryState: resolveAgentBridgeRecoveryState({
                  type: "inventory",
                  isLoading: !machines.isReady,
                  machines: machines.machines,
                  selectedMachineId: machineId,
                }),
              }}
            />
          </Stack>

          <Stack spacing={1}>
            <Typography variant="subtitle2">
              {t("changes.bulkCommit.placeHeading")}
            </Typography>
            {placeOptions.length > 0 ? (
              <TextField
                select
                size="small"
                label={t("changes.bulkCommit.placeLabel")}
                value={place?.key ?? ""}
                onChange={(event) => setChosenPlaceKey(event.target.value)}
                data-testid="bulk-commit-place"
                sx={{ maxWidth: 360 }}
              >
                {placeOptions.map((option) => (
                  <MenuItem
                    key={option.key}
                    value={option.key}
                    data-testid="bulk-commit-place-option"
                  >
                    {option.label}
                  </MenuItem>
                ))}
              </TextField>
            ) : (
              <Typography variant="body2" color="text.secondary">
                {t("changes.bulkCommit.noPlaces")}
              </Typography>
            )}
          </Stack>

          <Stack spacing={1}>
            <Typography variant="subtitle2">
              {t("changes.bulkCommit.targetsHeading")}{" "}
              <Typography
                component="span"
                variant="caption"
                color="text.secondary"
              >
                {t("changes.bulkCommit.sessionCount", {
                  count: included.length,
                })}
              </Typography>
            </Typography>
            {included.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                {t("changes.bulkCommit.noTargets")}
              </Typography>
            ) : (
              included.map((target) => (
                <CommitTargetRow
                  key={`${target.agentSessionId}:${target.serviceId}`}
                  target={target}
                />
              ))
            )}
          </Stack>

          {external.length > 0 ? (
            <Box
              sx={{
                border: 1,
                borderStyle: "dashed",
                borderColor: "divider",
                borderRadius: 1,
                px: 1.25,
                py: 0.5,
              }}
            >
              <Button
                size="small"
                color="inherit"
                aria-expanded={externalOpen}
                startIcon={
                  externalOpen ? <ExpandMoreIcon /> : <ChevronRightIcon />
                }
                onClick={() => setExternalOpen((open) => !open)}
                data-testid="commit-external-toggle"
              >
                {t("changes.bulkCommit.externalHeading")}{" "}
                {t("changes.bulkCommit.externalCount", {
                  count: external.length,
                })}
              </Button>
              <Collapse in={externalOpen} unmountOnExit>
                <Stack
                  spacing={1}
                  sx={{ py: 1 }}
                  data-testid="commit-external-list"
                >
                  {external.map(({ target, reason }) => (
                    <CommitTargetRow
                      key={`${target.agentSessionId}:${target.serviceId}`}
                      target={target}
                      externalReason={describeReason(reason)}
                    />
                  ))}
                  <Typography variant="caption" color="text.secondary">
                    {t("changes.bulkCommit.externalNote")}
                  </Typography>
                </Stack>
              </Collapse>
            </Box>
          ) : null}

          <Stack spacing={0.5}>
            <Typography variant="subtitle2">
              {t("changes.bulkCommit.instructionsHeading")}{" "}
              <Typography
                component="span"
                variant="caption"
                color="text.secondary"
              >
                {t("changes.bulkCommit.optional")}
              </Typography>
            </Typography>
            <TextField
              multiline
              minRows={3}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder={t("changes.bulkCommit.instructionsPlaceholder")}
              helperText={t("changes.bulkCommit.instructionsHelp")}
              slotProps={{
                htmlInput: { "data-testid": "bulk-commit-instructions" },
              }}
            />
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} data-testid="bulk-commit-cancel">
          {t("changes.bulkCommit.cancel")}
        </Button>
        <Button
          variant="contained"
          disabled={
            running || !machineId || !selection || included.length === 0
          }
          onClick={handleConfirm}
          data-testid="bulk-commit-confirm"
        >
          {t("changes.bulkCommit.confirm", { count: included.length })}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
