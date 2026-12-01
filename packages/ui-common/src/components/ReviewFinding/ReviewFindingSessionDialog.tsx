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
import type { ReviewFindingOpeningRequest } from "../../contexts/types/persistentModalRequest";
import { useServices } from "../../data/hooks/useServices";
import { useUserPairedMachines } from "../../data/hooks/useUserPairedMachines";
import { RuntimeModelSelector } from "../AgentSession/RuntimeModelSelector";
import {
  REVIEW_FINDING_SURFACE_ID,
  writeSurfaceSelection,
  type SurfaceSelection,
} from "../AgentSession/surfaceSelectionMemory";
import { useRuntimeModelCatalog } from "../AgentSession/useRuntimeModelCatalog";
import { useSurfaceSelection } from "../AgentSession/useSurfaceSelection";
import { FunctionalDialog } from "../Modals/FunctionalDialog";
import { ModalActions } from "../Modals/ModalActions";
import { MarkdownRenderer } from "../shared/MarkdownRenderer";
import { resolveReviewedSessionPlaces } from "./reviewedSessionPlaces";
import { useReviewFindingStart } from "./useReviewFindingStart";
import { useReviewedSession } from "./useReviewedSession";

const TEST_ID = "review-finding-session";

/**
 * Confirms one finding before a Quick session starts on it. The person adds
 * notes and picks the model; where the session works is the reviewed session's.
 * Opening and closing it create nothing.
 */
