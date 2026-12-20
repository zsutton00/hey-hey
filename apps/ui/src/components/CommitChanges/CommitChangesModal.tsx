import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { FunctionalDialog } from "@hey-hey/ui-common/components/Modals";
import type { CommitOpeningRequest } from "@hey-hey/ui-common/context";
import {
  AgentThinkingConversation,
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
} from "@hey-hey/ui-common/api";
import {
  useProjectChangeCommitPlaces,
  useProjectChangeCommitRequests,
  useRefreshProjectChanges,
} from "@hey-hey/ui-common/data";
import { CommitRequestResults } from "./CommitRequestResults";
import { useChangesCommitLaunch } from "./useChangesCommitLaunch";
import { useCommitRequestLabels } from "./useCommitRequestLabels";

const placeKeyOf = (serviceId: string, place: AgentSessionServiceLocation) =>
  [serviceId, place.kind, place.branch ?? "", place.worktreePath ?? ""].join(
    "|",
  );

const COMMIT_SURFACE_ID = "changes-commit";
const INSTRUCTIONS_MAX_LENGTH = 4000;

type View = { kind: "form" } | { kind: "request"; requestId: string };

export interface CommitChangesModalProps {
  /** Data-only opening values from the shared modal host. */
  opening: CommitOpeningRequest;
  ownerKey: string;
  onClose: () => void;
}

const initialView = (opening: CommitOpeningRequest): View | null => {
  if (opening.requestId) {
    return { kind: "request", requestId: opening.requestId };
  }
  return opening.retry ? { kind: "form" } : null;
};

/**
 * Starts a commit agent for one machine and one branch or worktree and shows
 * what it is doing, committed and left. Opened with no request it shows the
 * caller's running commit, if any, otherwise the form. Minimizing or closing
 * never starts, stops or changes a commit.
 */
export function CommitChangesModal({
  opening,
  ownerKey,
  onClose,
}: CommitChangesModalProps) {
  const { t } = useTranslation();
  const { organizationId, projectId, retry } = opening;
  // Null until the caller's requests say whether a commit is still running.
  const [view, setView] = useState<View | null>(() => initialView(opening));
  const [instructions, setInstructions] = useState(retry?.instructions ?? "");
  // Null is a fresh selection, the only case that takes the default checkout.
  const [requestedPlace, setRequestedPlace] = useState<Pick<
    ProjectChangeCommitPlace,
    "serviceId" | "serviceName" | "place"
  > | null>(retry ?? null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const refreshChanges = useRefreshProjectChanges(organizationId);

  const machines = useMachineResolution(retry?.machineId ?? null);
  const machineId = machines.selectedMachine?.machineId ?? null;
  const { machineName, placeLabel } = useCommitRequestLabels(machines.machines);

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
  // Read only to choose what an opening with no request shows.
  const requests = useProjectChangeCommitRequests({
    organizationId,
    projectId,
    enabled: view === null,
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

  const recent = requests.requests;
  const recentReadFailed = requests.readFailed;
  const recentFetching = requests.isFetching;
  useEffect(() => {
    // Cached requests may predate a commit started or still running, so wait
    // for the opening refresh before choosing the view.
    if (
      view !== null ||
      recentFetching ||
      (recent === null && !recentReadFailed)
    ) {
      return;
    }
    const running = recent?.find(
      (request) =>
        request.status === ProjectChangeCommitRequestStatusEnum.Running,
    );
    setView(
      running
        ? { kind: "request", requestId: running.requestId }
        : { kind: "form" },
    );
  }, [view, recent, recentReadFailed, recentFetching]);

  const shownRequestId = view?.kind === "request" ? view.requestId : undefined;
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
    recent?.find((request) => request.requestId === shownRequestId) ??
    null;
  const shownRunning =
    !shownRequest ||
    shownRequest.status === ProjectChangeCommitRequestStatusEnum.Running;
  // A finished result cannot change, so only an unfinished one needs a read.
  const statusReadFailed = selected.readFailed && shownRunning;

  // A finished commit changes which records read as committed.
  const shownStatus = shownRequest?.status;
  useEffect(() => {
    if (
      shownStatus &&
      shownStatus !== ProjectChangeCommitRequestStatusEnum.Running
    ) {
      refreshChanges();
    }
  }, [shownStatus, refreshChanges]);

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
    refreshChanges();
  };

  const handleClose = () => {
    refreshChanges();
    onClose();
  };

  const renderDialog = (
    title: string,
    content: ReactNode,
    actions: ReactNode,
  ) => (
    <FunctionalDialog
      open
      ownerKey={ownerKey}
      workTitle={title}
      onClose={handleClose}
      maxWidth="md"
      fullWidth
    >
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>{content}</DialogContent>
      <DialogActions>{actions}</DialogActions>
    </FunctionalDialog>
  );

  const closeButton = (
    <Button
      variant="contained"
      onClick={handleClose}
      data-testid="commit-results-close"
    >
      {t("changes.commitAgent.close")}
    </Button>
  );

  if (view === null) {
    return renderDialog(
      t("changes.commitAgent.title"),
      <Typography data-testid="commit-changes-loading">
        {t("changes.loading")}
      </Typography>,
      closeButton,
    );
  }

  if (view.kind === "request") {
    return renderDialog(
      t(
        shownRunning
          ? "changes.commitAgent.title"
          : "changes.commitAgent.resultsTitle",
      ),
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
            organizationId={organizationId}
            projectId={projectId}
            request={shownRequest}
            machineName={machineName(shownRequest.machineId)}
            placeLabel={`${shownRequest.serviceName} · ${placeLabel(shownRequest.place)}`}
          />
        ) : statusReadFailed ? null : (
          // A request just started may not be listed yet.
          <AgentThinkingConversation messages={[]} startedAt={null} />
        )}
        <Typography variant="caption" color="text.secondary">
          {t("changes.commitAgent.closeHelp")}
        </Typography>
      </Stack>,
      closeButton,
    );
  }

  return renderDialog(
    t("changes.commitAgent.title"),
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
          <Typography component="span" variant="caption" color="text.secondary">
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
    </Stack>,
    <>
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
    </>,
  );
}
