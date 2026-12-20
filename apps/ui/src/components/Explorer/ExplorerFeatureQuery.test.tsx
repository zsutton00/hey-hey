import React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  TaskSource,
  WorkStatus,
  type TaskResponseDto,
  type WorkItemTypeDefinitionDto,
} from "@hey-hey/contracts/api";
import { useFeatureHierarchy, useWorkItems } from "@hey-hey/ui-common/data";
import { ExplorerWorkItemQuery } from "./ExplorerWorkItemQuery";
import { FeatureChildren } from "./FeatureChildren";
import type { ExplorerTreeNodeProps } from "./types";

vi.mock("@hey-hey/ui-common/data", () => ({
  useFeatureHierarchy: vi.fn(),
  useWorkItems: vi.fn(),
}));
vi.mock("./ExplorerTreeNode", () => ({
  ExplorerTreeNode: ({ node }: ExplorerTreeNodeProps) => (
    <div
      data-testid="feature-node"
      data-has-children={node.hasChildren}
      data-status={node.status}
    >
      {node.name}
    </div>
  ),
}));

const feature = (
  id: string,
  status: TaskResponseDto["status"],
): TaskResponseDto => ({
  id,
  name: id,
  type: "FEATURE",
  status,
  organizationId: "org",
  projectId: "project",
  source: TaskSource.User,
  childCounts: { total: 10 },
});
const root = feature("Root", WorkStatus.Active);
const child = {
  ...feature("Child", WorkStatus.Backlog),
  parentTaskId: root.id,
};
const inactive = feature("Inactive", WorkStatus.Backlog);
const childNode = { feature: child, children: [] };
const rootNode = { feature: root, children: [childNode] };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useFeatureHierarchy).mockReturnValue({
    nodes: new Map([
      [root.id, rootNode],
      [child.id, childNode],
      [inactive.id, { feature: inactive, children: [] }],
    ]),
    roots: [rootNode, { feature: inactive, children: [] }],
    isReady: true,
    isLoading: false,
    isFetching: false,
    error: null,
    resolveRoot: () => rootNode,
  });
});

it("shows only ACTIVE roots from the skeleton and expands by feature children", () => {
  const onStateChange = vi.fn();
  render(
    <ExplorerWorkItemQuery
      organizationId="org"
      projectId="project"
      definition={{ key: "FEATURE" } as WorkItemTypeDefinitionDto}
      effectiveSource="CANONICAL"
      enabled
      onStateChange={onStateChange}
    />,
  );
  expect(onStateChange).toHaveBeenLastCalledWith("FEATURE", {
    workItems: [
      expect.objectContaining({
        id: root.id,
        status: WorkStatus.Active,
        hasFeatureChildren: true,
      }),
    ],
    isLoading: false,
    error: null,
  });
  expect(useWorkItems).not.toHaveBeenCalled();
});

it("renders children with their skeleton status and never treats non-feature children as expandable", () => {
  render(
    <FeatureChildren
      parentFeatureId={root.id}
      organizationId="org"
      projectId="project"
      expandedNodes={new Set()}
      onToggleNode={vi.fn()}
      onSelectNode={vi.fn()}
      parentDepth={0}
      testChildrenByParent={new Map()}
    />,
  );
  expect(screen.getByText(child.name)).toBeVisible();
  expect(screen.getByTestId("feature-node")).toHaveAttribute(
    "data-has-children",
    "false",
  );
  expect(screen.getByTestId("feature-node")).toHaveAttribute(
    "data-status",
    WorkStatus.Backlog,
  );
  expect(useWorkItems).not.toHaveBeenCalled();
});