export const ReviewFindingSessionDialog: React.FC<{
  request: ReviewFindingOpeningRequest;
  onClose: () => void;
}> = ({ request, onClose }) => {
  const { organizationId, projectId, agentSessionId } = request;
  const { t } = useTranslation();
  const [notes, setNotes] = useState("");
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const { start, starting, error, sessionPrepared } = useReviewFindingStart(
    request,
    onClose,
  );

  const reviewed = useReviewedSession({
    organizationId,
    projectId,
    agentSessionId,
  });
  const ready = reviewed.status === "ready" ? reviewed : null;
  const machineId = ready?.machineId ?? null;

  const machinesRead = useUserPairedMachines();
  const machineUnavailable =
    machineId !== null &&
    machinesRead.isFetched &&
    !machinesRead.error &&
    !machinesRead.machines.some((machine) => machine.machineId === machineId);

  const unrecordedServiceIds = useMemo(
    () =>
      ready
        ? resolveReviewedSessionPlaces(ready.session).unrecordedServiceIds
        : [],
    [ready],
  );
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
    surfaceId: REVIEW_FINDING_SURFACE_ID,
    catalogSource,
    resetKey: null,
  });
  const changeSelection = useCallback(
    (patch: Partial<SurfaceSelection>) => {
      updateSelection((previous) => {
        const next = { ...previous, ...patch };
        writeSurfaceSelection(REVIEW_FINDING_SURFACE_ID, next);
        return next;
      });
    },
    [updateSelection],
  );

  const handleClose = () => {
    if (!starting) {
      onClose();
    }
  };
  const handleStart = () => {
    if (!ready || !selection) {
      return;
    }
    void start({
      machineId: ready.machineId,
      taskName: ready.taskName,
      unrecordedServiceIds,
      selection,
      notes,
    });
  };

  const startDisabled =
    starting ||
    !ready ||
    !selection ||
    catalog.status !== "ready" ||
    machineUnavailable ||
    !allDefaultsNamed;

  return (
    <FunctionalDialog
      open
      fullWidth
      maxWidth="sm"
      data-testid={`${TEST_ID}-dialog`}
      workTitle={t("reviewFinding.title")}
      ownerKey={`review-finding:${request.reportId}:${request.findingPosition}`}
      onClose={handleClose}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <DialogTitle>{t("reviewFinding.title")}</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Box
            data-testid={`${TEST_ID}-finding`}
            sx={{
              p: 1.5,
              border: 1,
              borderColor: "divider",
              borderRadius: 1,
              bgcolor: "action.hover",
              maxHeight: 320,
              overflowY: "auto",
            }}
          >
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block", mb: 0.5, fontWeight: 600 }}
            >
              {t("reviewFinding.finding")}
            </Typography>
            <MarkdownRenderer
              allowMentionEscapes
              mentionMode="minimal"
              sx={{
                fontSize: "0.875rem",
                // The finding's title reads as a title, not a page heading.
                "& h3": {
                  fontSize: "1rem",
                  fontWeight: 600,
                  borderBottom: "none",
                  mt: 0,
                  pb: 0,
                },
              }}
            >
              {request.findingMarkdown}
            </MarkdownRenderer>
          </Box>
          <TextField
            fullWidth
            multiline
            minRows={3}
            maxRows={10}
            disabled={starting}
            label={t("reviewFinding.notes")}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            slotProps={{
              htmlInput: { "data-testid": `${TEST_ID}-notes` },
            }}
          />
          {reviewed.status === "loading" ? (
            <Alert severity="info" data-testid={`${TEST_ID}-checking`}>
              {t("reviewFinding.checking")}
            </Alert>
          ) : null}
          {reviewed.status === "unavailable" ? (
            <Alert severity="error" data-testid={`${TEST_ID}-unavailable`}>
              {t("reviewFinding.unavailable")}
            </Alert>
          ) : null}
          {machineUnavailable ? (
            <Alert severity="error" data-testid={`${TEST_ID}-machine`}>
              {t("reviewFinding.machineUnavailable")}
            </Alert>
          ) : null}
          {unrecordedServices.map((service) => (
            <Alert
              key={service.id}
              severity="info"
              data-testid={`${TEST_ID}-main-folder`}
              data-service-id={service.id}
            >
              {t("reviewFinding.mainFolder", { service: service.name })}
            </Alert>
          ))}
          {needsServiceNames && !allDefaultsNamed ? (
            <Alert
              severity={
                servicesRead.error || servicesRead.isFetched ? "error" : "info"
              }
              data-testid={`${TEST_ID}-services`}
            >
              {servicesRead.error
                ? t("reviewFinding.servicesFailed", {
                    reason: servicesRead.error.message,
                  })
                : servicesRead.isFetched
                  ? t("reviewFinding.serviceMissing")
                  : t("reviewFinding.loadingServices")}
            </Alert>
          ) : null}
          {catalogSource ? (
            // The provider of a prepared session cannot change.
            <Box
              inert={sessionPrepared || starting}
              data-testid={`${TEST_ID}-model`}
              sx={{ opacity: sessionPrepared ? 0.6 : 1 }}
            >
              <RuntimeModelSelector
                key={catalogAttempt}
                testIdPrefix={TEST_ID}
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
              data-testid={`${TEST_ID}-retry-models`}
              onClick={() => setCatalogAttempt((attempt) => attempt + 1)}
              sx={{ alignSelf: "flex-start" }}
            >
              {t("reviewFinding.retryModels")}
            </Button>
          ) : null}
          {sessionPrepared ? (
            <Typography variant="caption" color="text.secondary">
              {t("reviewFinding.modelKept")}
            </Typography>
          ) : null}
          {error ? (
            <Alert severity="error" data-testid={`${TEST_ID}-error`}>
              {error}
            </Alert>
          ) : null}
        </Stack>
      </DialogContent>
      <ModalActions>
        <Button
          data-testid={`${TEST_ID}-cancel`}
          disabled={starting}
          onClick={handleClose}
        >
          {t("reviewFinding.cancel")}
        </Button>
        <Button
          variant="contained"
          data-testid={`${TEST_ID}-submit`}
          disabled={startDisabled}
          loading={starting}
          onClick={handleStart}
        >
          {t("reviewFinding.submit")}
        </Button>
      </ModalActions>
    </FunctionalDialog>
  );
};
