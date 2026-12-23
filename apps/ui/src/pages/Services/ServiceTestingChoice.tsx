import { KEYS } from "@hey-hey/ui-common/i18n";
import { dataClient } from "@hey-hey/ui-common/clients";
import type {
  ServiceDto,
  ServiceTestingChoiceInput,
  UpdateServiceDto,
} from "@hey-hey/contracts/api";
import {
  Alert,
  Button,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useProjectAccess } from "@hey-hey/ui-common/components/ProjectAccess";

interface Props {
  organizationId: string;
  service: ServiceDto;
  onChanged: () => Promise<unknown> | void;
}

const labels = KEYS.services.testingChoice;

export function ServiceTestingChoice({
  organizationId,
  service,
  onChanged,
}: Props) {
  const { changeContent } = useProjectAccess();
  const { t } = useTranslation();
  const testing = service.config?.testing;
  const unreadable = service.unreadableConfigEntries?.includes("testing");

  const [editing, setEditing] = useState(false);
  const [choice, setChoice] =
    useState<ServiceTestingChoiceInput["choice"]>("not_wanted");
  const [reason, setReason] = useState("");
  const [scope, setScope] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const send = async (payload: UpdateServiceDto["testing"]) => {
    setSaving(true);
    setError(null);
    try {
      await dataClient.request({
        method: "PATCH",
        url: `/organizations/${organizationId}/services/${service.id}`,
        data: { testing: payload } satisfies UpdateServiceDto,
      });
      await onChanged();
      setEditing(false);
    } catch (caught) {
      const message =
        (caught as { response?: { data?: { message?: string } } })?.response
          ?.data?.message ?? String(caught);
      setError(t(labels.saveError, { message }));
    } finally {
      setSaving(false);
    }
  };

  const startEditing = () => {
    setChoice(testing?.choice ?? "not_wanted");
    setReason(testing?.reason ?? "");
    setScope(testing?.scope ?? "");
    setEditing(true);
  };

  const save = () =>
    send({
      choice,
      reason: reason.trim(),
      ...(scope.trim() ? { scope: scope.trim() } : {}),
    });

  return (
    <Stack spacing={1.5} sx={{ mt: 3 }} data-testid="service-testing-choice">
      <Typography variant="h6">{t(labels.title)}</Typography>
      {error && <Alert severity="error">{error}</Alert>}
      {unreadable && <Alert severity="warning">{t(labels.unreadable)}</Alert>}

      {!editing && testing && (
        <Stack spacing={0.5} data-testid="service-testing-choice-current">
          <Typography sx={{ fontWeight: "bold" }}>
            {t(
              testing.choice === "not_wanted"
                ? labels.notWanted
                : labels.notYet,
            )}
          </Typography>
          <Typography sx={{ whiteSpace: "pre-wrap" }}>
            {testing.reason}
          </Typography>
          {testing.scope && (
            <Typography color="text.secondary">
              {t(labels.scope, { scope: testing.scope })}
            </Typography>
          )}
          <Typography variant="body2" color="text.secondary">
            {t(labels.recorded, {
              date: new Date(testing.recordedAt).toLocaleDateString(),
              person: testing.recordedBy,
            })}
          </Typography>
        </Stack>
      )}
      {!editing && !testing && !unreadable && (
        <Typography color="text.secondary">{t(labels.none)}</Typography>
      )}

      {changeContent && !editing && (
        <Stack direction="row" spacing={1}>
          <Button size="small" variant="outlined" onClick={startEditing}>
            {t(testing ? labels.change : labels.set)}
          </Button>
          {testing && (
            <Button
              size="small"
              color="inherit"
              disabled={saving}
              onClick={() => void send(null)}
            >
              {t(labels.clear)}
            </Button>
          )}
        </Stack>
      )}

      {editing && (
        <Stack spacing={1.5} data-testid="service-testing-choice-form">
          <TextField
            select
            size="small"
            label={t(labels.choiceLabel)}
            value={choice}
            onChange={(event) =>
              setChoice(
                event.target.value as ServiceTestingChoiceInput["choice"],
              )
            }
          >
            <MenuItem value="not_wanted">{t(labels.notWanted)}</MenuItem>
            <MenuItem value="not_yet">{t(labels.notYet)}</MenuItem>
          </TextField>
          <TextField
            size="small"
            multiline
            label={t(labels.reasonLabel)}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <TextField
            size="small"
            multiline
            label={t(labels.scopeLabel)}
            value={scope}
            onChange={(event) => setScope(event.target.value)}
          />
          <Stack direction="row" spacing={1}>
            <Button
              size="small"
              variant="contained"
              disabled={saving || reason.trim().length === 0}
              onClick={() => void save()}
            >
              {t(labels.save)}
            </Button>
            <Button
              size="small"
              color="inherit"
              disabled={saving}
              onClick={() => setEditing(false)}
            >
              {t(labels.cancel)}
            </Button>
          </Stack>
        </Stack>
      )}
    </Stack>
  );
}
