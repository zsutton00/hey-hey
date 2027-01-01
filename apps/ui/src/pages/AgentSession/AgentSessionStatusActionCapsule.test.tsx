import React from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentSessionStatus,
  AgentSessionType,
  WorkStatus,
} from "@hey-hey/contracts/api";

const mocks = vi.hoisted(() => ({
  capsuleAction: vi.fn(),
  completeSessionPanel: vi.fn(),
  updateAgentSession: vi.fn(),
  updateTask: vi.fn(),
  useWorkItemTypeByKey: vi.fn(),
}));

vi.mock("@hey-hey/ui-common/components", () => ({
  CapsuleAction: (props: {
    renderContent?: () => React.ReactNode;
    [key: string]: unknown;
  }) => {
    mocks.capsuleAction(props);
    return <div data-testid="capsule-action">{props.renderContent?.()}</div>;
  },
  CompleteSessionPanel: (props: Record<string, unknown>) => {
    mocks.completeSessionPanel(props);
    return <div data-testid="complete-session-panel" />;
  },
}));

vi.mock("@hey-hey/ui-common/clients", () => ({
  agentSessionsClient: {
    updateAgentSession: mocks.updateAgentSession,
  },
}));

vi.mock("@hey-hey/ui-common/data", () => ({
  useWorkItems: () => ({ updateTask: mocks.updateTask }),
  useWorkItemTypeByKey: mocks.useWorkItemTypeByKey,
}));

import { AgentSessionStatusActionCapsule } from "./AgentSessionStatusActionCapsule";

const buildAgentSession = (
  status: AgentSessionStatus = AgentSessionStatus.InProgress,
) =>
  ({
    id: "session-1",
    title: "Coding session",
    status,
    type: AgentSessionType.Coding,
    machineId: "machine-1",
  }) as never;

const activeTask = {
  id: "task-1",
  initiativeId: "initiative-1",
  status: WorkStatus.Active,
} as never;

const testItem = { ...(activeTask as object), type: "TEST" } as never;

describe("AgentSessionStatusActionCapsule", () => {
  beforeEach(() => {
    mocks.capsuleAction.mockClear();
    mocks.useWorkItemTypeByKey.mockReturnValue({
      workItemTypeSummary: { effectiveSource: "CANONICAL" },
      isLoading: false,
    });
  });

  it("does not pass a validation-launch handoff into the Verifying completion panel", () => {
    render(
      <AgentSessionStatusActionCapsule
        organizationId="org-1"
        projectId="project-1"
        agentSession={buildAgentSession()}
        isTaskLoading={false}
        taskData={{ ...activeTask, status: WorkStatus.Verifying }}
      />,
    );

    const panelProps = mocks.completeSessionPanel.mock.lastCall?.[0] as Record<
      string,
      unknown
    >;

    expect(panelProps).toMatchObject({
      taskId: "task-1",
      currentStatus: WorkStatus.Verifying,
    });
    expect(panelProps).not.toHaveProperty("organizationId");
    expect(panelProps).not.toHaveProperty("projectId");
    expect(panelProps).not.toHaveProperty("onValidationSessionCreated");
  });

  it("retains Complete and Resume status actions", () => {
    const { rerender } = render(
      <AgentSessionStatusActionCapsule
        organizationId="org-1"
        projectId="project-1"
        agentSession={buildAgentSession()}
        isTaskLoading={false}
      />,
    );

    expect(mocks.capsuleAction.mock.lastCall?.[0]).toMatchObject({
      behavior: "click",
      label: "Complete",
    });

    rerender(
      <AgentSessionStatusActionCapsule
        organizationId="org-1"
        projectId="project-1"
        agentSession={buildAgentSession(AgentSessionStatus.Completed)}
        isTaskLoading={false}
      />,
    );

    expect(mocks.capsuleAction.mock.lastCall?.[0]).toMatchObject({
      behavior: "click",
      label: "Resume",
    });
  });

  it.each([
    AgentSessionStatus.NotStarted,
    AgentSessionStatus.InProgress,
    AgentSessionStatus.Errored,
  ])("offers no Complete on a %s Test session", (status) => {
    render(
      <AgentSessionStatusActionCapsule
        organizationId="org-1"
        projectId="project-1"
        agentSession={buildAgentSession(status)}
        taskData={testItem}
        isTaskLoading={false}
      />,
    );

    expect(mocks.capsuleAction).not.toHaveBeenCalled();
  });

  it("keeps Resume on a completed Test session", () => {
    render(
      <AgentSessionStatusActionCapsule
        organizationId="org-1"
        projectId="project-1"
        agentSession={buildAgentSession(AgentSessionStatus.Completed)}
        taskData={testItem}
        isTaskLoading={false}
      />,
    );

    expect(mocks.capsuleAction.mock.lastCall?.[0]).toMatchObject({
      label: "Resume",
    });
  });

  it("offers no Complete while the work item is loading", () => {
    render(
      <AgentSessionStatusActionCapsule
        organizationId="org-1"
        projectId="project-1"
        agentSession={buildAgentSession()}
        isTaskLoading
      />,
    );

    expect(mocks.capsuleAction).not.toHaveBeenCalled();
  });
});
