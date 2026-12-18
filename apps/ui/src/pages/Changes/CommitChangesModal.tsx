import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import {
  RuntimeModelSelector,
  resolveAgentBridgeRecoveryState,
  useMachineResolution,
  useSurfaceSelection,
  writeSurfaceSelection,
  type SurfaceSelection,
} from "@hey-hey/ui-common/components";
import {
  ProjectChangeCommitRequestStatusEnum,
  type AgentSessionServiceLocation,
  type ProjectChangeCommitPlace,
  type ProjectChangeCommitRequest,
} from "@hey-hey/ui-common/api";
import {
  useProjectChangeCommitPlaces,
  useProjectChangeCommitRequests,
} from "@hey-hey/ui-common/data";
import { CommitRequestResults } from "./CommitRequestResults";
import { RecentCommitRequests } from "./RecentCommitRequests";
import { useChangesCommitLaunch } from "./useChangesCommitLaunch";

const placeKeyOf = (serviceId: string, place: AgentSessionServiceLocation) =>
  [serviceId, place.kind, place.branch ?? "", place.worktreePath ?? ""].join(
    "|",
  );

const COMMIT_SURFACE_ID = "changes-commit";
const INSTRUCTIONS_MAX_LENGTH = 4000;

type View =
  | { kind: "recent" }
  | { kind: "form" }
  | { kind: "request"; requestId: string };

export interface CommitChangesModalProps {
  organizationId: string;
  projectId: string;
  onClose: () => void;
  onCommitted: () => void;
}

/**
 * Starts a commit agent for one machine and one branch or worktree, shows what
 * it committed and left, and lists recent requests when reopened. Closing never
 * stops a running commit.
 */
