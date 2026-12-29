import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskMonitorUsageLimitWait } from "../../../api";
import { TaskMonitorUsageLimitCard } from "../TaskMonitorUsageLimitCard";
import { usageLimitContinueTime } from "../taskMonitorWorkspaceState";

const stopped = {
  taskId: "22222222-2222-4222-8222-222222222222",
  agentSessionId: "33333333-3333-4333-8333-333333333333",
  provider: "claude",
  stoppedAt: "2026-11-29T14:02:00.000Z",
} as const;

const renderCard = (wait: TaskMonitorUsageLimitWait, paused = false) => {
  const onCommand = vi.fn();
  render(
    <TaskMonitorUsageLimitCard
      wait={wait}
      paused={paused}
      taskLabel="2. Ship the billing page"
      disabledReason={null}
      onCommand={onCommand}
    />,
  );
  return onCommand;
};

describe("TaskMonitorUsageLimitCard", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("includes the date only when the reset is on another day", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 21, 9, 0) });
    const shownFor = (continueAt: Date) => {
      renderCard({
        ...stopped,
        status: "WAITING",
        continueAt: continueAt.toISOString(),
      });
      return screen.getAllByTestId("continue-time").at(-1);
    };

    expect(shownFor(new Date(2026, 11, 21, 15, 40))).not.toHaveTextContent(
      /\b21\b/,
    );
    expect(shownFor(new Date(2026, 11, 28, 15, 40))).toHaveTextContent(
      /\b28\b.*\b40\b/,
    );
  });

  it("shows the local continue time and offers Continue now, Pause and Stop", () => {
    const continueAt = "2026-11-29T15:40:00.000Z";
    const onCommand = renderCard({ ...stopped, status: "WAITING", continueAt });

    expect(screen.getByTestId("continue-time")).toHaveTextContent(
      usageLimitContinueTime(continueAt),
    );
    fireEvent.click(screen.getByTestId("continue-now"));
    fireEvent.click(screen.getByTestId("waiting-pause"));
    fireEvent.click(screen.getByTestId("waiting-stop"));
    expect(onCommand.mock.calls).toEqual([["RESUME"], ["PAUSE"], ["STOP"]]);
  });

  it("gives way to the paused notice once the user pauses the wait", () => {
    renderCard(
      { ...stopped, status: "WAITING", continueAt: "2026-11-29T15:40:00Z" },
      true,
    );

    expect(screen.queryByTestId("waiting-card")).toBeNull();
  });

  it("says the reset time is unknown and offers Resume and Stop", () => {
    const onCommand = renderCard(
      { ...stopped, status: "PAUSED_NO_RESET_TIME" },
      true,
    );

    expect(screen.getByTestId("no-reset-card")).toHaveTextContent(
      "Paused: usage limit with no known reset time",
    );
    fireEvent.click(screen.getByTestId("no-reset-resume"));
    fireEvent.click(screen.getByTestId("no-reset-stop"));
    expect(onCommand.mock.calls).toEqual([["RESUME"], ["STOP"]]);
  });
});
