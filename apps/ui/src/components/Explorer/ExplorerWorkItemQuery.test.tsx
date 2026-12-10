import {
  WorkStatus,
  type WorkItemTypeDefinitionDto,
  type WorkItemTypeSummaryDto,
} from "@hey-hey/contracts/api";
import {
  useFeatureHierarchy,
  useFeatureDocumentContent,
  useWorkItems,
} from "@hey-hey/ui-common/data";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WORK_ITEM_TYPE_KEYS } from "../../types/workItemTypes";
import { ExplorerWorkItemQuery } from "./ExplorerWorkItemQuery";

vi.mock("@hey-hey/ui-common/data", () => ({
  useWorkItems: vi.fn(),
  useFeatureHierarchy: vi.fn(),
  useFeatureDocumentContent: vi.fn(),
}));

const useWorkItemsMock = vi.mocked(useWorkItems);

const renderQuery = (
  typeKey: string,
  effectiveSource: WorkItemTypeSummaryDto["effectiveSource"] = "PROJECT_CUSTOM",
) =>
  render(
    <ExplorerWorkItemQuery
      organizationId="organization-1"
      projectId="project-1"
      definition={{ key: typeKey } as WorkItemTypeDefinitionDto}
      effectiveSource={effectiveSource}
      enabled
      onStateChange={vi.fn()}
    />,
  );

