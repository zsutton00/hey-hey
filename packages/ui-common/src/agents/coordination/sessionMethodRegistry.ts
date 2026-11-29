import { WorkflowName } from "../../api";
import {
  LocalPromptType,
  RunEntityReferenceEntityTypeEnum,
  type LocalSetSplittingService,
  type LocalSetSplittingSplitMode,
  type RunCreatePayload,
  type RunEntityReference,
  type RunCreatePayloadDebug,
  type RunCreatePayloadFreeForm,
  type RunCreatePayloadQuick,
  type RunCreatePayloadSetSplitting,
  type RunCreatePayloadSystemDesign,
  type RunCreatePayloadTestAuthoring,
  type RunCreatePayloadStartupSession,
} from "../../api";
import type { SessionMethod, SessionMethodSelection } from "./types";

/**
 * The single source of truth for every per-SessionMethod fact: UI metadata
 * (label / description / grouping / icon), wizard step labels, AND the wire
 * dispatch arm. Consumers (resolveStartRunPrompt, the workflow-name resolver,
 * the node-prompt fallback, the picker UI, the follow-up router) read this
 * one table — adding or renaming a SessionMethod is a TS error in one place,
 * not five.
 */

export type SessionMethodGroup = "work" | "design" | "debug" | "split";
export type SessionMethodTone = "primary" | "sessionPurple" | "info";

/**
 * Symbolic icon identifier the registry stores instead of the MUI component
 * itself. Resolved to a React node by the picker UI so the coordination layer
 * stays DOM-free.
 */
export type SessionMethodIconKey =
  | "ListAlt"
  | "Chat"
  | "Bolt"
  | "Architecture"
  | "BugReport"
  | "AccountTree"
  | "CallSplit"
  | "FactCheck";

export interface SessionMethodStep {
  name: string;
  gloss?: string;
}

/**
 * What a start-run needs to know about the launch: the focal work item's id
 * and the UI-only session method selection. The work item's type is
 * deliberately absent — the Run carries it as the TASK entity reference and
 * the registry-authoritative type is read downstream, so a project-defined
 * type never has to be mapped onto a closed enum here.
 */
export interface StartRunLaunchContext {
  taskId: string;
  sessionMethod?: SessionMethodSelection;
}

/**
 * The context a handler-arm `buildPayload` closure consumes to author its
 * RunCreatePayload variant. Mirrors the args resolveStartRunPrompt already
 * takes today; lives on the registry row so per-method payload shape is one
 * place, not a switch.
 */
export interface BuildPayloadCtx {
  /** The Run's subject, as the platform persists it. */
  entity: RunEntityReference;
  /** A coding launch's method selection; absent for Discuss launches. */
  sessionMethod?: SessionMethodSelection;
  userMessage: string;
  launchPlanId?: string | null;
  launchStepId?: string | null;
  launchStageId?: string | null;
}

export const buildTaskEntity = ({
  taskId,
}: StartRunLaunchContext): RunEntityReference => {
  const entityId = taskId.trim();
  if (!entityId) {
    throw new Error("A task-scoped Run requires a task id.");
  }
  return {
    entityType: RunEntityReferenceEntityTypeEnum.Task,
    entityId,
  };
};

/**
 * The dispatch arm a SessionMethod's start-run takes. The two arms map 1:1
 * onto the platform DTO's mutually-exclusive `workflowName` vs
 * `handlerPromptType`+`payload` fields.
 *
 *  - `workflow`: materialize-only. The CLI binds the Run; a Temporal workflow
 *    (e.g. FeatureSync for Plan) drives every turn from SYSTEM triggers.
 *  - `handler`: turn-firing. The envelope's handlerPromptType plus the
 *    in-payload promptType+body are emitted from the same closure here, so
 *    they cannot drift.
 */
export interface HandlerMethodDispatch {
  kind: "handler";
  handlerPromptType: LocalPromptType;
  buildPayload: (ctx: BuildPayloadCtx) => RunCreatePayload;
}

