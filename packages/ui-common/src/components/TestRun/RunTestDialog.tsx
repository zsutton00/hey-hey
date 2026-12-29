import { useEffect } from "react";
import { TestRunDialog } from "./TestRunDialog";
import { useLeafTestRun } from "./useLeafTestRun";

/**
 * The Run dialog of one Test, the same as on its own page. Mounted only for the
 * Test the person chose to run, so a card reads nothing about runs until then.
 */
export function RunTestDialog({
  organizationId,
  projectId,
  test,
  preferredServiceIds,
  sourceProposalId,
  onClose,
}: {
  organizationId: string;
  projectId: string;
  test: { id: string; name: string };
  preferredServiceIds: readonly string[];
  /** The approved proposal the run is started from, which then links to it. */
  sourceProposalId?: string;
  onClose: () => void;
}) {
  const run = useLeafTestRun({
    organizationId,
    projectId,
    taskId: test.id,
    taskName: test.name,
    preferredServiceIds,
    sourceProposalId,
  });
  const { openDialog, sessionId } = run;
  useEffect(() => {
    openDialog();
  }, [openDialog]);

  // The page behind can stay in place when the started session opens.
  useEffect(() => {
    if (sessionId) {
      onClose();
    }
  }, [sessionId, onClose]);

  return (
    <TestRunDialog
      projectId={projectId}
      taskName={test.name}
      run={{
        ...run,
        closeDialog: () => {
          if (!run.launching) {
            run.closeDialog();
            onClose();
          }
        },
      }}
    />
  );
}
