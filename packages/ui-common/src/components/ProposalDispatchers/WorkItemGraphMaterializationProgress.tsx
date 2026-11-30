import { Alert, LinearProgress, Stack, Typography } from "@mui/material";
import type { FC } from "react";
import {
  WorkItemChangeSetMaterializationState,
  WorkItemChangeSetOperationProgressStatusEnum,
  type WorkItemChangeSetMaterializationProgress as MaterializationProgress,
} from "../../api";
import { ProposalFailureDiagnostic } from "./ProposalFailureDiagnostic";

export interface WorkItemGraphMaterializationProgressProps {
  progress: MaterializationProgress;
}

export const WorkItemGraphMaterializationProgress: FC<
  WorkItemGraphMaterializationProgressProps
> = ({ progress }) => {
  if (progress.state === WorkItemChangeSetMaterializationState.Published) {
    return null;
  }

  const failed =
    progress.state === WorkItemChangeSetMaterializationState.RecoverableFailure;
  const error =
    progress.lastError ??
    progress.operations.find((operation) => operation.lastError)?.lastError;
  const completed = progress.operations.filter(
    (operation) =>
      operation.status ===
      WorkItemChangeSetOperationProgressStatusEnum.Completed,
  ).length;
  const total = progress.operations.length;

  return (
    <Stack
      spacing={1.5}
      data-testid="work-item-graph-materialization-progress"
      data-materialization-state={progress.state}
    >
      {failed ? (
        <>
          <Alert severity="error">
            Applying changes failed{error ? `: ${error}` : "."}
          </Alert>
          <ProposalFailureDiagnostic diagnostic={progress.diagnostic} />
        </>
      ) : (
        <>
          <Typography variant="subtitle2">Applying changes</Typography>
          <LinearProgress
            variant="determinate"
            value={total === 0 ? 0 : (completed / total) * 100}
            aria-label="Applying changes"
          />
        </>
      )}
    </Stack>
  );
};