type MethodDispatch =
  | { kind: "workflow"; workflowName: WorkflowName }
  | HandlerMethodDispatch;

export interface MethodConfig {
  group: SessionMethodGroup;
  tone: SessionMethodTone;
  iconKey: SessionMethodIconKey;
  label: string;
  description: string;
  steps?: readonly SessionMethodStep[];
  compatibleWorkItemTypeKeys: readonly string[];
  /**
   * The subjects the Discuss modal offers this mode for beside Start
   * Conversation; empty keeps it out of Discuss. "TASK" covers every work-item
   * type, including project-defined ones. Only handler-dispatched rows can
   * start from Discuss. Coding-session setup uses `compatibleWorkItemTypeKeys`.
   */
  discussSubjects: readonly RunEntityReference["entityType"][];
  startsWithoutWorkItem: boolean;
  dispatch: MethodDispatch;
}

const STANDARD_AND_BUG_WORK_ITEM_TYPES = ["STANDARD", "BUG"] as const;
const FEATURE_WORK_ITEM_TYPES = ["FEATURE"] as const;
const DESIGN_WORK_ITEM_TYPES = ["STANDARD", "BUG", "FEATURE"] as const;

// The split arms share a single payload shape and only differ on `splitMode`,
// so both rows below funnel through this builder.
const buildSetSplittingPayload = (
  ctx: BuildPayloadCtx,
  splitMode: LocalSetSplittingSplitMode,
): RunCreatePayloadSetSplitting => {
  // sessionMethod is optional on the launch context; fall back to an empty
  // array so the build stays total instead of throwing when an upstream
  // forgets to thread it.
  const services: LocalSetSplittingService[] =
    ctx.sessionMethod?.services.map(
      ({ id, name }): LocalSetSplittingService => ({ id, name }),
    ) ?? [];
  return {
    entity: ctx.entity,
    promptType: "set_splitting",
    splitMode,
    services,
    userMessage: ctx.userMessage,
  };
};

export const SESSION_METHOD_REGISTRY: Readonly<
  Record<SessionMethod, MethodConfig>
