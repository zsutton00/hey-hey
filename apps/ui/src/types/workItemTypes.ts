import {
  WorkItemTypeRole,
  type WorkItemTypeCapabilities,
  type WorkItemTypeDefinitionDto,
  type WorkItemTypeListingDto,
  type WorkItemTypeListingDefinitionDto,
} from "@hey-hey/contracts/api";

export type WorkItemSectionSelection =
  | {
      status: "resolved";
      typeKey: string;
      sections: WorkItemTypeDefinitionDto["sections"];
    }
  | {
      status: "unavailable";
      reason: "missing-type" | "loading" | "unresolved";
    };

export const WORK_ITEM_TYPE_KEYS = {
  Standard: "STANDARD",
  Bug: "BUG",
  Feature: "FEATURE",
  Goal: "GOAL",
  Eval: "EVAL",
  EvalCase: "EVAL_CASE",
  Contract: "CONTRACT",
  Diagram: "DIAGRAM",
  DiagramElement: "DIAGRAM_ELEMENT",
  // Historical persisted discriminators remain readable aliases.
  Workflow: "workflow",
  WorkflowStep: "workflow_step",
  TaskMonitor: "TASK_MONITOR",
} as const;

export type KnownWorkItemType =
  (typeof WORK_ITEM_TYPE_KEYS)[keyof typeof WORK_ITEM_TYPE_KEYS];

const WORK_ITEM_TYPE_LABELS: Record<KnownWorkItemType, string> = {
  [WORK_ITEM_TYPE_KEYS.Standard]: "Task",
  [WORK_ITEM_TYPE_KEYS.Bug]: "Bug",
  [WORK_ITEM_TYPE_KEYS.Feature]: "Feature",
  [WORK_ITEM_TYPE_KEYS.Goal]: "Goal",
  [WORK_ITEM_TYPE_KEYS.Eval]: "Eval",
  [WORK_ITEM_TYPE_KEYS.EvalCase]: "Eval Case",
  [WORK_ITEM_TYPE_KEYS.Contract]: "Contract",
  [WORK_ITEM_TYPE_KEYS.Diagram]: "Diagram",
  [WORK_ITEM_TYPE_KEYS.DiagramElement]: "Diagram Element",
  [WORK_ITEM_TYPE_KEYS.Workflow]: "Diagram",
  [WORK_ITEM_TYPE_KEYS.WorkflowStep]: "Diagram Element",
  [WORK_ITEM_TYPE_KEYS.TaskMonitor]: "Task Monitor",
};

export const getWorkItemTypeLabel = (type: string): string | undefined =>
  WORK_ITEM_TYPE_LABELS[type as KnownWorkItemType];

export const getWorkItemTypeDisplayName = (
  definition: WorkItemTypeListingDefinitionDto | undefined,
): string | undefined => definition?.name.trim() || undefined;

export const getWorkItemTypePluralDisplayName = (
  definition: WorkItemTypeListingDefinitionDto | undefined,
): string | undefined => {
  const name = getWorkItemTypeDisplayName(definition);
  if (!name) return undefined;

  switch (definition?.key) {
    case WORK_ITEM_TYPE_KEYS.Standard:
      return "Tasks";
    case WORK_ITEM_TYPE_KEYS.Feature:
      return "Features";
    case WORK_ITEM_TYPE_KEYS.Bug:
      return "Bugs";
    case WORK_ITEM_TYPE_KEYS.Goal:
      return "Goals";
    case WORK_ITEM_TYPE_KEYS.Contract:
      return "Contracts";
    case WORK_ITEM_TYPE_KEYS.Eval:
      return name === "Eval" ? "Evals" : name;
    default:
      return name;
  }
};

export const indexWorkItemTypeDefinitions = (
  summaries: readonly WorkItemTypeListingDto[],
): ReadonlyMap<string, WorkItemTypeListingDefinitionDto> =>
  new Map(
    summaries.map((summary) => [summary.definition.key, summary.definition]),
  );

/**
 * Index definitions that can be used for new child navigation and creation.
 * Every effective definition must belong to the project whose registry is
 * being consumed. Missing project context and legacy global rows fail closed.
 */
export const selectActiveWorkItemTypeDefinitions = (
  summaries: readonly WorkItemTypeListingDto[],
  projectId?: string,
): ReadonlyMap<string, WorkItemTypeListingDefinitionDto> =>
  new Map(
    summaries
      .filter(
        (summary) =>
          summary.status === "ACTIVE" &&
          Boolean(projectId?.trim()) &&
          summary.projectId === projectId,
      )
      .map((summary) => [summary.definition.key, summary.definition]),
  );

export const selectResolvedWorkItemSections = (input: {
  typeKey: string | null | undefined;
  definition: WorkItemTypeDefinitionDto | undefined;
  isFetched: boolean;
}): WorkItemSectionSelection => {
  if (!input.typeKey) return { status: "unavailable", reason: "missing-type" };
  if (!input.isFetched) return { status: "unavailable", reason: "loading" };
  if (!input.definition || input.definition.key !== input.typeKey) {
    return { status: "unavailable", reason: "unresolved" };
  }

  return {
    status: "resolved",
    typeKey: input.typeKey,
    sections: input.definition.sections,
  };
};

type BooleanWorkItemTypeCapability = {
  [Key in keyof WorkItemTypeCapabilities]-?: NonNullable<
    WorkItemTypeCapabilities[Key]
  > extends boolean
    ? Key
    : never;
}[keyof WorkItemTypeCapabilities];

const hasWorkItemTypeCapability = (
  definition: WorkItemTypeListingDefinitionDto | undefined,
  capability: BooleanWorkItemTypeCapability,
): boolean => definition?.capabilities?.[capability] === true;

export const workItemTypeSurfacesLifecycleScalars = (
  definition: WorkItemTypeListingDefinitionDto | undefined,
): boolean => hasWorkItemTypeCapability(definition, "planEligible");

export const workItemTypeOffersStatusChoice = (
  definition: WorkItemTypeListingDefinitionDto | undefined,
): boolean => (definition?.statuses.length ?? 0) > 1;

export const canWorkItemTypeOwnAgentSessions = (
  definition: WorkItemTypeListingDefinitionDto | undefined,
): boolean => definition?.role === WorkItemTypeRole.WorkItem;

/** Knowledge items have versions of their own; tasks and bugs are what other items' revisions wait on. */
export const workItemTypeListsOwnVersions = (
  definition: WorkItemTypeListingDefinitionDto | undefined,
): boolean => definition?.role !== WorkItemTypeRole.WorkItem;
