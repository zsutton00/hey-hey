import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import { renderWithQueryClient } from "../../test/renderWithQueryClient";
import { ServiceTestingRelationships } from "./ServiceTestingRelationships";

it("shows the same testing note from both Services and saves an edit", async () => {
  const base = "/api/v1/organizations/org/projects/project/agent-edges";
  let reasoning = "Run the Cypress browser scenarios.";
  const edge = {
    id: "browser-link",
    type: "TESTED_BY",
    sourceNodeId: "web",
    sourceNodeName: "Website",
    targetNodeId: "browser",
    targetNodeName: "Browser tests",
  };
  globalThis.mswServer.use(
    http.get(base, ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect(query.get("type")).toBe("TESTED_BY");
      const matches =
        query.get("sourceNodeId") === edge.sourceNodeId ||
        query.get("targetNodeId") === edge.targetNodeId;
      return HttpResponse.json({
        content: matches ? [{ ...edge, reasoning }] : [],
        page: { totalPages: matches ? 1 : 0 },
      });
    }),
    http.patch(`${base}/browser-link`, async ({ request }) => {
      expect(await request.json()).toEqual({
        reasoning: "Run the Cypress smoke suite.",
      });
      reasoning = "Run the Cypress smoke suite.";
      return HttpResponse.json({ ...edge, reasoning });
    }),
  );

  renderWithQueryClient(
    <MemoryRouter>
      <ServiceTestingRelationships
        organizationId="org"
        projectId="project"
        serviceId="web"
        serviceName="Website"
      />
      <ServiceTestingRelationships
        organizationId="org"
        projectId="project"
        serviceId="browser"
        serviceName="Browser tests"
      />
    </MemoryRouter>,
  );

  await waitFor(() => expect(screen.getAllByText(reasoning)).toHaveLength(2));
  const [tested, testing] = screen.getAllByTestId(
    "service-testing-relationships",
  );
  expect(
    within(tested!).getByRole("link", { name: "Browser tests" }),
  ).toHaveAttribute("href", "/projects/project/services/browser");
  expect(
    within(testing!).getByRole("link", { name: "Website" }),
  ).toHaveAttribute("href", "/projects/project/services/web");
  fireEvent.click(within(testing!).getByTestId("edit-testing-relationship"));
  const description = screen.getByTestId("testing-relationship-description");
  fireEvent.change(within(description).getByRole("textbox"), {
    target: { value: "Run the Cypress smoke suite." },
  });
  fireEvent.click(screen.getByTestId("save-testing-relationship"));
  await waitFor(() => {
    expect(screen.getAllByText("Run the Cypress smoke suite.")).toHaveLength(2);
  });
});
