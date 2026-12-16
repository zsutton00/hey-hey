import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProposalStatus,
  TargetEntityType,
  type MessageResponseDto,
  type ProposalResponseDto,
} from "../../../api";
import {
  __resetForTests,
  setLifecycle,
} from "../../ProposalDispatchers/proposalSelectedStateCache";
import {
  collectConversationProposals,
  useConversationProposalInteraction,
} from "./useConversationProposalInteraction";

/** Proposal records the proposal endpoint serves, by ID. */
const servedProposals = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../../clients/serviceClients", () => ({
  proposalsClient: {
    getProposal: async ({ proposalId }: { proposalId: string }) => {
      if (!servedProposals.has(proposalId)) {
        throw Object.assign(new Error("not served"), { status: 404 });
      }
      return { data: { data: servedProposals.get(proposalId) } };
    },
  },
}));

const proposal = (
  id: string,
  status: ProposalStatus = ProposalStatus.Draft,
): ProposalResponseDto =>
  ({
    id,
    status,
    updatedAt: "2026-09-09T00:00:00Z",
  }) as ProposalResponseDto;
const carrier = (
  id: string,
  proposals: ProposalResponseDto[],
  responses: MessageResponseDto[] = [],
): MessageResponseDto =>
  ({
    id,
    type: "SYSTEM",
    data: { type: "CARRIER" },
    proposals,
    responses,
  }) as MessageResponseDto;

describe("conversation proposal interaction", () => {
  beforeEach(() => {
    __resetForTests();
    servedProposals.clear();
  });

  it("collects all carriers and nested messages, including grouped proposals, and deduplicates identities", () => {
    const grouped = {
      ...proposal("grouped"),
      groupMembership: { groupId: "group" },
    } as ProposalResponseDto;
    const newer = {
      ...proposal("one", ProposalStatus.Approved),
      updatedAt: "2026-09-09T01:00:00Z",
    };
    const messages = [
      carrier("first", [proposal("one")], [carrier("nested", [grouped])]),
      carrier("second", [newer, proposal("two")]),
      carrier("duplicate", [proposal("one")]),
    ];
    expect(collectConversationProposals(messages)).toEqual([
      newer,
      grouped,
      proposal("two"),
    ]);
  });

  it("updates approvals and rejections without a rendered carrier or refetch", () => {
    const messages = [carrier("hidden", [proposal("one"), proposal("two")])];
    const { result } = renderHook(() =>
      useConversationProposalInteraction(messages),
    );
    expect(result.current.proposals.map((p) => p.lifecycle)).toEqual([
      "DRAFT",
      "DRAFT",
    ]);
    act(() => setLifecycle("one", "applied"));
    expect(result.current.proposals.map((p) => p.lifecycle)).toEqual([
      "APPROVED",
      "DRAFT",
    ]);
    act(() => setLifecycle("one", "rejected"));
    expect(result.current.proposals.map((p) => p.lifecycle)).toEqual([
      "REJECTED",
      "DRAFT",
    ]);
  });

  it("projects the target work-item type needed by stage review", () => {
    const stage = {
      ...proposal("stage"),
      targetEntityType: TargetEntityType.Task,
      updates: { type: "PLAN_STAGE" },
    } as ProposalResponseDto;
    const designDoc = {
      ...proposal("design-doc"),
      targetEntityType: TargetEntityType.DesignDoc,
      updates: { type: "PLAN_STAGE" },
    } as ProposalResponseDto;

    const { result } = renderHook(() =>
      useConversationProposalInteraction([
        carrier("carrier", [stage, designDoc]),
      ]),
    );

    expect(result.current.proposals).toEqual([
      {
        proposalId: "stage",
        lifecycle: "DRAFT",
        targetWorkItemType: "PLAN_STAGE",
      },
      {
        proposalId: "design-doc",
        lifecycle: "DRAFT",
        targetWorkItemType: null,
      },
    ]);
  });

  it("removes withdrawn proposals, accepts replacements, and isolates another conversation", () => {
    const { result, rerender } = renderHook(
      ({ messages }) => useConversationProposalInteraction(messages),
      {
        initialProps: { messages: [carrier("first", [proposal("old")])] },
      },
    );
    act(() => setLifecycle("old", "applied"));
    rerender({ messages: [carrier("first", [])] });
    expect(result.current.proposals).toEqual([]);
    rerender({ messages: [carrier("replacement", [proposal("new")])] });
    expect(result.current.proposals).toEqual([
      { proposalId: "new", lifecycle: "DRAFT", targetWorkItemType: null },
    ]);
    rerender({
      messages: [carrier("other-conversation", [proposal("other")])],
    });
    act(() => setLifecycle("new", "applied"));
    expect(result.current.proposals).toEqual([
      { proposalId: "other", lifecycle: "DRAFT", targetWorkItemType: null },
    ]);
  });

  it("refreshes membership and lifecycle from canonical message updates", async () => {
    const { result, rerender } = renderHook(
      ({ messages }) => useConversationProposalInteraction(messages),
      {
        initialProps: { messages: [carrier("first", [proposal("one")])] },
      },
    );
    // An approval reaches the message as a newer copy; the record re-reads.
    const approved = {
      ...proposal("one", ProposalStatus.Approved),
      updatedAt: "2026-09-09T01:00:00Z",
    };
    servedProposals.set("one", approved);
    rerender({
      messages: [
        carrier("first", [approved]),
        carrier("second", [proposal("two")]),
      ],
    });
    await waitFor(() =>
      expect(result.current.proposals).toEqual([
        {
          proposalId: "one",
          lifecycle: "APPROVED",
          targetWorkItemType: null,
        },
        { proposalId: "two", lifecycle: "DRAFT", targetWorkItemType: null },
      ]),
    );
  });
});
