/** The built-in types worked on in a coding session: Task and Bug. */
export const IMPLEMENTATION_TYPE_KEYS: ReadonlySet<string> = new Set([
  "STANDARD",
  "BUG",
]);

/**
 * Whether a type in effect is Hey Hey's own, or a project's override of it. A
 * project-owned type that merely reuses a built-in key is not.
 */
export const isBuiltInSource = (effectiveSource: string | undefined): boolean =>
  effectiveSource === "CANONICAL" || effectiveSource === "CANONICAL_OVERRIDE";
