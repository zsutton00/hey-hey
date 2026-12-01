import { describe, expect, it } from "vitest";
import type {
  MachineDto,
  ProjectChangeCommitTarget,
} from "@hey-hey/ui-common/api";
import {
  commitPlaceOptions,
  defaultCommitMachineId,
  revalidateCommitTarget,
} from "./commitTargetSelection";

const dev = { kind: "MAIN_FOLDER", branch: "dev" } as const;
const target = (
  sessionId: string,
  machineId: string | null,
  overrides: Partial<ProjectChangeCommitTarget> = {},
): ProjectChangeCommitTarget => ({
  agentSessionId: sessionId,
  serviceId: "service",
  serviceName: "api",
  subject: "TASK",
  title: sessionId,
  machineId,
  provider: "claude",
  providerRunId: sessionId,
  conversationId: `conversation-${sessionId}`,
  fileCount: 1,
  implementReportIds: [`report-${sessionId}`],
  pendingPlace: { status: "recorded", place: dev },
  activePlace: dev,
  ...overrides,
});
const machine = (machineId: string) => ({ machineId }) as MachineDto;

describe("bulk commit target selection", () => {
  it("prefers the ready machine with the most distinct sessions, ties in picker order", () => {
    const targets = [
      target("s1", "a"),
      target("s1", "a", { serviceId: "other-service" }),
      target("s2", "b"),
      target("s3", "b"),
      target("s4", null),
    ];

    expect(defaultCommitMachineId(targets, [machine("a"), machine("b")])).toBe(
      "b",
    );
    expect(
      defaultCommitMachineId(targets.slice(0, 3), [machine("b"), machine("a")]),
    ).toBe("b");
    expect(
      defaultCommitMachineId(targets.slice(0, 3), [machine("a"), machine("b")]),
    ).toBe("a");
    expect(
      defaultCommitMachineId(targets, [machine("offline-only")]),
    ).toBeNull();
  });

  it("keeps a worktree and a main-folder branch with the same name apart", () => {
    const worktree = {
      kind: "WORKTREE",
      branch: "dev",
      worktreePath: "/repos/api/.worktrees/dev",
    } as const;
    const options = commitPlaceOptions(
      [
        target("s1", "a"),
        target("s2", "a", {
          pendingPlace: { status: "recorded", place: worktree },
        }),
      ],
      "a",
      "Detached",
    );

    expect(options.map((option) => option.place)).toEqual(
      expect.arrayContaining([worktree, dev]),
    );
    expect(options.map((option) => option.label)).toEqual(
      [...options.map((option) => option.label)].sort((a, b) =>
        a.localeCompare(b),
      ),
    );
    expect(new Set(options.map((option) => option.key)).size).toBe(2);
  });

  it("rechecks each confirmed target against a fresh read before sending it", () => {
    const confirmed = target("s1", "a");
    const selection = {
      machineId: "a",
      place: commitPlaceOptions([confirmed], "a", "Detached")[0]!,
      machines: [machine("a")],
      readyMachineIds: new Set(["a"]),
      detachedLabel: "Detached",
    };

    expect(
      revalidateCommitTarget(confirmed, [confirmed], selection),
    ).toBeNull();
    expect(revalidateCommitTarget(confirmed, [], selection)).toEqual({
      status: "skipped",
      reason: "already_committed",
    });
    expect(
      revalidateCommitTarget(
        confirmed,
        [{ ...confirmed, implementReportIds: ["report-s1", "report-new"] }],
        selection,
      ),
    ).toEqual({ status: "changed", reason: "changed" });
    // A confirmed record committed some other way also changes the set.
    expect(
      revalidateCommitTarget(
        { ...confirmed, implementReportIds: ["report-s1", "report-gone"] },
        [confirmed],
        selection,
      ),
    ).toEqual({ status: "changed", reason: "changed" });
    expect(
      revalidateCommitTarget(
        confirmed,
        [
          {
            ...confirmed,
            activePlace: { kind: "MAIN_FOLDER", branch: "main" },
          },
        ],
        selection,
      ),
    ).toMatchObject({
      status: "failed",
      reason: { kind: "active_place_mismatch" },
    });
    expect(
      revalidateCommitTarget(confirmed, [confirmed], {
        ...selection,
        readyMachineIds: new Set(),
      }),
    ).toMatchObject({
      status: "failed",
      reason: { kind: "machine_unavailable" },
    });
  });
});
