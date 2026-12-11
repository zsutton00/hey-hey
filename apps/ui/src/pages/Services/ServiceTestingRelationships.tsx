import { KEYS } from "@hey-hey/ui-common/i18n";
import { WebPathService } from "@hey-hey/ui-common/services";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import {
  useServiceTestingRelationships,
  useTestingServiceOptions,
} from "./useServiceTestingRelationships";

interface Props {
  organizationId: string;
  projectId: string;
  serviceId: string;
  serviceName: string;
}

export function ServiceTestingRelationships({
  organizationId,
  projectId,
  serviceId,
  serviceName,
}: Props) {
  const { t } = useTranslation();
  const labels = KEYS.services.testing;
  const { relationships, save, remove } = useServiceTestingRelationships(
    organizationId,
    projectId,
    serviceId,
  );
  const [draft, setDraft] = useState<{
    agentEdgeId?: string;
    testerId: string;
    reasoning: string;
  } | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const {
    data: services = [],
    isLoading,
    error,
  } = useTestingServiceOptions(
    organizationId,
    projectId,
    draft !== null && !draft.agentEdgeId,
  );

  const handleClose = () => {
    setDraft(null);
    setRemovingId(null);
    save.reset();
    remove.reset();
  };
  const handleSave = () => {
    if (draft) {
      save.mutate(
        { ...draft, reasoning: draft.reasoning.trim() },
        { onSuccess: handleClose },
      );
    }
  };
  const handleRemove = () => {
    if (removingId) {
      remove.mutate(removingId, { onSuccess: handleClose });
    }
  };
  const busy = save.isPending || remove.isPending;
  const edges = relationships.data ?? [];
  const groups = [
    { label: labels.testedBy, outgoing: true },
    { label: labels.tests, outgoing: false },
  ];

  return (
    <Stack
      spacing={1.5}
      sx={{ mt: 3 }}
      data-testid="service-testing-relationships"
    >
      {relationships.isError && (
        <Alert severity="error">{t(labels.loadError)}</Alert>
      )}
      {groups.map(({ label, outgoing }) => {
        const items = edges.filter((edge) =>
          outgoing
            ? edge.sourceNodeId === serviceId
            : edge.targetNodeId === serviceId &&
              edge.sourceNodeId !== serviceId,
        );
        if (!outgoing && items.length === 0) {
          return null;
        }
        return (
          <Stack key={label} spacing={1}>
            <Typography variant="h6">{t(label)}</Typography>
            {items.map((edge) => {
              const id = outgoing ? edge.targetNodeId : edge.sourceNodeId;
              const name =
                id === serviceId
                  ? serviceName
                  : outgoing
                    ? edge.targetNodeName
                    : edge.sourceNodeName;
              return (
                <Stack
                  key={edge.id}
                  spacing={0.5}
                  data-testid="service-testing-relationship"
                >
                  {name ? (
                    <Link
                      component={RouterLink}
                      to={WebPathService.service({ projectId, serviceId: id })}
                    >
                      {name}
                    </Link>
                  ) : (
                    <Typography>{t(labels.unavailableService)}</Typography>
                  )}
                  <Typography sx={{ whiteSpace: "pre-wrap" }}>
                    {edge.reasoning}
                  </Typography>
                  <Stack direction="row" spacing={1}>
                    <Button
                      size="small"
                      data-testid="edit-testing-relationship"
                      onClick={() =>
                        setDraft({
                          agentEdgeId: edge.id,
                          testerId: edge.targetNodeId,
                          reasoning: edge.reasoning,
                        })
                      }
                    >
                      {t(labels.edit)}
                    </Button>
                    <Button
                      size="small"
                      data-testid="remove-testing-relationship"
                      onClick={() => setRemovingId(edge.id)}
                    >
                      {t(labels.remove)}
                    </Button>
                  </Stack>
                </Stack>
              );
            })}
          </Stack>
        );
      })}
      <Button
        sx={{ alignSelf: "start" }}
        data-testid="add-testing-service"
        onClick={() => setDraft({ testerId: "", reasoning: "" })}
      >
        {t(labels.add)}
      </Button>
      <Dialog
        open={draft !== null || removingId !== null}
        onClose={busy ? undefined : handleClose}
        fullWidth
      >
        <DialogTitle>
          {t(
            removingId
              ? labels.confirmRemove
              : draft?.agentEdgeId
                ? labels.edit
                : labels.add,
          )}
        </DialogTitle>
        <DialogContent>
          {(save.isError || remove.isError) && (
            <Alert severity="error">{t(labels.saveError)}</Alert>
          )}
          {draft && (
            <Stack spacing={2} sx={{ pt: 1 }}>
              {!draft.agentEdgeId && (
                <>
                  {error && (
                    <Alert severity="error">{t(labels.loadError)}</Alert>
                  )}
                  <TextField
                    select
                    label={t(labels.testingService)}
                    value={draft.testerId}
                    disabled={busy || isLoading}
                    onChange={(event) =>
                      setDraft({ ...draft, testerId: event.target.value })
                    }
                    data-testid="testing-service-picker"
                  >
                    <MenuItem value={serviceId}>{serviceName}</MenuItem>
                    {services
                      .filter(
                        (service) =>
                          service.id !== serviceId &&
                          service.status !== "ARCHIVED",
                      )
                      .map((service) => (
                        <MenuItem key={service.id} value={service.id}>
                          {service.name}
                        </MenuItem>
                      ))}
                  </TextField>
                </>
              )}
              <TextField
                label={t(labels.description)}
                value={draft.reasoning}
                disabled={busy}
                multiline
                minRows={2}
                onChange={(event) =>
                  setDraft({ ...draft, reasoning: event.target.value })
                }
                data-testid="testing-relationship-description"
              />
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button
            onClick={handleClose}
            disabled={busy}
            data-testid="cancel-testing-relationship"
          >
            {t(labels.cancel)}
          </Button>
          {draft && (
            <Button
              onClick={handleSave}
              disabled={busy || !draft.testerId || !draft.reasoning.trim()}
              data-testid="save-testing-relationship"
            >
              {t(labels.save)}
            </Button>
          )}
          {removingId && (
            <Button
              onClick={handleRemove}
              disabled={busy}
              color="error"
              data-testid="confirm-remove-testing-relationship"
            >
              {t(labels.remove)}
            </Button>
          )}
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
