import {
  EntityType,
  type DesignDocResponseDto,
  type ProposalResponseDto,
  type TaskResponseDto,
} from "../../api";
import type { ProposalStartKind } from "../../data/collections/proposalStarts";
import type { ProposalTargetRead } from "../../data/hooks/proposalTargetRead";
import { useProposalDesignDocTargets } from "../../data/hooks/useProposalDesignDocTargets";
import { useProposalStart } from "../../data/hooks/useProposalStart";
import { useProposalWorkItemTargets } from "../../data/hooks/useProposalWorkItemTargets";
import { useWorkItemTypeByKey } from "../../data/hooks/useWorkItemTypes";
import {
  IMPLEMENTATION_TYPE_KEYS,
  isBuiltInSource,
} from "../../utils/builtInTypes";
import { BUILT_IN_TEST_TYPE_KEY } from "../../utils/testItem";
import { useProjectAccess } from "../ProjectAccess";
import type { CreatedItem } from "./createdItem";

export type NextStepAction = "runTest" | "startSession" | "startConversation";

export type ApprovedItemNextStepState =
  | { state: "loading" }
  /** Nothing to offer: the item is gone, is a suite, or this person can't start sessions. */
  | { state: "none" }
  | {
      state: "unavailable";
      reason: "started" | "item";
      retry: () => void;
    }
  | { state: "started"; action: NextStepAction; agentSessionId: string }
  | { state: "runTest"; test: TaskResponseDto }
  | { state: "startSession"; item: TaskResponseDto }
  | {
      state: "startConversation";
      entityType: typeof EntityType.Task | typeof EntityType.DesignDoc;
      title: string;
    };

const builtInAction = (typeKey: string | undefined): NextStepAction | null => {
  if (typeKey === BUILT_IN_TEST_TYPE_KEY) {
    return "runTest";
  }

  return typeKey !== undefined && IMPLEMENTATION_TYPE_KEYS.has(typeKey)
    ? "startSession"
    : null;
};

const startKind = (action: NextStepAction): ProposalStartKind =>
  action === "runTest" ? "TEST_PROPOSAL_RUN" : "PROPOSAL_SESSION";

const offerFor = (
  action: NextStepAction,
  item: TaskResponseDto,
): ApprovedItemNextStepState => {
  switch (action) {
    case "runTest":
      return item.isTestSuite === false
        ? { state: "runTest", test: item }
        : { state: "none" };
    case "startSession":
      return { state: "startSession", item };
    case "startConversation":
      return {
        state: "startConversation",
        entityType: EntityType.Task,
        title: item.name,
      };
  }
};

/** What an approved proposal offers for the item it created, or already started. */
export function useApprovedItemNextStep(
  { organizationId, projectId, id: proposalId }: ProposalResponseDto,
  created: CreatedItem,
): ApprovedItemNextStepState {
  const { startAgentSessions } = useProjectAccess();
  const isWorkItem = created.kind === "workItem";
  const workItem: ProposalTargetRead<TaskResponseDto> | undefined =
    useProposalWorkItemTargets(
      { organizationId, projectId },
      isWorkItem ? [created.id] : [],
    )[created.id];
  const designDoc: ProposalTargetRead<DesignDocResponseDto> | undefined =
    useProposalDesignDocTargets(organizationId, isWorkItem ? [] : [created.id])[
      created.id
    ];

  const proposedTypeKey = isWorkItem ? created.typeKey : undefined;
  const typeKey =
    workItem?.state === "ready" ? workItem.item.type : proposedTypeKey;
  const actionIfBuiltIn = builtInAction(typeKey);
  // Only these keys act differently, and only while the type is Hey Hey's own.
  const type = useWorkItemTypeByKey(
    organizationId,
    projectId,
    actionIfBuiltIn ? typeKey : undefined,
  );
  const isTypeUnknown = actionIfBuiltIn !== null && !type.workItemTypeSummary;
  const action =
    actionIfBuiltIn &&
    isBuiltInSource(type.workItemTypeSummary?.effectiveSource)
      ? actionIfBuiltIn
      : "startConversation";
  const started = useProposalStart(
    organizationId,
    proposalId,
    startKind(action),
    { enabled: !isTypeUnknown || type.isFetched },
  );

  if (isTypeUnknown && type.error) {
    return {
      state: "unavailable",
      reason: "item",
      retry: () => void type.refetch(),
    };
  }

  if (started.data) {
    return { state: "started", action, agentSessionId: started.data };
  }

  // Offering a start while the record is unreadable could start a second one.
  if (started.isError) {
    return {
      state: "unavailable",
      reason: "started",
      retry: () => void started.refetch(),
    };
  }

  if (started.isPending) {
    return { state: "loading" };
  }

  if (!startAgentSessions) {
    return { state: "none" };
  }

  const target = isWorkItem ? workItem : designDoc;
  if (target?.state === "unavailable") {
    return target.failure.notFound
      ? { state: "none" }
      : { state: "unavailable", reason: "item", retry: target.failure.retry };
  }

  if (designDoc?.state === "ready") {
    return {
      state: "startConversation",
      entityType: EntityType.DesignDoc,
      title: designDoc.item.name,
    };
  }

  return workItem?.state === "ready"
    ? offerFor(action, workItem.item)
    : { state: "loading" };
}
