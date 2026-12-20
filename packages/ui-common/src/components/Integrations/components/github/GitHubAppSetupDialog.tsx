import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  CircularProgress,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
} from "@mui/material";
import { useTranslation } from "react-i18next";
import { KEYS } from "../../../../i18n/keys";
import { apiClient } from "../../../../clients";
import type { GitHubAppSetupState } from "../../../../api";
import { extractErrorMessage } from "../../../../utils/errorUtils";
import { FunctionalDialog as Dialog } from "../../../Modals/FunctionalDialog";
import { GitHubRepositorySelector } from "./GitHubRepositorySelector";
import { useStartGitHubAppSetup } from "./useStartGitHubAppSetup";

/** The API's limit on one connection. */
const MAX_REPOSITORIES = 500;

export interface GitHubAppSetupDialogProps {
  organizationId: string;
  projectId: string;
  /** The `githubSetup` value GitHub's return added to the page address. */
  setup: string;
  onClose: () => void;
  onConnected: () => void;
}

/** What the user sees on returning from GitHub: choose repositories, wait, or retry. */
export const GitHubAppSetupDialog: React.FC<GitHubAppSetupDialogProps> = ({
  organizationId,
  projectId,
  setup,
  onClose,
  onConnected,
}) => {
  const { t } = useTranslation();
  const failed = setup === "failed";
  const [state, setState] = useState<GitHubAppSetupState | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restart = useStartGitHubAppSetup(organizationId, projectId);

  const load = useCallback(
    async (installationId?: number) => {
      setIsBusy(true);
      setError(null);

      try {
        const response = await apiClient.getGitHubAppSetup({
          organizationId,
          projectId,
          attemptId: setup,
          installationId,
        });
        setState(response.data.data!);
        setSelected(new Set());
      } catch (err: unknown) {
        setError(extractErrorMessage(err) ?? String(err));
      } finally {
        setIsBusy(false);
      }
    },
    [organizationId, projectId, setup],
  );

  useEffect(() => {
    if (!failed) {
      void load();
    }
  }, [failed, load]);

  const toggle = (repositoryId: number) => {
    const next = new Set(selected);
    if (!next.delete(repositoryId)) {
      next.add(repositoryId);
    }
    setSelected(next);
  };

  const connect = async () => {
    setIsBusy(true);
    setError(null);

    try {
      await apiClient.completeGitHubAppSetup({
        organizationId,
        projectId,
        attemptId: setup,
        completeGitHubAppSetupDto: {
          installationId: state!.selectedInstallationId!,
          repositoryIds: [...selected],
        },
      });
      onConnected();
    } catch (err: unknown) {
      setError(extractErrorMessage(err) ?? String(err));
      setIsBusy(false);
    }
  };

  const isPending = state?.status === "pending_owner_approval";
  const isChoosing = state?.status === "choose_repositories";
  const isOverLimit = selected.size > MAX_REPOSITORIES;
  const needsRestart = failed || Boolean(error && !state);

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>
        {t(KEYS.integrations.github.chooseRepositories)}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {failed && (
            <Alert severity="error">
              {t(KEYS.integrations.github.setupFailed)}
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}
          {restart.error && <Alert severity="error">{restart.error}</Alert>}
          {isBusy && <CircularProgress sx={{ alignSelf: "center" }} />}

          {isPending && (
            <Alert severity="info">
              {state.pendingOrganization
                ? t(KEYS.integrations.github.pendingApproval, {
                    organization: state.pendingOrganization,
                  })
                : t(KEYS.integrations.github.pendingApprovalUnnamed)}
            </Alert>
          )}

          {isChoosing && (
            <>
              {state.installations.length > 0 && (
                <TextField
                  select
                  size="small"
                  label={t(KEYS.integrations.github.installation)}
                  value={state.selectedInstallationId ?? ""}
                  onChange={(event) => void load(Number(event.target.value))}
                >
                  {state.installations.map(({ id, accountLogin }) => (
                    <MenuItem key={id} value={id}>
                      {accountLogin}
                    </MenuItem>
                  ))}
                </TextField>
              )}
              {isOverLimit && (
                <Alert severity="warning">
                  {t(KEYS.integrations.github.repositoryLimit, {
                    limit: MAX_REPOSITORIES,
                  })}
                </Alert>
              )}
              <GitHubRepositorySelector
                repositories={state.repositories}
                selected={selected}
                onToggle={toggle}
              />
              <Button href={state.installUrl} sx={{ alignSelf: "flex-start" }}>
                {t(KEYS.integrations.github.installElsewhere)}
              </Button>
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t(KEYS.common.cancel)}</Button>
        {needsRestart && (
          <Button
            variant="contained"
            onClick={restart.start}
            disabled={restart.isStarting}
          >
            {t(KEYS.integrations.github.connectAgain)}
          </Button>
        )}
        {isPending && (
          <Button variant="contained" onClick={() => void load()}>
            {t(KEYS.integrations.github.checkAgain)}
          </Button>
        )}
        {isChoosing && (
          <Button
            variant="contained"
            onClick={connect}
            disabled={isBusy || selected.size === 0 || isOverLimit}
          >
            {t(KEYS.integrations.github.connectRepositories)}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
};
