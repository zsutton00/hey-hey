import isEqual from "lodash/isEqual.js";
import type {
  FeatureRequirementRecord,
  ProposalReconciliationState,
  ProposalResponseDto,
} from "../../api";
import { readFeatureRequirementsSection } from "../../utils/featureRequirementsSection";
import { serializeFeatureRequirementsSection } from "../../utils/featureRequirementsEditing";
import {
  isContentRecord,
  threeWayFields,
  threeWayValue,
  equivalentContent,
  normalizeReconciliationContent,
  projectThreeWayReview,
  type ThreeWayProjection,
} from "./threeWayProjection";

export interface ResolutionItem {
  path: string;
  requirementId?: string;
  /** The value the proposal was written against, for an agent asked to merge. */
  original?: unknown;
  current: unknown;
  proposed: unknown;
}

/** Which version of an item the reviewer has chosen to keep. */
export type ResolutionChoice = "current" | "proposal" | "merged";

/**
 * The reviewer's decision for one item. Current and Proposal come from the item itself and
 * never change; a merge is kept beside them so switching away and back does not lose it.
 */
export interface ItemResolution {
  choice: ResolutionChoice;
  merged?: { value: unknown };
}

export type ResolutionChoices = Readonly<Record<string, ItemResolution>>;

export const resolutionKey = (
  item: Pick<ResolutionItem, "path" | "requirementId">,
): string => `${item.path}:${item.requirementId ?? ""}`;

/** The item's value inside complete proposal content. */
export function resolutionValue(
  content: Record<string, unknown>,
  item: Pick<ResolutionItem, "path" | "requirementId">,
): unknown {
  const value = threeWayValue(
    normalizeReconciliationContent(content),
    item.path,
  );
  return item.requirementId
    ? records(value)?.find((record) => record.id === item.requirementId)
    : value;
}

/**
 * Starts each item from the content being edited: a value equal to Current or Proposal selects
 * that version, and anything else (an earlier saved merge) becomes the selected Merged version.
 */
export function initialResolutions(
  items: readonly ResolutionItem[],
  start: Record<string, unknown>,
): Record<string, ItemResolution> {
  return Object.fromEntries(
    items.map((item) => {
      const value = resolutionValue(start, item);
      if (equivalentContent(value, item.current)) {
        return [resolutionKey(item), { choice: "current" }];
      }
      if (equivalentContent(value, item.proposed)) {
        return [resolutionKey(item), { choice: "proposal" }];
      }
      return [resolutionKey(item), { choice: "merged", merged: { value } }];
    }),
  );
}

export function chosenValue(
  item: ResolutionItem,
  resolution: ItemResolution | undefined,
): unknown {
  if (resolution?.choice === "merged" && resolution.merged) {
    return resolution.merged.value;
  }
  return resolution?.choice === "current" ? item.current : item.proposed;
}

