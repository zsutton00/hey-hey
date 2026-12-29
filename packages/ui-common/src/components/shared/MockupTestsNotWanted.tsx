import { Alert, Button, Stack, Typography } from "@mui/material";
import { useState } from "react";
import { UpdateTaskResultStatus, type TaskResponseDto } from "../../api";
import { unifiedApiClient } from "../../clients/serviceClients";
import { getErrorMessage } from "../../utils/errorUtils";
import { log } from "../../utils/logger";
import { useProjectAccess } from "../ProjectAccess";
import { RequirementTestsNotWanted } from "./RequirementTestsNotWanted";

type UndoState = "idle" | "saving" | "undone" | "waiting-approval";

/**
 * On a Mockup's page: who chose that it doesn't want Tests, when and why, with Undo for people
 * who can change content. Shows nothing when there is no choice.
 */
export function MockupTestsNotWanted({
  organizationId,
  projectId,
  mockup,
}: {
  organizationId: string;
  projectId: string;
  mockup: Pick<TaskResponseDto, "id" | "testsNotWanted">;
}) {
  const { changeContent } = useProjectAccess();
  const [state, setState] = useState<UndoState>("idle");
  const [error, setError] = useState<string>();
  const choice = mockup.testsNotWanted;

  if (!choice || state === "undone") {
    return null;
  }

  async function undo() {
    setState("saving");
    setError(undefined);
    try {
      const response = await unifiedApiClient.updateTask({
        organizationId,
        projectId,
        taskId: mockup.id,
        updateTaskDto: { testsNotWanted: null },
      });
      const pending =
        response.data.data?.status === UpdateTaskResultStatus.Pending;
      setState(pending ? "waiting-approval" : "undone");
    } catch (cause) {
      const message = getErrorMessage(cause, "The choice was not undone.");
      log.error("ui", "Undoing Not wanted failed", {
        code: "MOCKUP_TESTS_NOT_WANTED_UNDO_FAILED",
        mockupId: mockup.id,
        error: message,
      });
      setError(message);
      setState("idle");
    }
  }

  return (
    <Stack spacing={0.5} sx={{ mb: 2 }} data-testid="mockup-tests-not-wanted">
      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        useFlexGap
        sx={{ flexWrap: "wrap" }}
      >
        <RequirementTestsNotWanted choice={choice} />
        {state === "waiting-approval" ? (
          <Typography variant="caption" color="text.secondary">
            Undo is waiting for approval.
          </Typography>
        ) : (
          changeContent && (
            <Button
              size="small"
              data-testid="mockup-tests-not-wanted-undo"
              disabled={state === "saving"}
              onClick={() => void undo()}
            >
              Undo
            </Button>
          )
        )}
      </Stack>
      {error ? <Alert severity="error">{error}</Alert> : null}
    </Stack>
  );
}
