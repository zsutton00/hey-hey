import { FunctionalDialog as Dialog } from "../Modals/FunctionalDialog";
import { useMemo } from "react";
import {
  Alert,
  Box,
  Button,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from "@mui/material";
import type {
  ProposalResponseDto,
  ProposalAgentFixRequest,
  ProposalItemMergeItem,
} from "../../api";
import { useUserIdentity } from "../../hooks";
import { resolveAgentBridgeRecoveryState } from "../AgentSession/agentBridgeRecoveryState";
import { RuntimeModelSelector } from "../AgentSession/RuntimeModelSelector";
import { useMachineResolution } from "../AgentSession/runtime/coding/useMachineResolution";
import {
  PROPOSAL_AGENT_FIX_SURFACE_ID,
  writeSurfaceSelection,
} from "../AgentSession/surfaceSelectionMemory";
import { useSurfaceSelection } from "../AgentSession/useSurfaceSelection";
import { ProjectReportMachineSection } from "../ProjectReports/ProjectReportLaunchStatus";
import { useProposalAgentFixLaunch } from "./useProposalAgentFixLaunch";

/**
 * Warns that working with an agent starts an agent session, collects where and with which
 * model it runs, launches it and returns the recorded session to the conflict surface. A failed
 * launch stays here with its error and a Retry. Confirming never applies
 * anything. Mounted only while open, so proposal cards look up no machines.
 * With an item, the agent merges only that item and returns it to the unsaved editor.
 */
export function AgentFixConfirmDialog({
  proposal,
  item,
  onClose,
  onStarted,
}: {
  proposal: ProposalResponseDto;
  item?: ProposalItemMergeItem;
  onClose: () => void;
  onStarted: (request: ProposalAgentFixRequest) => void;
}) {
  const projectId = proposal.projectId;
  const { launch, isPending, error } = useProposalAgentFixLaunch();
  const organizationId = useUserIdentity()?.currentOrgId ?? "";
  const { machines, isReady, mode, selectedMachine, setSelectedMachineId } =
    useMachineResolution(null);
  const machineId = selectedMachine?.machineId ?? null;
  const recoveryState = useMemo(
    () =>
      resolveAgentBridgeRecoveryState({
        type: "inventory",
        isLoading: !isReady,
        machines,
        selectedMachineId: machineId,
      }),
    [isReady, machines, machineId],
  );
  const catalogSource = useMemo(
    () => (machineId ? { organizationId, projectId, machineId } : null),
    [machineId, organizationId, projectId],
  );
  const { selection, updateSelection } = useSurfaceSelection({
    surfaceId: PROPOSAL_AGENT_FIX_SURFACE_ID,
    catalogSource,
    resetKey: null,
  });
  const edit = (patch: Partial<NonNullable<typeof selection>>) =>
    updateSelection((current) => ({ ...current, ...patch }));
  const canStart = !isPending && !!machineId && !!selection?.reasoningEffort;
  const handleConfirm = async () => {
    if (!machineId || !selection?.reasoningEffort) return;
    writeSurfaceSelection(PROPOSAL_AGENT_FIX_SURFACE_ID, selection);
    const request = await launch(
      proposal,
      {
        machineId,
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
        fastMode: selection.fastMode,
      },
      item,
    );
    if (!request) return;
    onStarted(request);
    onClose();
  };
  return (
    <Dialog
      open
      onClose={isPending ? undefined : onClose}
      maxWidth="sm"
      fullWidth
      data-testid="proposal-agent-fix-confirm"
    >
      <DialogTitle>
        {item
          ? `Ask an agent to merge ${item.label}?`
          : "Start an agent session?"}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography variant="body2">
            {item
              ? "This starts an agent session on your machine. The agent merges the current version and the proposal for this item, asks you about real conflicts, and sends its merge back here as the Merged version. Nothing is saved until you choose Update proposal."
              : "Working with an agent starts an agent session on your machine. The agent prepares a reconciled result, asks you about real conflicts, and never applies it on its own. You review the result before anything changes."}
          </Typography>
          <RuntimeModelSelector
            testIdPrefix="proposal-agent-fix"
            catalogSource={catalogSource}
            provider={selection?.provider ?? null}
            model={selection?.model ?? null}
            reasoningEffort={selection?.reasoningEffort ?? null}
            fastMode={selection?.fastMode ?? false}
            disabled={isPending}
            onProviderChange={(provider) => edit({ provider })}
            onModelChange={(model) => edit({ model })}
            onReasoningEffortChange={(reasoningEffort) =>
              edit({ reasoningEffort })
            }
            onFastModeChange={(fastMode) => edit({ fastMode })}
          />
          <Box>
            <Typography variant="subtitle2" component="h4" sx={{ mb: 1 }}>
              Runs on
            </Typography>
            <ProjectReportMachineSection
              isReady={isReady}
              mode={mode}
              machines={machines}
              selectedMachine={selectedMachine}
              recoveryState={recoveryState}
              disabled={isPending}
              onSelectMachine={setSelectedMachineId}
            />
          </Box>
          {error ? (
            <Alert severity="error" data-testid="proposal-agent-fix-error">
              {error}
            </Alert>
          ) : null}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={isPending}>
          Cancel
        </Button>
        <Button
          variant="contained"
          data-testid="proposal-agent-fix-start"
          disabled={!canStart}
          onClick={() => void handleConfirm()}
        >
          {error ? "Retry" : "Start agent session"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
