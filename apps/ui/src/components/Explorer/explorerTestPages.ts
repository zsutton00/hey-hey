import type { ExplorerWorkItemQueryState } from "./ExplorerWorkItemQuery";

/** The most Tests one page of the work-item list can hold. */
export const TEST_PAGE_SIZE = 500;

export type TestPages = Readonly<Record<number, ExplorerWorkItemQueryState>>;

/** An equivalent report holds the same Tests in the same order and the same error. */
export const isSamePageReport = (
  a: ExplorerWorkItemQueryState,
  b: ExplorerWorkItemQueryState,
): boolean =>
  a.error === b.error &&
  a.isLoading === b.isLoading &&
  a.workItems.length === b.workItems.length &&
  a.workItems.every((workItem, index) => workItem === b.workItems[index]);

/**
 * Joins the settled pages reported so far into one Explorer state. A page that
 * has not reported is still being read. A full page means more may follow, so
 * the result stays loading until the next page has reported;
 * a short page ends the list. Pages after a short page, left over from an
 * earlier longer list, are ignored.
 */
export const mergeTestPages = (
  pages: TestPages,
): ExplorerWorkItemQueryState => {
  const workItems: ExplorerWorkItemQueryState["workItems"] = [];
  const seen = new Set<string>();

  for (let page = 1; ; page += 1) {
    const state = pages[page];
    if (!state) {
      return { workItems, isLoading: true, error: null };
    }

    for (const workItem of state.workItems) {
      if (!seen.has(workItem.id)) {
        seen.add(workItem.id);
        workItems.push(workItem);
      }
    }

    if (state.error) {
      return { workItems, isLoading: false, error: state.error };
    }
    if (state.workItems.length < TEST_PAGE_SIZE) {
      return { workItems, isLoading: false, error: null };
    }
  }
};
