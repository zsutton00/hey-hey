import { screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import { renderWithQueryClient } from "../../test/renderWithQueryClient";
import { ServiceTestingRelationships } from "./ServiceTestingRelationships";

const base = "/api/v1/organizations/org/projects/project/agent-edges";
const edge = (
  id: string,
  source: string,
  target: string,
  reasoning: string,
) => ({
  id,
  type: "TESTED_BY",
  sourceNodeId: source,
  sourceNodeName: source,
  targetNodeId: target,
  targetNodeName: target,
  reasoning,
});
const edges = [
  edge("self", "web", "web", "Run the component unit tests with pnpm test."),
  edge("browser", "web", "browser", "Run the Cypress browser scenarios."),
  edge("api-link", "api", "web", "Run the API contract tests."),
];

function serve(writes: string[]) {
  globalThis.mswServer.use(
    http.get(base, ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect(query.get("type")).toBe("TESTED_BY");
      const content = edges.filter(
        (e) =>
          e.sourceNodeId === query.get("sourceNodeId") ||
          e.targetNodeId === query.get("targetNodeId"),
      );
      return HttpResponse.json({
        data: { content, page: { totalPages: 1 } },
      });
    }),
    http.all(`${base}/*`, ({ request }) => {
      writes.push(request.method);
      return new HttpResponse(null, { status: 500 });
    }),
    http.post(base, ({ request }) => {
      writes.push(request.method);
      return new HttpResponse(null, { status: 500 });
    }),
  );
}

function renderSection(serviceId: string) {
  return renderWithQueryClient(
    <MemoryRouter>
      <ServiceTestingRelationships
        organizationId="org"
        projectId="project"
        serviceId={serviceId}
        serviceName={serviceId}
      />
    </MemoryRouter>,
  );
}

it("shows both directions read-only with no way to change them", async () => {
  const writes: string[] = [];
  serve(writes);
  renderSection("web");

  const section = await screen.findByTestId("service-testing-relationships");
  await waitFor(() =>
    expect(
      within(section).getAllByTestId("service-testing-relationship"),
    ).toHaveLength(3),
  );
  expect(within(section).getByText("Tested by")).toBeInTheDocument();
  expect(within(section).getByText("Tests")).toBeInTheDocument();
  expect(
    within(section).getByText("Run the component unit tests with pnpm test."),
  ).toBeInTheDocument();
  expect(
    within(section).getByRole("link", { name: "browser" }),
  ).toHaveAttribute("href", "/projects/project/services/browser");
  expect(within(section).getByRole("link", { name: "api" })).toHaveAttribute(
    "href",
    "/projects/project/services/api",
  );
  expect(within(section).queryByRole("button")).toBeNull();
  expect(writes).toEqual([]);
});

it("says plainly when nothing is recorded", async () => {
  serve([]);
  renderSection("lonely");

  expect(
    await screen.findByText(
      "No Services are recorded as testing this Service yet.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});
