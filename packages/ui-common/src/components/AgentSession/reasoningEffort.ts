const KNOWN_EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
  default: "Default",
};

/** An effort id is whatever the provider's catalog reported; only emptiness is rejected. */
export const isReasoningEffortId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

/** Readable label for an effort id; ids this app has never seen are title-cased. */
export const reasoningEffortLabel = (effort: string): string => {
  const known = KNOWN_EFFORT_LABELS[effort];
  if (known !== undefined) {
    return known;
  }
  const words = effort.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
