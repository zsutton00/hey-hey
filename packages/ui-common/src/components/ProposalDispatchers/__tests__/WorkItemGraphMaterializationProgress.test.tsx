import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  WorkItemChangeSetMaterializationState,
  WorkItemChangeSetOperationProgressStatusEnum,
  type WorkItemChangeSetMaterializationProgress,
} from "../../../api";
import { WorkItemGraphMaterializationProgress } from "../WorkItemGraphMaterializationProgress";

const progress: WorkItemChangeSetMaterializationProgress = {
  state: WorkItemChangeSetMaterializationState.Applying,
  attemptCount: 2,
  operations: [
    {
      operationIndex: 0,
      operationKind: "workItem.create",
      status: WorkItemChangeSetOperationProgressStatusEnum.Completed,
      attemptCount: 1,
    },
    {
      operationIndex: 1,
      operationKind: "section.replace",
      status: WorkItemChangeSetOperationProgressStatusEnum.Failed,
      attemptCount: 1,
      lastError: "Write failed",
    },
  ],
};

describe("WorkItemGraphMaterializationProgress", () => {
  it("shows only overall progress while applying and disappears when published", () => {
    const { rerender } = render(
      <WorkItemGraphMaterializationProgress progress={progress} />,
    );

    expect(
      screen.getByRole("progressbar", { name: "Applying changes" }),
    ).toHaveAttribute("aria-valuenow", "50");
    expect(
      screen.queryByText(
        /workItem\.create|section\.replace|attempt|operations complete|materialization/i,
      ),
    ).not.toBeInTheDocument();

    rerender(
      <WorkItemGraphMaterializationProgress
        progress={{
          ...progress,
          state: WorkItemChangeSetMaterializationState.Published,
        }}
      />,
    );
    expect(
      screen.queryByTestId("work-item-graph-materialization-progress"),
    ).not.toBeInTheDocument();
  });

  it("shows the failure and diagnostic, including a checkpoint-only error", () => {
    render(
      <WorkItemGraphMaterializationProgress
        progress={{
          ...progress,
          state: WorkItemChangeSetMaterializationState.RecoverableFailure,
          diagnostic: {
            issues: [
              {
                field: "target",
                code: "missing_reference",
                reason: "Target does not exist",
                layer: "referential",
              },
            ],
            issueCount: 1,
            truncated: false,
            correlationId: "correlation-1",
          },
        }}
      />,
    );

    expect(
      screen.getByTestId("work-item-graph-materialization-progress"),
    ).toHaveTextContent("Applying changes failed: Write failed");
    expect(
      screen.getByTestId("proposal-failure-correlation"),
    ).toHaveTextContent("correlation-1");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });
});