> = {
  plan: {
    group: "work",
    tone: "primary",
    iconKey: "ListAlt",
    label: "With Plan + Project Assistant",
    description:
      "Intensive process to sync and plan tasks that are new to the project.",
    steps: [
      { name: "Project Assistant" },
      { name: "Feature Sync" },
      { name: "Plan", gloss: "Creates a detailed step-by-step plan" },
      { name: "Implement", gloss: "Executes the plan" },
    ],
    compatibleWorkItemTypeKeys: STANDARD_AND_BUG_WORK_ITEM_TYPES,
    startsWithoutWorkItem: true,
    // Plan binds to FeatureSync; the workflow drives every turn after the
    // start-run materializes the task-scoped Run.
    discussSubjects: [],
    dispatch: { kind: "workflow", workflowName: WorkflowName.FeatureSync },
  },
  open: {
    group: "work",
    tone: "primary",
    iconKey: "Chat",
    label: "With Project Assistant",
    description: "Runs your prompts with project context.",
    steps: [
      { name: "Project Assistant" },
      { name: "Freeform", gloss: "Responds to your prompt" },
    ],
    compatibleWorkItemTypeKeys: STANDARD_AND_BUG_WORK_ITEM_TYPES,
    startsWithoutWorkItem: true,
    discussSubjects: [],
    dispatch: {
      kind: "handler",
      handlerPromptType: LocalPromptType.FreeForm,
      buildPayload: (ctx): RunCreatePayloadFreeForm => ({
        entity: ctx.entity,
        promptType: "free_form",
        userMessage: ctx.userMessage,
      }),
    },
  },
  quick: {
    group: "work",
    tone: "primary",
    iconKey: "Bolt",
    label: "Task Only",
    description:
      "Best for quick questions or requests, or when you are certain the task and project are in sync.",
    steps: [{ name: "Freeform", gloss: "Responds to your prompt" }],
    compatibleWorkItemTypeKeys: STANDARD_AND_BUG_WORK_ITEM_TYPES,
    startsWithoutWorkItem: true,
    discussSubjects: [],
    dispatch: {
      kind: "handler",
      handlerPromptType: LocalPromptType.Quick,
      buildPayload: (ctx): RunCreatePayloadQuick => ({
        entity: ctx.entity,
        promptType: "quick",
        userMessage: ctx.userMessage,
      }),
    },
  },
  design: {
    group: "design",
    tone: "sessionPurple",
    iconKey: "Architecture",
    label: "System Design",
    description:
      "Works out the design with you and records it in Diagrams and Mockups as proposals.",
    steps: [
      { name: "System Design" },
      { name: "Add system diagrams or design mockups" },
    ],
    compatibleWorkItemTypeKeys: DESIGN_WORK_ITEM_TYPES,
    startsWithoutWorkItem: true,
    discussSubjects: ["PROJECT", "TASK"],
    dispatch: {
      kind: "handler",
      handlerPromptType: LocalPromptType.SystemDesign,
      buildPayload: (ctx): RunCreatePayloadSystemDesign => ({
        entity: ctx.entity,
        promptType: "system_design",
        userMessage: ctx.userMessage,
      }),
    },
  },
  author_tests: {
    group: "work",
    tone: "primary",
    iconKey: "FactCheck",
    label: "Author Tests",
    description:
      "Drafts Tests from this Feature’s requirements and proposes them for your review. Nothing is created until you approve it.",
    compatibleWorkItemTypeKeys: FEATURE_WORK_ITEM_TYPES,
    // Test authoring reads one Feature's requirements, so it always starts on a Feature.
    startsWithoutWorkItem: false,
    discussSubjects: [],
    dispatch: {
      kind: "handler",
      handlerPromptType: LocalPromptType.TestAuthoring,
      buildPayload: (ctx): RunCreatePayloadTestAuthoring => ({
        entity: ctx.entity,
        promptType: "test_authoring",
        userMessage: ctx.userMessage,
      }),
    },
  },
  debug: {
    group: "debug",
    tone: "sessionPurple",
    iconKey: "BugReport",
    label: "Debug",
    description:
      "Investigate a specific bug or runtime failure. The agent focuses on reproducing and diagnosing the issue.",
    compatibleWorkItemTypeKeys: STANDARD_AND_BUG_WORK_ITEM_TYPES,
    startsWithoutWorkItem: true,
    discussSubjects: [],
    dispatch: {
      kind: "handler",
      handlerPromptType: LocalPromptType.Debug,
      buildPayload: (ctx): RunCreatePayloadDebug => ({
        entity: ctx.entity,
        promptType: "debug",
        userMessage: ctx.userMessage,
      }),
    },
  },
  split_by_service: {
    group: "split",
    tone: "info",
    iconKey: "AccountTree",
    label: "Split by Service",
    description:
      "Decompose work across services. The agent generates a focused task proposal for each selected service.",
    compatibleWorkItemTypeKeys: STANDARD_AND_BUG_WORK_ITEM_TYPES,
    startsWithoutWorkItem: true,
    discussSubjects: [],
    dispatch: {
      kind: "handler",
      handlerPromptType: LocalPromptType.SetSplitting,
      buildPayload: (ctx) => buildSetSplittingPayload(ctx, "service"),
    },
  },
  split_by_function: {
    group: "split",
    tone: "info",
    iconKey: "CallSplit",
    label: "Split by Function",
    description:
      "Decompose by functional area. The agent generates focused task proposals grouped by feature or capability.",
    compatibleWorkItemTypeKeys: STANDARD_AND_BUG_WORK_ITEM_TYPES,
    startsWithoutWorkItem: true,
    discussSubjects: [],
    dispatch: {
      kind: "handler",
      handlerPromptType: LocalPromptType.SetSplitting,
      buildPayload: (ctx) => buildSetSplittingPayload(ctx, "feature"),
    },
  },
};