/** The content Update proposal saves: each item's chosen version written into the start. */
export function applyResolutions(
  start: Record<string, unknown>,
  items: readonly ResolutionItem[],
  choices: ResolutionChoices,
): Record<string, unknown> {
  return items.reduce(
    (result, item) =>
      writeResolution(
        result,
        item,
        chosenValue(item, choices[resolutionKey(item)]),
      ),
    start,
  );
}
export function records(
  value: unknown,
): readonly FeatureRequirementRecord[] | undefined {
  const parsed = readFeatureRequirementsSection(value);
  return parsed.status === "valid" || parsed.status === "valid-empty"
    ? parsed.records
    : parsed.status === "absent"
      ? []
      : undefined;
}
/** Pending corrections can retain reconciliation status without detailed overlap entries. */
export function resolutionConflictPaths(
  projection: ThreeWayProjection,
  state: Pick<
    ProposalReconciliationState,
    "overlaps" | "conflictingPaths" | "status"
  >,
): string[] {
  const paths = [
    ...new Set([
      ...state.conflictingPaths,
      ...state.overlaps.map((overlap) => overlap.path),
    ]),
  ];
  if (
    paths.length ||
    !["RECONCILIATION_REQUIRED", "AGENT_FIX_REQUIRED"].includes(state.status)
  )
    return paths;
  // Keep changed live content available for an explicit choice; this does not classify
  // new conflicts or alter API-owned application eligibility.
  return threeWayFields(projection).filter(
    (path) =>
      !equivalentContent(
        threeWayValue(projection.original, path),
        threeWayValue(projection.live, path),
      ),
  );
}
export function resolutionItems(
  projection: ThreeWayProjection,
  conflicts: readonly string[] = [],
): ResolutionItem[] {
  return threeWayFields(projection).flatMap((path): ResolutionItem[] => {
    if (
      (projection.live?.type ?? projection.intended?.type) === "FEATURE" &&
      ["priority", "assigneeId", "dueDate", "status"].includes(path)
    )
      return [];
    const original = threeWayValue(projection.original, path);
    const current = threeWayValue(projection.live, path);
    const proposed = threeWayValue(projection.intended, path);
    if (path === "sections.requirements") {
      const before = records(original),
        now = records(current),
        after = records(proposed);
      if (before && now && after) {
        const ids = new Set([...before, ...after].map((record) => record.id));
        const individualConflicts = conflicts
          .filter((conflict) => conflict.startsWith(`${path}.records.`))
          .map((conflict) => conflict.slice(`${path}.records.`.length))
          .filter((id) => id.length > 0);
        return [...ids]
          .filter((id) => {
            if (individualConflicts.length > 0) {
              return individualConflicts.includes(id);
            }
            return !isEqual(
              before.find((record) => record.id === id),
              after.find((record) => record.id === id),
            );
          })
          .map((id) => ({
            path,
            requirementId: id,
            original: before.find((r) => r.id === id),
            current: now.find((r) => r.id === id),
            proposed: after.find((r) => r.id === id),
          }));
      }
    }
    return isEqual(original, proposed) &&
      !conflicts.some(
        (conflict) => conflict === path || conflict.startsWith(`${path}.`),
      )
      ? []
      : [{ path, original, current, proposed }];
  });
}
export function writeResolution(
  result: Record<string, unknown>,
  item: ResolutionItem,
  value: unknown,
): Record<string, unknown> {
  if (!item.path.startsWith("sections.")) {
    const next = { ...result };
    if (value === undefined) delete next[item.path];
    else next[item.path] = value;
    return next;
  }
  const key = item.path.slice(9);
  const existing = Array.isArray(result.sections)
    ? result.sections.find((s) => isContentRecord(s) && s.key === key)
        ?.materializedMarkdown
    : isContentRecord(result.sections)
      ? result.sections[key]
      : undefined;
  let content = value;
  if (item.requirementId) {
    const all = records(existing) ?? [];
    const replacement = records({ records: value ? [value] : [] });
    if (!replacement) return result;
    const next = all.flatMap((record) =>
      record.id === item.requirementId ? replacement : [record],
    );
    if (!all.some((record) => record.id === item.requirementId))
      next.push(...replacement);
    content = serializeFeatureRequirementsSection(next);
  }
  if (Array.isArray(result.sections)) {
    const sections = result.sections
      .filter(
        (s) => !(isContentRecord(s) && s.key === key && content === undefined),
      )
      .map((s) =>
        isContentRecord(s) && s.key === key
          ? {
              ...s,
              materializedMarkdown:
                typeof content === "string" ? content : JSON.stringify(content),
            }
          : s,
      );
    if (
      content !== undefined &&
      !sections.some((s) => isContentRecord(s) && s.key === key)
    ) {
      sections.push({
        key,
        materializedMarkdown:
          typeof content === "string" ? content : JSON.stringify(content),
      });
    }
    return { ...result, sections };
  }
  const sections = {
    ...(isContentRecord(result.sections) ? result.sections : {}),
  };
  if (content === undefined) delete sections[key];
  else sections[key] = content;
  return { ...result, sections };
}

/** Keep live-only requirement edits even when another row in the section conflicts. */
export function preserveUnaffectedRequirements(
  result: Record<string, unknown>,
  projection: ThreeWayProjection,
): Record<string, unknown> {
  const path = "sections.requirements";
  const before = records(threeWayValue(projection.original, path));
  const current = records(threeWayValue(projection.live, path));
  const proposed = records(threeWayValue(projection.intended, path));
  if (!before || !current || !proposed) return result;
  let next = result;
  for (const id of new Set(
    [...before, ...current].map((record) => record.id),
  )) {
    const original = before.find((record) => record.id === id);
    const intended = proposed.find((record) => record.id === id);
    if (isEqual(original, intended))
      next = writeResolution(
        next,
        { path, requirementId: id, current: undefined, proposed: undefined },
        current.find((record) => record.id === id),
      );
  }
  return next;
}

/** The items the editor offers for this proposal: only what it changes or what conflicts. */
export function scopedResolutionItems(
  proposal: ProposalResponseDto,
  state: ProposalReconciliationState,
): ResolutionItem[] {
  const projection = projectThreeWayReview(proposal, state);
  return resolutionItems(
    projection,
    resolutionConflictPaths(projection, state),
  );
}
