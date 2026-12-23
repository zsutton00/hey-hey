import { useEffect } from "react";
import { TestRunDialog } from "../../TestRun/TestRunDialog";
import { useLeafTestRun } from "../../TestRun/useLeafTestRun";

/**
 * The Run dialog of one Test, the same as on its own page. Mounted only for the
 * Test the person chose to run, so the card reads nothing about runs until then.
 */
export function TestsCardRunTest({
  organizationId,
  projectId,
  test,
  preferredServiceIds,
  onClose,
}: {
  organizationId: string;
  projectId: string;
  test: { id: string; name: string };
  preferredServiceIds: readonly string[];
  onClose: () => void;
}) {
  const run = useLeafTestRun({
    organizationId,
    projectId,
    taskId: test.id,
    taskName: test.name,
    preferredServiceIds,
  });
  const { openDialog } = run;
  useEffect(() => {
    openDialog();
  }, [openDialog]);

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
