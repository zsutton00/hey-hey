import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { nodeOf } from "../../../test/workItemGraphQLAnswers";
import { useVisualArtifacts } from "../useVisualArtifacts";

type Variables = {
  type: string;
  parentTaskId?: string;
  relatedTo?: { entityId: string; edgeTypes: string[] };
};

const item = (id: string, type: string, parentTaskId: string | null) => ({
  id,
  type,
  name: id,
  status: "ACTIVE",
  parentTaskId,
});

describe("useVisualArtifacts", () => {
  it("selects direct children first, then unique linked items, in one hop", async () => {
    const requests: Variables[] = [];
    const children = [
      item("mockup", "mockup", "owner"),
      item("diagram", "DIAGRAM", "owner"),
      item("descendant", "mockup", "nested"),
    ];
    const linked = [
      item("mockup", "mockup", "owner"),
      item("linked-mockup", "mockup", null),
      item("linked-diagram", "DIAGRAM", null),
    ];
    globalThis.mswServer.use(
      http.post("*/graphql", async ({ request }) => {
        const { variables } = (await request.json()) as {
          variables: Variables;
        };
        requests.push(variables);
        const found = (variables.relatedTo ? linked : children).filter(
          (entry) => entry.type === variables.type,
        );
        return HttpResponse.json({
          data: { workItems: found.map((entry) => nodeOf(entry, variables)) },
        });
      }),
    );

    const { result, rerender } = renderHook(
      ({ enabled }) =>
        useVisualArtifacts("org-1", "project-1", "owner", enabled),
      { initialProps: { enabled: false } },
    );
    expect(requests).toHaveLength(0);
    rerender({ enabled: true });

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.artifacts.map((entry) => entry.entityId)).toEqual([
      "mockup",
      "diagram",
      "linked-mockup",
      "linked-diagram",
    ]);
    expect(requests).toHaveLength(4);
    const relatedReads = requests.filter((entry) => entry.relatedTo);
    expect(relatedReads).toHaveLength(2);
    for (const { relatedTo } of relatedReads) {
      expect(relatedTo?.entityId).toBe("owner");
      expect(relatedTo?.edgeTypes).toContain("RelatedTo");
      expect(relatedTo?.edgeTypes).not.toContain("Standard");
      expect(relatedTo?.edgeTypes).not.toContain("Conditional");
      expect(relatedTo?.edgeTypes).not.toContain("Loop");
    }
  });
});
