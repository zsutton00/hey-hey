import { legacyStatuses } from "../../../test/fixtures/workItemStatuses";
import { describe, expect, it } from "vitest";
import {
  type TaskResponseDto,
  type UpdateTaskDto,
  type WorkItemTypeDefinitionDto,
} from "../../../api";
import { buildTaskDiff } from "../diffBuilders";
import type { UpdateTaskProposalUpdates } from "../types";

function makeExisting(
  sections: Array<{ key: string; materializedMarkdown: string }>,
): TaskResponseDto {
  return {
    id: "task-1",
    name: "Existing",
    sections: sections.map((s, i) => ({
      id: `section-${i}`,
      key: s.key,
      order: i,
      materializedMarkdown: s.materializedMarkdown,
    })),
  } as unknown as TaskResponseDto;
}

const definition = (
  sections: Array<{ key: string; label: string }>,
): WorkItemTypeDefinitionDto =>
  ({
    key: "CUSTOM",
    name: "Custom",
    sections,
    statuses: legacyStatuses([]),
  }) as unknown as WorkItemTypeDefinitionDto;

describe("buildTaskDiff section labels", () => {
  it.each([
    ["description", "Description"],
    ["acceptanceCriteria", "Acceptance Criteria"],
    ["requirements", "Requirements"],
  ])("labels %s as %s", (key, label) => {
    const existing = makeExisting([{ key, materializedMarkdown: "old body" }]);
    const updates: UpdateTaskDto = {
      sections: [{ key, content: "new body" }],
    };

    const { oldContent, newContent } = buildTaskDiff(
      existing,
      updates,
      {},
      definition([{ key, label }]),
    );

    expect(oldContent).toContain(`### ${label}\nold body`);
    expect(newContent).toContain(`### ${label}\nnew body`);
  });
});

it("renders custom sections in registry order with registry labels", () => {
  const existing = makeExisting([
    { key: "summary", materializedMarkdown: "Old summary" },
    { key: "audience", materializedMarkdown: "Old audience" },
  ]);
  const updates: UpdateTaskDto = {
    sections: [
      { key: "summary", content: "New summary" },
      { key: "undeclared", content: "Hidden" },
      { key: "audience", content: "New audience" },
    ],
  };

  const { oldContent, newContent } = buildTaskDiff(
    existing,
    updates,
    {},
    definition([
      { key: "audience", label: "Intended Audience" },
      { key: "summary", label: "Executive Summary" },
    ]),
  );

  expect(newContent.indexOf("### Intended Audience")).toBeLessThan(
    newContent.indexOf("### Executive Summary"),
  );
  expect(oldContent).toContain("### Intended Audience\nOld audience");
  expect(newContent).toContain("### Executive Summary\nNew summary");
  expect(newContent).not.toContain("Hidden");
});

describe("buildTaskDiff assignee updates", () => {
  it("renders a cleared assignee as none", () => {
    const updates: UpdateTaskDto = { assigneeId: null };

    const { newContent } = buildTaskDiff(makeExisting([]), updates);

    expect(newContent).toContain("**Assignee:** (none)");
  });
});

describe("buildTaskDiff service assignment updates", () => {
  it("renders the current and proposed service sets as resolved names", () => {
    const updates: UpdateTaskProposalUpdates = {
      serviceIds: ["service-api", "service-ui"],
    };

    const { oldContent, newContent } = buildTaskDiff(
      makeExisting([]),
      updates,
      {
        existingServiceNames: ["Legacy API"],
        newServiceNames: ["API", "Web App"],
      },
    );

    expect(oldContent).toContain("**Services:** Legacy API");
    expect(newContent).toContain("**Services:** API, Web App");
    expect(oldContent).not.toContain("service-api");
    expect(newContent).not.toContain("service-ui");
  });

  it("renders an empty proposed service set as none", () => {
    const updates: UpdateTaskProposalUpdates = { serviceIds: [] };

    const { newContent } = buildTaskDiff(makeExisting([]), updates, {
      existingServiceNames: ["API"],
      newServiceNames: [],
    });

    expect(newContent).toContain("**Services:** (none)");
  });
});

it("rejects section diffs without a registry definition", () => {
  expect(() =>
    buildTaskDiff(makeExisting([]), {
      sections: [{ key: "description", content: "Authored description" }],
    }),
  ).toThrow("Task section diffs require the work-item type definition.");
});

describe("buildTaskDiff Test checked items", () => {
  const FEATURE_ID = "11111111-1111-4111-8111-111111111111";
  const KEPT = "33333333-3333-4333-8333-333333333333";
  const ADDED = "55555555-5555-4555-8555-555555555555";
  const testDefinition = {
    key: "TEST",
    name: "Test",
    sections: [
      {
        key: "requirements",
        label: "What this Test checks",
        kind: "json",
        schemaRef: "#/components/schemas/TestRequirementCitations",
      },
    ],
    statuses: legacyStatuses([]),
  } as unknown as WorkItemTypeDefinitionDto;
  const stored = JSON.stringify({
    citations: [
      {
        featureId: FEATURE_ID,
        requirementId: KEPT,
        snapshot: {
          fingerprint: `sha256:${"a".repeat(64)}`,
          takenAt: "2026-11-30T08:00:00.000Z",
        },
      },
    ],
  });

  it("shows what the Test checks without the snapshots Hey Hey stores", () => {
    const proposed = JSON.stringify({
      citations: [
        ...JSON.parse(stored).citations,
        { featureId: FEATURE_ID, requirementId: ADDED },
      ],
    });

    const { oldContent, newContent } = buildTaskDiff(
      makeExisting([{ key: "requirements", materializedMarkdown: stored }]),
      { sections: [{ key: "requirements", content: proposed }] },
      {},
      testDefinition,
    );

    expect(oldContent).toContain(KEPT);
    expect(newContent).toContain(ADDED);
    expect(`${oldContent}${newContent}`).not.toContain("sha256:");
  });

  it("shows no change when only snapshots differ", () => {
    const withoutSnapshot = JSON.stringify({
      citations: [{ featureId: FEATURE_ID, requirementId: KEPT }],
    });

    const { oldContent, newContent } = buildTaskDiff(
      makeExisting([{ key: "requirements", materializedMarkdown: stored }]),
      { sections: [{ key: "requirements", content: withoutSnapshot }] },
      {},
      testDefinition,
    );

    expect(oldContent).toBe("(no changes)");
    expect(newContent).toBe("(no changes)");
  });
});
