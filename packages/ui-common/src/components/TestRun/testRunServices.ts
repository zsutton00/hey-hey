import type { TestRunServiceNeeds } from "../../data/hooks/useTestRunServiceNeeds";

/**
 * Admits only the Services known to be needed: the one that tests the Services
 * under test, where the run writes, then the Services under test, which it
 * reads. When several Services test them, the agent picks one from their
 * descriptions and asks for access, so none is admitted here for testing. When
 * the needs could not be read, only the Services linked to the Test. Empty when
 * nothing is known. Mirrors the CLI's choice for a Test monitor node.
 */
export const selectTestRunServices = (
  needs: TestRunServiceNeeds | null,
  boundServiceIds: readonly string[],
  linkedServiceIds: readonly string[],
): string[] => {
  const testerIds = new Set(needs?.testerIds);
  const onlyTesterIds = testerIds.size === 1 ? [...testerIds] : [];
  const needed = needs
    ? [...onlyTesterIds, ...needs.underTest]
    : linkedServiceIds;
  return [...new Set(needed)].filter((id) => boundServiceIds.includes(id));
};

/**
 * The admitted Services recorded as testing the checked code, where the run may
 * write a script, so the person chooses where they work. Normally one; empty
 * when it is not known yet, and the access card then asks for its place.
 */
export const selectTestingServices = (
  needs: TestRunServiceNeeds | null,
  runServiceIds: readonly string[],
): string[] => runServiceIds.filter((id) => needs?.testerIds.includes(id));