describe("ExplorerWorkItemQuery", () => {
  beforeEach(() => {
    vi.mocked(useFeatureHierarchy).mockReturnValue({
      roots: [],
      nodes: new Map(),
      isLoading: false,
      isReady: true,
      isFetching: false,
      error: null,
      resolveRoot: () => null,
    });
    vi.mocked(useFeatureDocumentContent).mockReturnValue({
      entries: new Map(),
      retry: vi.fn(),
    });
    useWorkItemsMock.mockReturnValue({
      error: null,
      isLoading: false,
      workItems: [],
    } as unknown as ReturnType<typeof useWorkItems>);
  });

  it("loads active goals without tracked-entity snapshots", () => {
    renderQuery(WORK_ITEM_TYPE_KEYS.Goal);

    expect(useWorkItemsMock).toHaveBeenCalledWith(
      "organization-1",
      "task",
      "project-1",
      undefined,
      expect.objectContaining({
        includeTrackedEntities: false,
        status: WorkStatus.Active,
        taskType: WORK_ITEM_TYPE_KEYS.Goal,
      }),
    );
  });

  it("loads feature roots from the hierarchy without a work-item structure query", () => {
    renderQuery(WORK_ITEM_TYPE_KEYS.Feature);
    expect(useWorkItemsMock).not.toHaveBeenCalled();
    expect(useFeatureHierarchy).toHaveBeenCalledWith(
      "organization-1",
      "project-1",
    );
    expect(useFeatureDocumentContent).toHaveBeenCalledWith(
      "organization-1",
      "project-1",
      [],
      undefined,
      "metadata",
    );
  });

  it("loads active, execution-ready, and draft plans", () => {
    renderQuery("PLAN");

    expect(useWorkItemsMock).toHaveBeenCalledWith(
      "organization-1",
      "task",
      "project-1",
      undefined,
      expect.objectContaining({
        status: [WorkStatus.Active, WorkStatus.Ready, WorkStatus.Backlog],
        taskType: "PLAN",
      }),
    );
  });

  it("loads custom type roots without imposing built-in status filters", () => {
    renderQuery("CUSTOM_DELIVERABLE");

    const options = useWorkItemsMock.mock.calls[0]?.[4];
    expect(options).toEqual(
      expect.objectContaining({
        parentTaskId: null,
        taskType: "CUSTOM_DELIVERABLE",
      }),
    );
    expect(options).not.toHaveProperty("status");
    expect(options).not.toHaveProperty("includeTrackedEntities");
  });

  describe("the built-in Test type", () => {
    const test = (index: number) => ({
      id: `test-${String(index).padStart(4, "0")}`,
      name: `Test ${index}`,
      type: "TEST",
    });
    const pageOf = (items: ReturnType<typeof test>[], page: number) =>
      items.slice((page - 1) * 500, page * 500);

    const renderBuiltInTestQuery = (onStateChange = vi.fn()) =>
      render(
        <ExplorerWorkItemQuery
          organizationId="organization-1"
          projectId="project-1"
          definition={{ key: "TEST" } as WorkItemTypeDefinitionDto}
          effectiveSource="CANONICAL"
          enabled
          onStateChange={onStateChange}
        />,
      );

    it("reads nested Tests, oldest first, rather than only roots", () => {
      renderBuiltInTestQuery();

      const options = useWorkItemsMock.mock.calls[0]?.[4];
      expect(options).toEqual(
        expect.objectContaining({
          taskType: "TEST",
          page: 1,
          limit: 500,
          sortBy: "createdAt",
          sortDir: "asc",
        }),
      );
      expect(options).not.toHaveProperty("parentTaskId");
    });

    // These mocks return a fresh result object and list on every call, so a
    // page that is reported again with the same Tests must cause no update.
    it("reads every page and reports the whole list only once the last page is in", () => {
      const all = Array.from({ length: 503 }, (_, index) => test(index));
      useWorkItemsMock.mockImplementation(
        (_org, _type, _project, _id, options) =>
          ({
            error: null,
            isLoading: false,
            workItems: pageOf(all, options?.page ?? 1),
          }) as unknown as ReturnType<typeof useWorkItems>,
      );
      const onStateChange = vi.fn();

      renderBuiltInTestQuery(onStateChange);

      const final = onStateChange.mock.lastCall?.[1];
      expect(final.isLoading).toBe(false);
      expect(final.workItems.map((item: { id: string }) => item.id)).toEqual(
        all.map((item) => item.id),
      );
      expect(useWorkItemsMock.mock.calls.map((call) => call[4]?.page)).toEqual(
        expect.arrayContaining([1, 2]),
      );
      expect(
        useWorkItemsMock.mock.calls.some((call) => call[4]?.page === 3),
      ).toBe(false);
      expect(onStateChange.mock.calls.length).toBeLessThanOrEqual(4);
    });

    it("stays loading, without repeated updates, while the second page is pending", () => {
      const all = Array.from({ length: 500 }, (_, index) => test(index));
      useWorkItemsMock.mockImplementation(
        (_org, _type, _project, _id, options) =>
          ({
            error: null,
            isLoading: options?.page === 2,
            workItems: options?.page === 2 ? [] : all,
          }) as unknown as ReturnType<typeof useWorkItems>,
      );
      const onStateChange = vi.fn();

      renderBuiltInTestQuery(onStateChange);

      const final = onStateChange.mock.lastCall?.[1];
      expect(final.isLoading).toBe(true);
      expect(final.error).toBeNull();
      expect(final.workItems).toHaveLength(500);
      expect(onStateChange.mock.calls.length).toBeLessThanOrEqual(4);
    });

    it("settles with the failure when the second page fails", () => {
      const all = Array.from({ length: 500 }, (_, index) => test(index));
      useWorkItemsMock.mockImplementation(
        (_org, _type, _project, _id, options) =>
          options?.page === 2
            ? ({
                error: new Error("page 2 failed"),
                isLoading: false,
                workItems: [],
              } as unknown as ReturnType<typeof useWorkItems>)
            : ({
                error: null,
                isLoading: false,
                workItems: all,
              } as unknown as ReturnType<typeof useWorkItems>),
      );
      const onStateChange = vi.fn();

      renderBuiltInTestQuery(onStateChange);

      const final = onStateChange.mock.lastCall?.[1];
      expect(final.error).toEqual(new Error("page 2 failed"));
      expect(final.isLoading).toBe(false);
      expect(final.workItems).toHaveLength(500);
      expect(onStateChange.mock.calls.length).toBeLessThanOrEqual(4);
    });
  });
});
