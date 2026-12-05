type Hook = (...args: unknown[]) => unknown;
type TypeHooks = Record<string, unknown>;
type ByKeyResult = {
  workItemTypeSummary?: object;
  workItemTypeDefinition?: object;
};

/**
 * Serves the full-definition and single-listing type hooks from whatever a
 * test already mocks for the type list and the by-key read.
 */
export function withTypeReadMocks(mock: TypeHooks, actual: TypeHooks) {
  const result: TypeHooks = { ...mock };
  const isMocked = (name: string) =>
    name in mock && mock[name] !== actual[name];

  if (isMocked("useWorkItemTypes")) {
    result.useWorkItemTypeDefinitions = (...args: unknown[]) =>
      (mock.useWorkItemTypes as Hook)(...args);
  }
  if (isMocked("useWorkItemTypeByKey")) {
    result.useWorkItemTypeListing = (...args: unknown[]) => {
      const read = ((mock.useWorkItemTypeByKey as Hook)(...args) ??
        {}) as ByKeyResult;
      return {
        ...read,
        workItemTypeListing:
          read.workItemTypeSummary ??
          (read.workItemTypeDefinition && {
            definition: read.workItemTypeDefinition,
          }),
      };
    };
  }
  return result;
}
