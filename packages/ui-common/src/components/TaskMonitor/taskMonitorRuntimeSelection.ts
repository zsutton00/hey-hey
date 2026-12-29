import type {
  TaskMonitorLaunchProvider,
  TaskMonitorRuntimeSelection,
} from "../../api";
import {
  activateCapabilityCatalogMachine,
  supportsFastMode,
} from "../AgentSession/capabilityCatalog";
import {
  readSurfaceSelection,
  writeSurfaceSelection,
} from "../AgentSession/surfaceSelectionMemory";

/**
 * Fast mode is kept as an explicit true/false where the catalog supports it for the
 * provider and model, and omitted where it does not.
 */
export const normalizeFastMode = <
  T extends {
    provider: TaskMonitorLaunchProvider;
    model: string;
    fastMode?: boolean;
  },
>(
  selection: T,
): Omit<T, "fastMode"> & { fastMode?: boolean } => {
  const { fastMode, ...base } = selection;
  return supportsFastMode(selection.provider, selection.model)
    ? { ...base, fastMode: fastMode ?? false }
    : base;
};

/**
 * Records the user's choice for a monitor-level picker, so the next new
 * monitor can start from it. Never a saved monitor value.
 */
export const rememberTaskMonitorRuntime = (
  surfaceId: string,
  selection: TaskMonitorRuntimeSelection,
): void => {
  const normalized = normalizeFastMode(selection);
  writeSurfaceSelection(surfaceId, {
    provider: normalized.provider,
    model: normalized.model,
    reasoningEffort: normalized.reasoningEffort ?? null,
    ...(normalized.fastMode === undefined
      ? {}
      : { fastMode: normalized.fastMode }),
  });
};

/**
 * The last choice remembered for a monitor-level picker, reconciled to the
 * catalog of the machine the monitor runs on, or null when there is none or
 * that catalog offers nothing for it. The catalog helpers answer for the last
 * activated machine, so the monitor's machine is activated first when known.
 */
export const rememberedTaskMonitorRuntime = (
  surfaceId: string,
  machineId: string | null,
): TaskMonitorRuntimeSelection | null => {
  if (machineId) {
    activateCapabilityCatalogMachine(machineId);
  }
  const remembered = readSurfaceSelection(surfaceId);
  if (!remembered) {
    return null;
  }

  return normalizeFastMode({
    provider: remembered.provider,
    model: remembered.model,
    ...(remembered.reasoningEffort === null
      ? {}
      : { reasoningEffort: remembered.reasoningEffort }),
    ...(remembered.fastMode === undefined
      ? {}
      : { fastMode: remembered.fastMode }),
  });
};