export const getMethodConfig = (method: SessionMethod): MethodConfig =>
  SESSION_METHOD_REGISTRY[method];

export const listSessionMethods = (): readonly SessionMethod[] =>
  Object.keys(SESSION_METHOD_REGISTRY) as SessionMethod[];

export const listCompatibleSessionMethods = (
  workItemTypeKey: string,
): readonly SessionMethod[] =>
  listSessionMethods().filter((method) =>
    SESSION_METHOD_REGISTRY[method].compatibleWorkItemTypeKeys.includes(
      workItemTypeKey,
    ),
  );

/**
 * The handler dispatch a mode's turns run through, or null for a mode that is
 * driven by a workflow. Used both to start a mode and to route later replies
 * in the same conversation, so a reply never depends on whether the mode is
 * still offered for new starts.
 */
export const getHandlerDispatch = (
  method: SessionMethod,
): HandlerMethodDispatch | null => {
  const { dispatch } = SESSION_METHOD_REGISTRY[method];
  return dispatch.kind === "handler" ? dispatch : null;
};

/** Methods offered in a session that has no work item. */
export const listSessionMethodsWithoutWorkItem = (): readonly SessionMethod[] =>
  listSessionMethods().filter(
    (method) => SESSION_METHOD_REGISTRY[method].startsWithoutWorkItem,
  );

/** The modes Discuss offers for this kind of subject, in registry order. */
export const listDiscussSessionMethods = (
  entityType: string,
): readonly SessionMethod[] =>
  listSessionMethods().filter(
    (method) =>
      SESSION_METHOD_REGISTRY[method].discussSubjects.some(
        (subject) => subject === entityType,
      ) && getHandlerDispatch(method) !== null,
  );

/**
 * Payload for the legacy no-`sessionMethod` case — predates the per-method
 * registry and is still hit by callers that launch a session without picking a
 * method explicitly. Emits the historical startup_session shape with optional
 * launch ids.
 */
export const buildDefaultStartupSessionPayload = (
  ctx: BuildPayloadCtx,
): RunCreatePayloadStartupSession & {
  promptType: "startup_session";
} => ({
  entity: ctx.entity,
  promptType: "startup_session",
  ...(ctx.userMessage ? { userMessage: ctx.userMessage } : {}),
  ...(ctx.launchPlanId ? { launchPlanId: ctx.launchPlanId } : {}),
  ...(ctx.launchStepId ? { launchStepId: ctx.launchStepId } : {}),
  ...(ctx.launchStageId ? { launchStageId: ctx.launchStageId } : {}),
});

export const DEFAULT_HANDLER_PROMPT_TYPE: LocalPromptType =
  LocalPromptType.StartupSession;

/**
 * Per-group ordered listing for the wizard's picker, derived from the
 * registry. UI-only session methods such as `validation` are intentionally
 * excluded from this catalog because they do not have a SessionMethod
 * dispatch arm.
 */
export interface SessionMethodGroupListing {
  group: SessionMethodGroup;
  tone: SessionMethodTone;
  methods: readonly SessionMethod[];
}

const groupOrder: readonly SessionMethodGroup[] = [
  "work",
  "design",
  "debug",
  "split",
];
const toneByGroup: Record<SessionMethodGroup, SessionMethodTone> = {
  work: "primary",
  design: "sessionPurple",
  debug: "sessionPurple",
  split: "info",
};

// Preserve the insertion order of the registry table so each group lists its
// methods in the same order they're declared above.
const methodOrder = Object.keys(SESSION_METHOD_REGISTRY) as SessionMethod[];

export const SESSION_METHOD_GROUP_LISTINGS: readonly SessionMethodGroupListing[] =
  groupOrder.map((group) => ({
    group,
    tone: toneByGroup[group],
    methods: methodOrder.filter(
      (method) => SESSION_METHOD_REGISTRY[method].group === group,
    ),
  }));
