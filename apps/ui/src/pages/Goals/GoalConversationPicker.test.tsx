import {
  WorkflowName,
  type ConversationResponseDto,
} from "@hey-hey/contracts/api";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GoalConversationPicker } from "./GoalConversationPicker";

const { mockDeleteConversation, mockUseUserIdentity } = vi.hoisted(() => ({
  mockDeleteConversation: vi.fn(),
  mockUseUserIdentity: vi.fn(),
}));

vi.mock("@hey-hey/ui-common/data", () => ({
  useDeleteConversation: () => ({
    mutate: mockDeleteConversation,
    isPending: false,
  }),
}));

vi.mock("@hey-hey/ui-common/hooks", () => ({
  useUserIdentity: () => mockUseUserIdentity(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, options: string | Record<string, string>) =>
      typeof options === "string"
        ? options
        : options.defaultValue.replace(/{{(\w+)}}/g, (_match, name: string) =>
            String(options[name]),
          ),
  }),
}));

const createConversation = (
  id: string,
  title: string | undefined,
  updatedAt: string,
): ConversationResponseDto =>
  ({
    id,
    title,
    updatedAt,
    createdAt: updatedAt,
    projectId: "project-1",
    organizationId: "org-1",
    createdBy: null,
    messages: [],
  }) as ConversationResponseDto;

const openConversations = () =>
  fireEvent.click(screen.getByTestId("goal-conversation-dropdown"));

describe("GoalConversationPicker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteConversation.mockResolvedValue(undefined);
    mockUseUserIdentity.mockReturnValue({ userId: "creator-1" });
  });

  it("shows archive only for the creator and never for Goal PM or creatorless threads", () => {
    render(
      <GoalConversationPicker
        organizationId="org-1"
        projectId="project-1"
        conversations={[
          {
            ...createConversation("owned", "Owned thread", "2026-09-04"),
            createdBy: "creator-1",
          },
          {
            ...createConversation("other", "Other thread", "2026-09-03"),
            createdBy: "creator-2",
          },
          {
            ...createConversation("creatorless", "Legacy thread", "2026-09-02"),
            createdBy: null,
          },
          {
            ...createConversation("root", "Root title", "2026-09-01"),
            workflowName: WorkflowName.GoalPm,
          },
        ]}
        activeConversationId="root"
        isGoalPmActive
        isLoading={false}
        onGoalPmSelect={vi.fn()}
        onConversationSelect={vi.fn()}
        onConversationArchived={vi.fn()}
      />,
    );

    openConversations();
    expect(
      screen
        .getAllByTestId("goal-conversation-option")
        .map((option) => option.dataset.conversationId),
    ).toEqual(["owned", "other", "creatorless"]);
    expect(
      screen.getByRole("button", { name: "Archive Owned thread" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Archive Other thread" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Archive Legacy thread" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Archive Goal PM Conversation" }),
    ).not.toBeInTheDocument();
  });

  it("confirms the named recoverable archive, leaves cancellation untouched, and requests a soft archive", async () => {
    const onConversationArchived = vi.fn();
    render(
      <GoalConversationPicker
        organizationId="org-1"
        projectId="project-1"
        conversations={[
          {
            ...createConversation("owned", "Owned launch thread", "2026-09-04"),
            createdBy: "creator-1",
          },
        ]}
        activeConversationId="owned"
        isGoalPmActive={false}
        isLoading={false}
        onGoalPmSelect={vi.fn()}
        onConversationSelect={vi.fn()}
        onConversationArchived={onConversationArchived}
      />,
    );

    openConversations();
    fireEvent.click(
      screen.getByRole("button", { name: "Archive Owned launch thread" }),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("Owned launch thread");
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "removed from this goal’s conversation list",
    );
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "You can restore it later. No messages will be deleted.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(mockDeleteConversation).not.toHaveBeenCalled();
    expect(onConversationArchived).not.toHaveBeenCalled();

    openConversations();
    fireEvent.click(
      screen.getByRole("button", { name: "Archive Owned launch thread" }),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("Owned launch thread");
    fireEvent.click(
      screen.getByRole("button", { name: "Archive", exact: true }),
    );

    await waitFor(() =>
      expect(mockDeleteConversation).toHaveBeenCalledWith({
        organizationId: "org-1",
        projectId: "project-1",
        conversationId: "owned",
        deleteRequest: { hardDelete: false },
      }),
    );
    await waitFor(() =>
      expect(onConversationArchived).toHaveBeenCalledExactlyOnceWith("owned"),
    );
  });
});
