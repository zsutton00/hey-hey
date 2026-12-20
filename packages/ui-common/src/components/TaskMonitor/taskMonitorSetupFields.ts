import type { WorkItemTypeMonitorSetupSettingKey } from "../../api";
import type { RuntimeSettingField } from "../AgentSession/ModelSelector";

const runtimeFields = ["provider", "model", "effort", "fastMode"] as const;
type RuntimeGroup = "coordinator" | "reviewer" | "run" | "node";

export function monitorRuntimeFields(
  settings: ReadonlySet<WorkItemTypeMonitorSetupSettingKey>,
  group: RuntimeGroup,
): ReadonlySet<RuntimeSettingField> {
  return new Set(
    runtimeFields.filter((field) => {
      const keys = {
        provider: `${group}Provider`,
        model: `${group}Model`,
        effort: `${group}Effort`,
        fastMode: `${group}FastMode`,
      } as const;
      return settings.has(keys[field]);
    }),
  );
}