export function CommitChangesModal({
  organizationId,
  projectId,
  onClose,
  onCommitted,
}: CommitChangesModalProps) {
  const { t } = useTranslation();
  const [view, setView] = useState<View | null>(null);
  const [instructions, setInstructions] = useState("");
  // Null is a fresh selection, the only case that takes the default checkout.
  const [requestedPlace, setRequestedPlace] = useState<Pick<
    ProjectChangeCommitPlace,
    "serviceId" | "serviceName" | "place"
  > | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const machines = useMachineResolution(null);
  const machineId = machines.selectedMachine?.machineId ?? null;
  const machineName = useCallback(
    (id: string | null) =>
      machines.machines.find((machine) => machine.machineId === id)?.name ??
      t("changes.commitAgent.unknownMachine"),
    [machines.machines, t],
  );

  const { selection, updateSelection: patchSelection } = useSurfaceSelection({
    surfaceId: COMMIT_SURFACE_ID,
    catalogSource: machineId ? { organizationId, projectId, machineId } : null,
    resetKey: machineId,
  });
  const updateSelection = useCallback(
    (patch: (current: SurfaceSelection) => SurfaceSelection) =>
      patchSelection((current) => {
        const next = patch(current);
        writeSurfaceSelection(COMMIT_SURFACE_ID, next);
        return next;
      }),
    [patchSelection],
  );

  const places = useProjectChangeCommitPlaces({
    organizationId,
    projectId,
    machine: machines.selectedMachine,
  });
  const requests = useProjectChangeCommitRequests({
    organizationId,
    projectId,
    enabled: true,
  });
  const launch = useChangesCommitLaunch(organizationId, projectId);

  const placeOptions = places.places;
  const requestedPlaceKey = requestedPlace
    ? placeKeyOf(requestedPlace.serviceId, requestedPlace.place)
    : null;
  const chosenPlace: ProjectChangeCommitPlace | null =
    (requestedPlaceKey === null
      ? placeOptions[0]
      : placeOptions.find(
          (option) =>
            placeKeyOf(option.serviceId, option.place) === requestedPlaceKey,
        )) ?? null;
  const unavailablePlace =
    chosenPlace || places.isLoading || places.error ? null : requestedPlace;

  const placeLabel = useCallback(
    (place: AgentSessionServiceLocation) =>
      t(
        place.kind === "WORKTREE"
          ? "changes.commitAgent.placeWorktree"
          : "changes.commitAgent.placeBranch",
        { branch: place.branch ?? t("changes.placeDetached") },
      ),
    [t],
  );
  const describeRequest = useCallback(
    (request: ProjectChangeCommitRequest) =>
      [
        machineName(request.machineId),
        request.serviceName,
        placeLabel(request.place),
      ].join(" · "),
    [machineName, placeLabel],
  );

  const recent = requests.requests ?? [];
  const currentView: View =
    view ?? (recent.length > 0 ? { kind: "recent" } : { kind: "form" });
  const shownRequestId =
    currentView.kind === "request" ? currentView.requestId : undefined;
  // Read by id: newer requests can push this one off the recent list.
  const selected = useProjectChangeCommitRequests({
    organizationId,
    projectId,
    requestId: shownRequestId,
    enabled: !!shownRequestId,
  });
  // The recent row stands in until the first read by id answers.
  const shownRequest =
    selected.requests?.[0] ??
    recent.find((request) => request.requestId === shownRequestId) ??
    null;
  // A finished result cannot change, so only an unfinished one needs a read.
  const statusReadFailed =
    selected.readFailed &&
    (!shownRequest ||
      shownRequest.status === ProjectChangeCommitRequestStatusEnum.Running);

  const handleStart = async () => {
    if (!machineId || !selection || !chosenPlace || starting) {
      return;
    }
    setStarting(true);
    setStartError(null);
    const trimmed = instructions.trim();
    const started = await launch({
      machineId,
      selection,
      title: t("changes.commitAgent.sessionTitle", {
        place: `${chosenPlace.serviceName} · ${placeLabel(chosenPlace.place)}`,
      }),
      request: {
        serviceId: chosenPlace.serviceId,
        place: chosenPlace.place,
        ...(trimmed ? { instructions: trimmed } : {}),
      },
    });
    setStarting(false);
    if (!started.ok) {
      setStartError(started.error);
      return;
    }
    setInstructions("");
    setRequestedPlace(null);
    setView({ kind: "request", requestId: started.requestId });
    onCommitted();
    void requests.refetch();
  };

  const handleRetry = (request: ProjectChangeCommitRequest) => {
    if (request.machineId) {
      machines.setSelectedMachineId(request.machineId);
    }
    setRequestedPlace(request);
    setInstructions(request.instructions ?? "");
    setStartError(null);
    setView({ kind: "form" });
  };

  const handleClose = () => {
    onCommitted();
    onClose();
  };

  if (currentView.kind === "request") {
    return (
      <Dialog open onClose={handleClose} maxWidth="md" fullWidth>
        <DialogTitle>{t("changes.commitAgent.resultsTitle")}</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} data-testid="commit-results">
            {statusReadFailed ? (
              <Alert
                severity="error"
                data-testid="commit-status-error"
                action={
                  <Button
                    color="inherit"
                    size="small"
                    onClick={() => void selected.refetch()}
                    data-testid="commit-status-retry"
                  >
                    {t("changes.commitAgent.checkAgain")}
                  </Button>
                }
              >
                {t("changes.commitAgent.statusLoadFailed")}
              </Alert>
            ) : null}
            {shownRequest ? (
              <CommitRequestResults
                request={shownRequest}
                machineName={machineName(shownRequest.machineId)}
                placeLabel={`${shownRequest.serviceName} · ${placeLabel(shownRequest.place)}`}
              />
            ) : statusReadFailed ? null : (
              <Typography variant="body2" color="text.secondary">
                {t("changes.commitAgent.running")}
              </Typography>
            )}
            <Typography variant="caption" color="text.secondary">
              {t("changes.commitAgent.closeHelp")}
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => setView({ kind: "recent" })}
            data-testid="commit-results-back"
          >
            {t("changes.commitAgent.recentHeading")}
          </Button>
          <Button
            variant="contained"
            onClick={handleClose}
            data-testid="commit-results-close"
          >
            {t("changes.commitAgent.close")}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  if (currentView.kind === "recent") {
    return (
      <Dialog open onClose={handleClose} maxWidth="md" fullWidth>
        <DialogTitle>{t("changes.commitAgent.title")}</DialogTitle>
        <DialogContent>
          {requests.error ? (
            <Alert severity="error">
              {t("changes.commitAgent.recentLoadFailed")}
            </Alert>
          ) : null}
          <RecentCommitRequests
            requests={recent}
            describeRequest={describeRequest}
            onView={(request) =>
              setView({ kind: "request", requestId: request.requestId })
            }
            onRetry={handleRetry}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={handleClose} data-testid="commit-recent-close">
            {t("changes.commitAgent.close")}
          </Button>
          <Button
            variant="contained"
            onClick={() => setView({ kind: "form" })}
            data-testid="commit-new"
          >
            {t("changes.commitAgent.newCommit")}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={handleClose} maxWidth="md" fullWidth>
      <DialogTitle>{t("changes.commitAgent.title")}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} data-testid="commit-changes-modal">
          <Typography variant="body2" color="text.secondary">
            {t("changes.commitAgent.lead")}
          </Typography>
          {startError ? (
            <Alert severity="error" data-testid="commit-start-error">
              {t("changes.commitAgent.startFailed", { reason: startError })}
            </Alert>
          ) : null}

          <Stack spacing={1}>
            <Typography variant="subtitle2">
              {t("changes.commitAgent.machineHeading")}
            </Typography>
            <RuntimeModelSelector
              testIdPrefix="changes-commit"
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
                  setRequestedPlace(null);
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
              {t("changes.commitAgent.placeHeading")}
            </Typography>
            {unavailablePlace ? (
              <Alert severity="warning" data-testid="commit-place-unavailable">
                {t("changes.commitAgent.placeUnavailable", {
                  place: `${unavailablePlace.serviceName} · ${placeLabel(unavailablePlace.place)}`,
                })}
              </Alert>
            ) : null}
            {places.error ? (
              <Alert severity="error">
                {t("changes.commitAgent.placesLoadFailed")}
              </Alert>
            ) : places.isLoading ? (
              <Typography>{t("changes.loading")}</Typography>
            ) : placeOptions.length > 0 ? (
              <TextField
                select
                size="small"
                label={t("changes.commitAgent.placeLabel")}
                value={
                  chosenPlace
                    ? placeKeyOf(chosenPlace.serviceId, chosenPlace.place)
                    : ""
                }
                onChange={(event) =>
                  setRequestedPlace(
                    placeOptions.find(
                      (option) =>
                        placeKeyOf(option.serviceId, option.place) ===
                        event.target.value,
                    ) ?? null,
                  )
                }
                data-testid="changes-commit-place"
                sx={{ maxWidth: 420 }}
              >
                {placeOptions.map((option) => {
                  const key = placeKeyOf(option.serviceId, option.place);
                  return (
                    <MenuItem
                      key={key}
                      value={key}
                      data-testid="changes-commit-place-option"
                    >
                      {`${option.serviceName} · ${placeLabel(option.place)}`}
                    </MenuItem>
                  );
                })}
              </TextField>
            ) : (
              <Typography variant="body2" color="text.secondary">
                {t("changes.commitAgent.noPlaces")}
              </Typography>
            )}
            {chosenPlace && places.hasCounts ? (
              <Stack
                spacing={0.25}
                sx={{
                  border: 1,
                  borderColor: "divider",
                  bgcolor: "action.hover",
                  borderRadius: 1,
                  px: 1.25,
                  py: 1,
                }}
                data-testid="changes-commit-hint"
              >
                <Typography variant="body2">
                  {t("changes.commitAgent.hint", {
                    records: t("changes.commitAgent.recordCount", {
                      count: chosenPlace.uncommittedRecordCount,
                    }),
                    sessions: t("changes.commitAgent.sessionCount", {
                      count: chosenPlace.sessionCount,
                    }),
                    place: placeLabel(chosenPlace.place),
                  })}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {t("changes.commitAgent.hintNote")}
                </Typography>
              </Stack>
            ) : null}
          </Stack>

          <Stack spacing={0.5}>
            <Typography variant="subtitle2">
              {t("changes.commitAgent.instructionsHeading")}{" "}
              <Typography
                component="span"
                variant="caption"
                color="text.secondary"
              >
                {t("changes.commitAgent.optional")}
              </Typography>
            </Typography>
            <TextField
              multiline
              minRows={3}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder={t("changes.commitAgent.instructionsPlaceholder")}
              helperText={t("changes.commitAgent.instructionsHelp")}
              slotProps={{
                htmlInput: {
                  maxLength: INSTRUCTIONS_MAX_LENGTH,
                  "data-testid": "changes-commit-instructions",
                },
              }}
            />
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions>
        {recent.length > 0 ? (
          <Button
            onClick={() => setView({ kind: "recent" })}
            data-testid="changes-commit-recent"
          >
            {t("changes.commitAgent.recentHeading")}
          </Button>
        ) : null}
        <Button onClick={handleClose} data-testid="changes-commit-cancel">
          {t("changes.commitAgent.cancel")}
        </Button>
        <Button
          variant="contained"
          disabled={starting || !machineId || !selection || !chosenPlace}
          onClick={() => void handleStart()}
          data-testid="changes-commit-start"
        >
          {t("changes.commitAgent.start")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
