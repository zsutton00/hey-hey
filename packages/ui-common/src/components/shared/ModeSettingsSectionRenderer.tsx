import {
  Alert,
  Autocomplete,
  Checkbox,
  FormControlLabel,
  FormGroup,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import React, { useMemo } from "react";
import { useWorkItemTypes } from "../../data/hooks/useWorkItemTypes";
import {
  isModeUnreachableFromFeatures,
  MODE_PLACES,
  readModeProjectAssistantSetting,
  resolveModeAvailableIn,
  serializeModeSettings,
  type ModePlace,
} from "./modeFilesSection";

export interface ModeSettingsSectionRendererProps {
  content: unknown;
  /** Prior value, shown alongside `content` when a proposal changes it. */
  previousContent?: unknown;
  /** When provided the setting is editable and emits canonical section JSON. */
  onChange?: (content: string) => void;
  disabled?: boolean;
  /** Project scope for listing active effective types while editing. */
  organizationId?: string;
  projectId?: string;
}

const label = (enabled: boolean): string => (enabled ? "On" : "Off");

const LEGACY_ELIGIBILITY_LABEL = "Default for all modes";

const eligibleLabel = (keys: readonly string[] | null): string =>
  keys === null ? LEGACY_ELIGIBILITY_LABEL : keys.join(", ");

const PLACE_LABELS: Record<ModePlace, string> = {
  coding_session: "Coding sessions",
  discuss: "Discuss",
};

const availableInLabel = (places: readonly ModePlace[] | null): string =>
  resolveModeAvailableIn(places)
    .map((place) => PLACE_LABELS[place])
    .join(", ");

/**
 * Renders the registry-owned MODE settings section as typed controls rather
 * than generic JSON. Fails closed when the stored value is not the supported
 * schema so an invalid value is never silently shown as a choice.
 */
export const ModeSettingsSectionRenderer: React.FC<
  ModeSettingsSectionRendererProps
> = ({
  content,
  previousContent,
  onChange,
  disabled = false,
  organizationId,
  projectId,
}) => {
  const setting = useMemo(
    () => readModeProjectAssistantSetting(content),
    [content],
  );
  const previous = useMemo(
    () =>
      previousContent === undefined
        ? undefined
        : readModeProjectAssistantSetting(previousContent),
    [previousContent],
  );
  const { workItemTypes } = useWorkItemTypes(organizationId, {
    projectId,
    enabled: Boolean(onChange),
  });
  const typeOptions = useMemo(
    () =>
      workItemTypes
        .filter((type) => type.status === "ACTIVE")
        .map((type) => type.definition.key)
        .sort(),
    [workItemTypes],
  );

  if (setting.status === "invalid") {
    return (
      <Alert severity="warning" data-testid="mode-settings-section-unavailable">
        MODE settings are unavailable because the stored settings value is
        invalid.
      </Alert>
    );
  }

  if (previous?.status === "invalid") {
    return (
      <Alert severity="error" data-testid="mode-settings-current-unavailable">
        Current MODE settings could not be read. Approval is unavailable until
        the complete comparison can be shown.
      </Alert>
    );
  }

  const changedFrom =
    previous?.status === "valid" && previous.enabled !== setting.enabled
      ? label(previous.enabled)
      : undefined;
  const eligibleChangedFrom =
    previous?.status === "valid" &&
    eligibleLabel(previous.eligibleWorkItemTypeKeys) !==
      eligibleLabel(setting.eligibleWorkItemTypeKeys)
      ? eligibleLabel(previous.eligibleWorkItemTypeKeys)
      : undefined;
  const availableInChangedFrom =
    previous?.status === "valid" &&
    availableInLabel(previous.availableIn) !==
      availableInLabel(setting.availableIn)
      ? availableInLabel(previous.availableIn)
      : undefined;
  const places = resolveModeAvailableIn(setting.availableIn);
  const togglePlace = (place: ModePlace, checked: boolean): void => {
    const next = checked
      ? [...places, place]
      : places.filter((candidate) => candidate !== place);
    // At least one place is required; the last one cannot be cleared.
    if (next.length === 0) return;
    onChange?.(serializeModeSettings({ ...setting, availableIn: next }));
  };

  return (
    <Paper
      variant="outlined"
      data-testid="mode-settings-section-renderer"
      sx={{ px: 2, py: 1.5 }}
    >
      <Stack spacing={1.5}>
        <Stack spacing={0.5}>
          {onChange ? (
            <FormControlLabel
              control={
                <Switch
                  checked={setting.enabled}
                  disabled={disabled}
                  onChange={(event) =>
                    onChange(
                      serializeModeSettings({
                        ...setting,
                        enabled: event.target.checked,
                      }),
                    )
                  }
                  slotProps={{
                    input: { "aria-label": "Run Project Assistant" },
                  }}
                  data-testid="mode-settings-project-assistant-toggle"
                />
              }
              label={`Project Assistant: ${label(setting.enabled)}`}
            />
          ) : (
            <Typography
              variant="body2"
              data-testid="mode-settings-project-assistant"
              data-enabled={String(setting.enabled)}
            >
              Project Assistant: {changedFrom ? `${changedFrom} → ` : ""}
              <strong>{label(setting.enabled)}</strong>
            </Typography>
          )}
          <Typography variant="caption" color="text.secondary">
            Runs before the first turn of sessions launched with this mode.
            Sessions already launched keep the value they started with.
          </Typography>
        </Stack>
        <Stack spacing={0.5}>
          {onChange ? (
            <Autocomplete
              multiple
              size="small"
              disabled={disabled}
              options={Array.from(
                new Set([
                  ...typeOptions,
                  ...(setting.eligibleWorkItemTypeKeys ?? []),
                ]),
              ).sort()}
              value={setting.eligibleWorkItemTypeKeys ?? []}
              onChange={(_event, keys) =>
                onChange(
                  serializeModeSettings({
                    ...setting,
                    eligibleWorkItemTypeKeys: keys,
                  }),
                )
              }
              renderInput={(params) => (
                <TextField
                  {...params}
                  label="Eligible work-item types"
                  placeholder={
                    setting.eligibleWorkItemTypeKeys === null
                      ? LEGACY_ELIGIBILITY_LABEL
                      : undefined
                  }
                />
              )}
              data-testid="mode-settings-eligible-types-select"
            />
          ) : (
            <Typography
              variant="body2"
              data-testid="mode-settings-eligible-types"
            >
              Eligible work-item types:{" "}
              {eligibleChangedFrom ? `${eligibleChangedFrom} → ` : ""}
              <strong>{eligibleLabel(setting.eligibleWorkItemTypeKeys)}</strong>
            </Typography>
          )}
          <Typography variant="caption" color="text.secondary">
            Work items this mode can launch on, further limited by the Features
            it depends on. Leave empty to keep the default shared by all modes.
          </Typography>
        </Stack>
        <Stack spacing={0.5}>
          {onChange ? (
            <FormGroup row data-testid="mode-settings-available-in-select">
              <Typography variant="body2" sx={{ alignSelf: "center", mr: 2 }}>
                Available in
              </Typography>
              {MODE_PLACES.map((place) => (
                <FormControlLabel
                  key={place}
                  control={
                    <Checkbox
                      size="small"
                      checked={places.includes(place)}
                      disabled={
                        disabled ||
                        (places.length === 1 && places.includes(place))
                      }
                      onChange={(event) =>
                        togglePlace(place, event.target.checked)
                      }
                    />
                  }
                  label={PLACE_LABELS[place]}
                />
              ))}
            </FormGroup>
          ) : (
            <Typography
              variant="body2"
              data-testid="mode-settings-available-in"
            >
              Available in:{" "}
              {availableInChangedFrom ? `${availableInChangedFrom} → ` : ""}
              <strong>{availableInLabel(setting.availableIn)}</strong>
            </Typography>
          )}
          <Typography variant="caption" color="text.secondary">
            Where this mode can be started: coding-session setup, the Discuss
            dialog as a normal conversation, or both.
          </Typography>
          {isModeUnreachableFromFeatures(setting) && (
            <Alert
              severity="warning"
              data-testid="mode-settings-feature-unreachable"
            >
              This mode applies to Features, but coding sessions can&apos;t be
              started from a Feature. Make it available in Discuss to start it
              from a Feature.
            </Alert>
          )}
        </Stack>
      </Stack>
    </Paper>
  );
};
