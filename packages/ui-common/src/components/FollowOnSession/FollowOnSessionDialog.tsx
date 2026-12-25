import {
  Alert,
  Box,
  Button,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import React, { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "../../data/hooks/useServices";
import { useUserPairedMachines } from "../../data/hooks/useUserPairedMachines";
import { RuntimeModelSelector } from "../AgentSession/RuntimeModelSelector";
import {
  writeSurfaceSelection,
  type SurfaceSelection,
} from "../AgentSession/surfaceSelectionMemory";
import { useRuntimeModelCatalog } from "../AgentSession/useRuntimeModelCatalog";
import { useSurfaceSelection } from "../AgentSession/useSurfaceSelection";
import { FunctionalDialog } from "../Modals/FunctionalDialog";
import { ModalActions } from "../Modals/ModalActions";
import type { FollowOnCopy } from "./followOnCopy";
import type { FollowOnPlace } from "./followOnPlace";
import type { ConversationSourceCard } from "../AgentSession/operations/launchAgentSession";
import { useFollowOnSessionStart } from "./useFollowOnSessionStart";

/** Where the session would work, as far as the window knows yet. */
export type FollowOnPlaceState =
  /** The person has not yet chosen which Task to work on. */
  | { status: "unchosen" }
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "ready"; place: FollowOnPlace };

export interface FollowOnSessionDialogProps {
  organizationId: string;
  projectId: string;
  copy: FollowOnCopy;
  /** Prefix of every test ID in the window. */
  testId: string;
  /** Where the window remembers its model choice. */
  surfaceId: string;
  ownerKey: string;
  /** Prefix of every log event, such as "review_finding". */
  logEvent: string;
  /** What identifies this window in every log line. */
  logContext: Record<string, unknown>;
  /** Shown first: choices that decide the place, such as the Task. */
  choices: (state: { locked: boolean }) => React.ReactNode;
  /** How many items the session is about, for the title. */
  itemCount: number;
  /** The items the session is about, read-only. */
  preview: React.ReactNode;
  place: FollowOnPlaceState;
  /** The opening message for the person's notes. */
  buildPrompt: (notes: string) => string;
  /** The card the session is started from, which then shows it. */
  sourceCard?: ConversationSourceCard;
  /** Called with the session once it has started; a failed start never calls it. */
  onStarted: (agentSessionId: string) => void;
  onClose: () => void;
}

/**
 * Confirms one or more items before a Quick session starts on them. The person
 * adds notes and picks the model; where the session works comes from the
 * place. Opening and closing it create nothing.
 */
export const FollowOnSessionDialog: React.FC<FollowOnSessionDialogProps> = ({
  organizationId,
  projectId,
  copy,
  testId,
  surfaceId,
  ownerKey,
  logEvent,
  logContext,
  choices,
  itemCount,
  preview,
  place: placeState,
  buildPrompt,
  sourceCard,
  onStarted,
  onClose,
}) => {
  const { t } = useTranslation();
  const [notes, setNotes] = useState("");
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const { start, starting, error, sessionPrepared } = useFollowOnSessionStart({
    organizationId,
    projectId,
    copy,
    logEvent,
    logContext,
    sourceCard,
    onStarted: (agentSessionId) => {
      onStarted(agentSessionId);
      onClose();
    },
  });

  const place = placeState.status === "ready" ? placeState.place : null;
  const machineId = place?.machineId ?? null;

  const machinesRead = useUserPairedMachines();
  const machineUnavailable =
    machineId !== null &&
    machinesRead.isFetched &&
    !machinesRead.error &&
    !machinesRead.machines.some((machine) => machine.machineId === machineId);

  const unrecordedServiceIds = place?.unrecordedServiceIds ?? [];
  const needsServiceNames = unrecordedServiceIds.length > 0;
  const servicesRead = useServices(organizationId, {
    projectId,
    enabled: needsServiceNames,
  });
  const unrecordedServices = unrecordedServiceIds.flatMap((id) =>
    servicesRead.services.filter((service) => service.id === id),
  );
  // Submitting waits until every main-folder default has been named.
  const allDefaultsNamed =
    unrecordedServices.length === unrecordedServiceIds.length;

  const catalogSource = useMemo(
    () => (machineId ? { organizationId, projectId, machineId } : null),
    [organizationId, projectId, machineId],
  );
  const catalog = useRuntimeModelCatalog(catalogSource);
  const { selection, updateSelection } = useSurfaceSelection({
    surfaceId,
    catalogSource,
    resetKey: null,
  });
  const changeSelection = useCallback(
    (patch: Partial<SurfaceSelection>) => {
      updateSelection((previous) => {
        const next = { ...previous, ...patch };
        writeSurfaceSelection(surfaceId, next);
        return next;
      });
    },
    [surfaceId, updateSelection],
  );

  const handleClose = () => {
    if (!starting) {
      onClose();
    }
  };
  const handleStart = () => {
    if (!place || !selection) {
      return;
    }
    void start({ place, selection, prompt: buildPrompt(notes) });
  };

  const startDisabled =
    starting ||
    !place ||
    !selection ||
    catalog.status !== "ready" ||
    machineUnavailable ||
    !allDefaultsNamed;

  return (
    <FunctionalDialog
      open
      fullWidth
      maxWidth="sm"
      data-testid={`${testId}-dialog`}
      workTitle={t(`${copy}.title`, { count: itemCount })}
      ownerKey={ownerKey}
      onClose={handleClose}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <DialogTitle>{t(`${copy}.title`, { count: itemCount })}</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          {choices({ locked: starting || sessionPrepared })}
          {preview}
          <TextField
            fullWidth
            multiline
            minRows={3}
            maxRows={10}
            disabled={starting}
            label={t(`${copy}.notes`)}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            slotProps={{
              htmlInput: { "data-testid": `${testId}-notes` },
            }}
          />
          {placeState.status === "loading" ? (
            <Alert severity="info" data-testid={`${testId}-checking`}>
              {t(`${copy}.checking`)}
            </Alert>
          ) : null}
          {placeState.status === "unavailable" ? (
            <Alert severity="error" data-testid={`${testId}-unavailable`}>
              {t(`${copy}.unavailable`)}
            </Alert>
          ) : null}
          {machineUnavailable ? (
            <Alert severity="error" data-testid={`${testId}-machine`}>
              {t(`${copy}.machineUnavailable`)}
            </Alert>
          ) : null}
          {unrecordedServices.map((service) => (
            <Alert
              key={service.id}
              severity="info"
              data-testid={`${testId}-main-folder`}
              data-service-id={service.id}
            >
              {t(`${copy}.mainFolder`, { service: service.name })}
            </Alert>
          ))}
          {needsServiceNames && !allDefaultsNamed ? (
            <Alert
              severity={
                servicesRead.error || servicesRead.isFetched ? "error" : "info"
              }
              data-testid={`${testId}-services`}
            >
              {servicesRead.error
                ? t(`${copy}.servicesFailed`, {
                    reason: servicesRead.error.message,
                  })
                : servicesRead.isFetched
                  ? t(`${copy}.serviceMissing`)
                  : t(`${copy}.loadingServices`)}
            </Alert>
          ) : null}
          {catalogSource ? (
            // The provider of a prepared session cannot change.
            <Box
              inert={sessionPrepared || starting}
              data-testid={`${testId}-model`}
              sx={{ opacity: sessionPrepared ? 0.6 : 1 }}
            >
              <RuntimeModelSelector
                key={catalogAttempt}
                testIdPrefix={testId}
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
              data-testid={`${testId}-retry-models`}
              onClick={() => setCatalogAttempt((attempt) => attempt + 1)}
              sx={{ alignSelf: "flex-start" }}
            >
              {t(`${copy}.retryModels`)}
            </Button>
          ) : null}
          {sessionPrepared ? (
            <Typography variant="caption" color="text.secondary">
              {t(`${copy}.modelKept`)}
            </Typography>
          ) : null}
          {error ? (
            <Alert severity="error" data-testid={`${testId}-error`}>
              {error}
            </Alert>
          ) : null}
        </Stack>
      </DialogContent>
      <ModalActions>
        <Button
          data-testid={`${testId}-cancel`}
          disabled={starting}
          onClick={handleClose}
        >
          {t(`${copy}.cancel`)}
        </Button>
        <Button
          variant="contained"
          data-testid={`${testId}-submit`}
          disabled={startDisabled}
          loading={starting}
          onClick={handleStart}
        >
          {t(`${copy}.submit`)}
        </Button>
      </ModalActions>
    </FunctionalDialog>
  );
};
