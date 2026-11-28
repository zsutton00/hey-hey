import { describe, expect, it, vi } from "vitest";
import {
  isControllerActionInputs,
  messageControllerInputs as apiMessageControllerInputs,
} from "../../../../../../apps/api/src/generated/controller-action-contract";
import {
  AgentSessionServicePlaceKind,
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  type MachineDto,
} from "../../../api";
import { messageControllerInputs as uiMessageControllerInputs } from "../../../generated/controller-action-inputs";
import {
  DefaultAgentOperationCoordinator,
  type AgentOperationDependencies,
} from "../operations/AgentOperationCoordinator";
import {
  buildScopedCommitTriggerInput,
  submitScopedCommit,
  type ScopedCommitRequest,
} from "../scopedCommitRequest";

const machine = (machineId: string, pairedAt: string): MachineDto => ({
  machineId,
  name: machineId,
  pairedAt,
  active: true,
  authorizationProtocolVersion: AuthorizationProtocolVersion.NUMBER_2,
  executionReadiness: MachineExecutionReadinessState.Ready,
  currentControllerEligibility:
    CurrentControllerMachineEligibilityState.Eligible,
  bindings: [],
});

const request = (instructions: string): ScopedCommitRequest => ({
  organizationId: "11111111-1111-4111-8111-111111111111",
  projectId: "22222222-2222-4222-8222-222222222222",
  requestId: "88888888-8888-4888-8888-888888888888",
  target: {
    agentSessionId: "33333333-3333-4333-8333-333333333333",
    conversationId: "44444444-4444-4444-8444-444444444444",
    serviceId: "55555555-5555-4555-8555-555555555555",
    place: {
      kind: AgentSessionServicePlaceKind.Worktree,
      branch: "feature-x",
      worktreePath: "/repos/api/.worktrees/feature-x",
    },
    implementReportIds: [
      "99999999-9999-4999-8999-999999999999",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    ],
  },
  instructions,
  runtime: {
    provider: "claude",
    model: "claude-opus-5-5",
    reasoningEffort: "high",
  },
});

describe("Changes page commit request", () => {
  it.each([
    ["blank", "   "],
    ["populated", "Use the billing scope in every message."],
  ])(
    "passes the real API controller-action validator with %s instructions",
    (_label, instructions) => {
      const data = buildScopedCommitTriggerInput(request(instructions)).intent
        .data;

      const apiInputs = apiMessageControllerInputs(data);

      expect(isControllerActionInputs(apiInputs)).toBe(true);
      // The browser and the API derive the same authorized action.
      expect(uiMessageControllerInputs(data)).toEqual(apiInputs);
      expect(apiInputs.payload).toMatchObject({
        handlerPromptType: "commit",
        userMessage: instructions.trim(),
        commitScope: {
          requestId: request(instructions).requestId,
          serviceId: request(instructions).target.serviceId,
          place: request(instructions).target.place,
          implementReportIds: request(instructions).target.implementReportIds,
        },
      });
    },
  );

  it("rejects a commit scope the contract does not define", () => {
    const inputs = apiMessageControllerInputs(
      buildScopedCommitTriggerInput(request("")).intent.data,
    );
    const widened = {
      ...inputs,
      payload: {
        ...inputs.payload,
        commitScope: { ...inputs.payload.commitScope, files: ["extra.ts"] },
      },
    };

    expect(isControllerActionInputs(widened)).toBe(false);
  });

  it("rejects a commit scope without the confirmed change records", () => {
    const inputs = apiMessageControllerInputs(
      buildScopedCommitTriggerInput(request("")).intent.data,
    );
    const unconfirmed = {
      ...inputs,
      payload: {
        ...inputs.payload,
        commitScope: { ...inputs.payload.commitScope, implementReportIds: [] },
      },
    };

    expect(isControllerActionInputs(unconfirmed)).toBe(false);
  });

  it("sends the commit to the chosen machine, not the most recently paired one", async () => {
    const submitMessage = vi.fn<AgentOperationDependencies["submitMessage"]>(
      async (operation) => ({
        operationId: operation.operationId,
        kind: "submit_message",
        fingerprint: operation.fingerprint,
        state: "accepted",
        messageId: "66666666-6666-4666-8666-666666666666",
        triggerMessageId: "77777777-7777-4777-8777-777777777777",
      }),
    );
    const coordinator = new DefaultAgentOperationCoordinator({
      startSession: vi.fn(),
      submitMessage,
      reconcile: vi.fn(),
      requestSubagent: vi.fn(),
      fingerprintStart: vi.fn(),
      fingerprintMessage: async () => "fingerprint",
    });
    // Two paired machines; the session ran on the older one.
    const [chosen] = [
      machine("machine-older", "2026-01-01T00:00:00.000Z"),
      machine("machine-newest", "2026-11-01T00:00:00.000Z"),
    ];
    const access = coordinator.accessForMachine(chosen!);
    if (!access.isDeviceEnabled) {
      throw new Error(access.unavailable.message);
    }

    const result = await submitScopedCommit(access.interactions, request(""));

    expect(result).toEqual({
      status: "accepted",
      requestId: "88888888-8888-4888-8888-888888888888",
    });
    expect(submitMessage).toHaveBeenCalledTimes(1);
    expect(submitMessage.mock.calls[0]![0].input.machineId).toBe(
      "machine-older",
    );
  });

  it("queues nothing for a machine that is not execution-ready", () => {
    const submitMessage = vi.fn();
    const coordinator = new DefaultAgentOperationCoordinator({
      startSession: vi.fn(),
      submitMessage,
      reconcile: vi.fn(),
      requestSubagent: vi.fn(),
      fingerprintStart: vi.fn(),
      fingerprintMessage: vi.fn(),
    });

    const access = coordinator.accessForMachine({
      ...machine("machine-disconnected", "2026-01-01T00:00:00.000Z"),
      executionReadiness: MachineExecutionReadinessState.Disconnected,
    });

    expect(access.isDeviceEnabled).toBe(false);
    expect(submitMessage).not.toHaveBeenCalled();
  });
});
