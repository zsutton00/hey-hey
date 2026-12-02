import { ProjectModePlace } from "../../api";

export const isModeFilesSection = (input: {
  typeKey: string | undefined;
  key: string;
  kind: string | undefined;
}): boolean =>
  input.typeKey === "MODE" && input.key === "files" && input.kind === "json";

export const MODE_SETTINGS_SCHEMA_REF =
  "#/components/schemas/ProjectModeSettings";
const MODE_SETTINGS_SCHEMA_VERSION = "project-mode-settings.v1";

export const isModeSettingsSection = (input: {
  typeKey: string | undefined;
  key: string;
  kind: string | undefined;
}): boolean =>
  input.typeKey === "MODE" && input.key === "settings" && input.kind === "json";

export type ModePlace = ProjectModePlace;

/** Places in the order the settings screen lists them. */
export const MODE_PLACES: readonly ModePlace[] = [
  ProjectModePlace.CodingSession,
  ProjectModePlace.Discuss,
];

export interface ModeSettingsValue {
  enabled: boolean;
  /**
   * The MODE's own eligible work-item type keys, or null when the MODE has
   * no list and keeps the default (Standard tasks only).
   */
  eligibleWorkItemTypeKeys: string[] | null;
  /** Where the MODE can start, or null when unset (coding sessions only). */
  availableIn: ModePlace[] | null;
  /** The declared session role, kept as stored so saving never drops it. */
  sessionRole: string | null;
}

export type ModeProjectAssistantSetting =
  ({ status: "valid" } & ModeSettingsValue) | { status: "invalid" };

const DEFAULT_MODE_SETTING: ModeProjectAssistantSetting = {
  status: "valid",
  enabled: true,
  eligibleWorkItemTypeKeys: null,
  availableIn: null,
  sessionRole: null,
};

const MODE_PLACE_VALUES: ReadonlySet<string> = new Set(MODE_PLACES);

const isModePlace = (value: unknown): value is ModePlace =>
  typeof value === "string" && MODE_PLACE_VALUES.has(value);

/** Where a MODE can start; an unset value means coding sessions only. */
export const resolveModeAvailableIn = (
  availableIn: readonly ModePlace[] | null,
): readonly ModePlace[] => availableIn ?? [ProjectModePlace.CodingSession];

/**
 * Reads the stored MODE settings. An absent settings section means the MODE
 * predates the setting, which the platform treats as Project Assistant enabled,
 * default type eligibility, and coding sessions only.
 */
export const readModeProjectAssistantSetting = (
  content: unknown,
): ModeProjectAssistantSetting => {
  let decoded = content;
  if (decoded === undefined || decoded === null) {
    return DEFAULT_MODE_SETTING;
  }
  if (typeof decoded === "string") {
    if (!decoded.trim()) return DEFAULT_MODE_SETTING;
    try {
      decoded = JSON.parse(decoded) as unknown;
    } catch {
      return { status: "invalid" };
    }
  }
  if (
    typeof decoded !== "object" ||
    decoded === null ||
    Array.isArray(decoded)
  ) {
    return { status: "invalid" };
  }
  const record = decoded as Record<string, unknown>;
  const projectAssistant = record.projectAssistant as
    Record<string, unknown> | undefined;
  if (
    record.schemaVersion !== MODE_SETTINGS_SCHEMA_VERSION ||
    typeof projectAssistant !== "object" ||
    projectAssistant === null ||
    typeof projectAssistant.enabled !== "boolean"
  ) {
    return { status: "invalid" };
  }
  const keys = record.eligibleWorkItemTypeKeys;
  if (
    keys !== undefined &&
    (!Array.isArray(keys) ||
      keys.length === 0 ||
      !keys.every((key) => typeof key === "string" && key.length > 0))
  ) {
    return { status: "invalid" };
  }
  const places = record.availableIn;
  if (
    places !== undefined &&
    (!Array.isArray(places) ||
      places.length === 0 ||
      !places.every(isModePlace) ||
      new Set(places).size !== places.length)
  ) {
    return { status: "invalid" };
  }
  const sessionRole = record.sessionRole;
  if (sessionRole !== undefined && typeof sessionRole !== "string") {
    return { status: "invalid" };
  }
  return {
    status: "valid",
    enabled: projectAssistant.enabled,
    eligibleWorkItemTypeKeys: keys === undefined ? null : [...keys].sort(),
    availableIn: places === undefined ? null : sortPlaces(places),
    sessionRole: sessionRole ?? null,
  };
};

const sortPlaces = (places: readonly ModePlace[]): ModePlace[] =>
  MODE_PLACES.filter((place) => places.includes(place));

/**
 * Serializes the whole MODE settings section, so changing one setting keeps
 * the others. An empty type list is omitted so the MODE keeps its default
 * eligibility rather than becoming unlaunchable.
 */
export const serializeModeSettings = (value: ModeSettingsValue): string => {
  const keys = value.eligibleWorkItemTypeKeys;
  return JSON.stringify({
    schemaVersion: MODE_SETTINGS_SCHEMA_VERSION,
    projectAssistant: { enabled: value.enabled },
    ...(value.sessionRole !== null ? { sessionRole: value.sessionRole } : {}),
    ...(keys && keys.length > 0
      ? { eligibleWorkItemTypeKeys: Array.from(new Set(keys)).sort() }
      : {}),
    ...(value.availableIn !== null && value.availableIn.length > 0
      ? { availableIn: sortPlaces(value.availableIn) }
      : {}),
  });
};

/**
 * True when the MODE is limited to Feature work items in a way no place can
 * reach: it applies to Features, but coding-session setup cannot be opened
 * from a Feature page and the MODE is not available in Discuss.
 */
export const isModeUnreachableFromFeatures = (
  value: Pick<ModeSettingsValue, "eligibleWorkItemTypeKeys" | "availableIn">,
): boolean =>
  (value.eligibleWorkItemTypeKeys ?? []).includes("FEATURE") &&
  !resolveModeAvailableIn(value.availableIn).includes(ProjectModePlace.Discuss);
