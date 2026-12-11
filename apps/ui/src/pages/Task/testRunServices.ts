import type { TestRunServiceNeeds } from "@hey-hey/ui-common/data";

/**
 * Admits only what the run needs when that is known: the Services that test the
 * Services under test, where the run writes, then the Services under test,
 * which it reads. Otherwise every bound Service, preferred ones first. A Service
 * the run guidance names outside this set is requested from inside the run.
 * Mirrors the CLI's choice for a Test monitor node.
 */
export const selectTestRunServices = (
  needs: TestRunServiceNeeds | null,
  boundServiceIds: readonly string[],
  preferredServiceIds: readonly string[],
): string[] => {
  const preferred = preferredServiceIds.filter((id) =>
    boundServiceIds.includes(id),
  );
  const everyBound = [...new Set([...preferred, ...boundServiceIds])];
  if (!needs || needs.underTest.length === 0) {
    return everyBound;
  }

  const needed = [...new Set([...needs.testerIds, ...needs.underTest])].filter(
    (id) => boundServiceIds.includes(id),
  );
  return needed.length > 0 ? needed : everyBound;
};
