import { compareTestTreeOrder } from "@hey-hey/ui-common/utils";
import type { ExplorerNode } from "./types";

/**
 * The one order Explorer siblings are shown in. Tests keep the tree order the
 * API uses for suites (creation time, then id), so a suite's children read the
 * way a run will take them; every other type is listed by name.
 */
export const compareExplorerSiblings = (
  a: ExplorerNode,
  b: ExplorerNode,
): number => {
  if (a.isBuiltInTest && b.isBuiltInTest) {
    return compareTestTreeOrder(a, b);
  }

  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
};
