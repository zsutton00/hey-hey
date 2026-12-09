import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface CapsuleActionMockProps {
  id: string;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}

interface DiscussModalMockProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (submission: { prompt: string; sessionMethod?: string }) => void;
}

const mockLaunch = vi.fn();
const mockModeLaunch = vi.fn();

vi.mock("@hey-hey/ui-common/components", () => ({
  discussColor: "#2563EB",
  CapsuleAction: ({ id, label, disabled, onClick }: CapsuleActionMockProps) => (
    <button
      type="button"
      data-testid={`capsule-action-${id}`}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  ),
  // The modal only renders when `open`; expose submit/close so the test can
  // drive each branch and assert the launcher fires only on submit.
  DiscussModal: ({ open, onClose, onSubmit }: DiscussModalMockProps) =>
    open ? (
      <div data-testid="discuss-modal">
        <button
          type="button"
          data-testid="discuss-modal-submit"
          onClick={() => onSubmit({ prompt: "draft some tasks" })}
        >
          submit
        </button>
        <button
          type="button"
          data-testid="discuss-modal-submit-design"
          onClick={() =>
            onSubmit({ prompt: "design it", sessionMethod: "design" })
          }
        >
          submit design
        </button>
        <button
          type="button"
          data-testid="discuss-modal-close"
          onClick={onClose}
        >
          close
        </button>
      </div>
    ) : null,
  useEntityConversationLauncher: () => ({
    launch: mockModeLaunch,
    isLoading: false,
    error: null,
    clearError: vi.fn(),
  }),
  useFeatureTreeConversationLauncher: () => ({
    launch: mockLaunch,
    isLoading: false,
    error: null,
  }),
}));

import { DiscussFeatureTreeActionCapsule } from "./DiscussFeatureTreeActionCapsule";

const renderComponent = (
  props: Partial<
    React.ComponentProps<typeof DiscussFeatureTreeActionCapsule>
  > = {},
) =>
  render(
    <MemoryRouter>
      <DiscussFeatureTreeActionCapsule
        organizationId="org-1"
        projectId="project-1"
        {...props}
      />
    </MemoryRouter>,
  );

describe("DiscussFeatureTreeActionCapsule", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLaunch.mockResolvedValue(true);
  });

  it("opens the DiscussModal on click without launching a conversation", () => {
    renderComponent();

    expect(screen.queryByTestId("discuss-modal")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("capsule-action-discuss-feature-tree"));

    expect(screen.getByTestId("discuss-modal")).toBeInTheDocument();
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("launches the feature-tree conversation only when the modal is submitted", async () => {
    renderComponent();

    fireEvent.click(screen.getByTestId("capsule-action-discuss-feature-tree"));
    fireEvent.click(screen.getByTestId("discuss-modal-submit"));

    await waitFor(() => {
      expect(mockLaunch).toHaveBeenCalledTimes(1);
    });
    expect(mockLaunch).toHaveBeenCalledWith({ prompt: "draft some tasks" });

    // Modal closes after a successful launch.
    await waitFor(() => {
      expect(screen.queryByTestId("discuss-modal")).not.toBeInTheDocument();
    });
  });

  it("starts a chosen mode as a conversation about the project", async () => {
    mockModeLaunch.mockResolvedValue(true);
    renderComponent();

    fireEvent.click(screen.getByTestId("capsule-action-discuss-feature-tree"));
    fireEvent.click(screen.getByTestId("discuss-modal-submit-design"));

    await waitFor(() => {
      expect(screen.queryByTestId("discuss-modal")).not.toBeInTheDocument();
    });
    expect(mockModeLaunch).toHaveBeenCalledWith({
      prompt: "design it",
      sessionMethod: "design",
      context: { entityId: "project-1", entityType: "PROJECT" },
    });
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("creates nothing when the modal is dismissed", () => {
    renderComponent();

    fireEvent.click(screen.getByTestId("capsule-action-discuss-feature-tree"));
    expect(screen.getByTestId("discuss-modal")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("discuss-modal-close"));

    expect(screen.queryByTestId("discuss-modal")).not.toBeInTheDocument();
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("is disabled and does not open the modal when projectId is missing", () => {
    renderComponent({ projectId: undefined });

    const button = screen.getByTestId("capsule-action-discuss-feature-tree");
    expect(button).toBeDisabled();

    fireEvent.click(button);

    expect(screen.queryByTestId("discuss-modal")).not.toBeInTheDocument();
    expect(mockLaunch).not.toHaveBeenCalled();
  });
});
