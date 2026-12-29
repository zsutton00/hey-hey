import type { TaskResponseDto } from "../../api/api";
import { Button, Stack, Typography } from "@mui/material";
import { useState } from "react";
import {
  ValidationLaunchContextScopeEnum,
  WorkStatus,
  type AgentSessionDto,
} from "../../api";
import { useActionsCapsule } from "../ActionsCapsule";
import { StartValidationDialog } from "./StartValidationDialog";

interface CompleteSessionPanelProps {
  taskId: string;
  currentStatus: TaskResponseDto["status"];
  onUpdateStatus: (
    taskId: string,
    update: { status: TaskResponseDto["status"] },
  ) => Promise<void>;
  onCompleteSessionOnly?: () => Promise<void>;
  onPanelComplete?: () => Promise<void> | void;
  onValidationSessionCreated?: (session: AgentSessionDto) => void;
  organizationId?: string;
  projectId?: string;
}

type PanelView = "status" | "validation-offer";

export const CompleteSessionPanel = ({
  taskId,
  currentStatus,
  onUpdateStatus,
  onCompleteSessionOnly,
  onPanelComplete,
  onValidationSessionCreated,
  organizationId,
  projectId,
}: CompleteSessionPanelProps) => {
  const { collapseAction } = useActionsCapsule();
  const [updating, setUpdating] = useState<
    TaskResponseDto["status"] | "session-only" | null
  >(null);
  const [view, setView] = useState<PanelView>("status");

  const [startingValidation, setStartingValidation] = useState(false);

  const canOfferValidation = Boolean(organizationId && projectId);
  const isVerifying = currentStatus === WorkStatus.Verifying;

  const finishAndCollapse = async () => {
    await onPanelComplete?.();
    collapseAction();
  };

  const handleSetStatus = async (status: TaskResponseDto["status"]) => {
    setUpdating(status);
    try {
      await onUpdateStatus(taskId, { status });
      if (status === WorkStatus.Verifying && canOfferValidation) {
        setView("validation-offer");
      } else {
        await finishAndCollapse();
      }
    } finally {
      setUpdating(null);
    }
  };

  const handleCompleteSessionOnly = async () => {
    setUpdating("session-only");
    try {
      await onCompleteSessionOnly?.();
      collapseAction();
    } finally {
      setUpdating(null);
    }
  };

  const handleValidationStarted = async (session: AgentSessionDto) => {
    onValidationSessionCreated?.(session);
    await finishAndCollapse();
  };

  const isDisabled = updating !== null;

  if (view === "validation-offer") {
    return (
      <Stack spacing={2} sx={{ p: 2 }}>
        <Typography variant="subtitle2">Start validation?</Typography>
        <Typography variant="body2" color="text.secondary">
          The task is now verifying. Launch a validation session to review the
          work.
        </Typography>
        <Stack direction="row" spacing={1}>
          <Button
            variant="contained"
            size="small"
            onClick={() => setStartingValidation(true)}
            data-testid="complete-session-start-validation"
          >
            Start validation
          </Button>
          <Button
            variant="text"
            size="small"
            onClick={() => void finishAndCollapse()}
            data-testid="complete-session-validation-done"
          >
            Done
          </Button>
        </Stack>
        {startingValidation && organizationId && projectId ? (
          <StartValidationDialog
            organizationId={organizationId}
            projectId={projectId}
            target={{
              scope: ValidationLaunchContextScopeEnum.Task,
              entityId: taskId,
              taskId,
            }}
            preferredMachineId={null}
            session={null}
            onStarted={(session) => void handleValidationStarted(session)}
            onClose={() => setStartingValidation(false)}
          />
        ) : null}
      </Stack>
    );
  }

  return (
    <Stack spacing={2} sx={{ p: 2 }}>
      <Typography variant="subtitle2">Update task status</Typography>
      <Stack direction="row" spacing={1}>
        {onCompleteSessionOnly && (
          <Button
            variant="outlined"
            size="small"
            disabled={isDisabled}
            onClick={() => void handleCompleteSessionOnly()}
            data-testid="complete-session-only"
          >
            {updating === "session-only"
              ? "Completing..."
              : "Coding Session Only"}
          </Button>
        )}
        {!isVerifying ? (
          <Button
            variant="outlined"
            size="small"
            disabled={isDisabled}
            onClick={() => void handleSetStatus(WorkStatus.Verifying)}
            data-testid="complete-session-set-verifying"
          >
            {updating === WorkStatus.Verifying
              ? "Setting..."
              : "Set Task Verifying"}
          </Button>
        ) : null}
        <Button
          variant="contained"
          size="small"
          disabled={isDisabled}
          onClick={() => void handleSetStatus(WorkStatus.Completed)}
          data-testid="complete-session-set-completed"
        >
          {updating === WorkStatus.Completed
            ? "Completing..."
            : "Set Task Complete"}
        </Button>
        <Button
          variant="text"
          size="small"
          disabled={isDisabled}
          onClick={() => collapseAction()}
          data-testid="complete-session-cancel"
        >
          Cancel
        </Button>
      </Stack>
    </Stack>
  );
};
