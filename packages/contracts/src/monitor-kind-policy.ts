import type { TaskMonitorExecutionNodeLaunchConfiguration } from "./generated/api/models/task-monitor-execution-node-launch-configuration.js";
import type { WorkItemTypeMonitorKind } from "./generated/api/models/work-item-type-monitor-kind.js";

const coordinatorRuntimeSettings = new Set<string>([
  "coordinatorProvider",
  "coordinatorModel",
  "coordinatorEffort",
  "coordinatorFastMode",
]);

export function monitorHasCoordinatorRuntimeSettings(
  kind: Pick<WorkItemTypeMonitorKind, "setupSettings"> | undefined,
): boolean {
  return (
    kind?.setupSettings?.some(({ setting }) =>
      coordinatorRuntimeSettings.has(setting),
    ) ?? false
  );
}

const coordinatorSetupSettings = new Set([
  ...coordinatorRuntimeSettings,
  "review",
  "reviewerProvider",
  "reviewerModel",
  "reviewerEffort",
  "reviewerFastMode",
]);

export function monitorSetupSettingUnavailableReason(
  kind: Pick<WorkItemTypeMonitorKind, "supervision" | "fixedAgentMode">,
  setting: string,
): string | undefined {
  if (
    kind.supervision?.type === "DIRECT_ACCEPTANCE" &&
    coordinatorSetupSettings.has(setting)
  ) {
    return "unavailable under direct acceptance";
  }
  if (
    kind.fixedAgentMode !== undefined &&
    (setting === "nodeMethod" || setting === "runMethod")
  ) {
    return "unavailable with a fixed agent mode";
  }
  return undefined;
}

/** Supported combinations, shared by configuration and execution boundaries. */
export function monitorOperationPolicyIssues(
  kind: WorkItemTypeMonitorKind,
): string[] {
  const { start, done, supervision, acceptance } = kind;
  const issues: string[] = [];
  const reject = (reason: string): void => {
    issues.push(`"${kind.key}" monitor kind: ${reason}`);
  };
  if (
    kind.fixedAgentMode === undefined &&
    kind.allowedLaunchMethods.length === 0
  ) {
    reject("at least one launch method or a fixed agent mode is required");
  }
  if (
    kind.fixedAgentMode !== undefined &&
    kind.allowedLaunchMethods.length > 0
  ) {
    reject("a fixed agent mode cannot offer launch methods");
  }
  for (const { setting } of kind.setupSettings ?? []) {
    const reason = monitorSetupSettingUnavailableReason(kind, setting);
    if (reason !== undefined) {
      reject(`setup setting "${setting}" is ${reason}`);
    }
  }
  if (done?.type === "ITEM_STATUS" && done.status !== "COMPLETED") {
    reject(
      "ITEM_STATUS requires canonical COMPLETED; an intermediate status cannot complete Task execution",
    );
  }
  if (acceptance?.type === "COMPLETE_ITEM") {
    if (done && done.type !== "ITEM_STATUS") {
      reject("COMPLETE_ITEM requires ITEM_STATUS COMPLETED");
    }
    if (supervision && supervision.type !== "COORDINATOR_REVIEW") {
      reject("COMPLETE_ITEM requires COORDINATOR_REVIEW");
    }
  }
  if (acceptance?.type === "NO_STATUS_CHANGE") {
    if (done && done.type !== "NORMALIZED_RESULT") {
      reject("NO_STATUS_CHANGE acceptance requires NORMALIZED_RESULT");
    }
    if (start && start.type !== "NO_STATUS_CHANGE") {
      reject("NO_STATUS_CHANGE acceptance requires NO_STATUS_CHANGE start");
    }
  }
  if (
    supervision?.type === "DIRECT_ACCEPTANCE" &&
    done &&
    done.type !== "NORMALIZED_RESULT"
  ) {
    reject("DIRECT_ACCEPTANCE requires NORMALIZED_RESULT");
  }
  return issues;
}

/** Checks saved node launch selections against the current effective kind. */
export function monitorNodeLaunchIssues(
  kind: Pick<
    WorkItemTypeMonitorKind,
    | "key"
    | "fixedAgentMode"
    | "allowedLaunchMethods"
    | "allowedRuntimeProviders"
    | "allowedReasoningEfforts"
  >,
  launch: Pick<
    TaskMonitorExecutionNodeLaunchConfiguration,
    "provider" | "reasoningEffort"
  > & {
    method?: TaskMonitorExecutionNodeLaunchConfiguration["method"];
  },
): string[] {
  const issues: string[] = [];
  if (kind.fixedAgentMode !== undefined) {
    if (launch.method !== undefined) {
      issues.push(
        `uses launch method "${launch.method}", but the "${kind.key}" monitor kind fixes agent mode "${kind.fixedAgentMode}"`,
      );
    }
  } else if (
    launch.method === undefined ||
    !kind.allowedLaunchMethods.includes(launch.method)
  ) {
    issues.push(
      `uses launch method "${launch.method ?? "(missing)"}", which the "${kind.key}" monitor kind does not allow (allowed: ${kind.allowedLaunchMethods.join(", ")})`,
    );
  }
  if (!kind.allowedRuntimeProviders.includes(launch.provider)) {
    issues.push(
      `uses runtime provider "${launch.provider}", which the "${kind.key}" monitor kind does not allow (allowed: ${kind.allowedRuntimeProviders.join(", ")})`,
    );
  }
  if (!kind.allowedReasoningEfforts.includes(launch.reasoningEffort)) {
    issues.push(
      `uses reasoning effort "${launch.reasoningEffort}", which the "${kind.key}" monitor kind does not allow (allowed: ${kind.allowedReasoningEfforts.join(", ")})`,
    );
  }
  return issues;
}
