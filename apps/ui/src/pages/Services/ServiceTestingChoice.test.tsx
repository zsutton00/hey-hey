import type { ServiceDto } from "@hey-hey/contracts/api";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { dataClient } from "@hey-hey/ui-common/clients";
import { beforeEach, expect, it, vi } from "vitest";
import { renderWithQueryClient } from "../../test/renderWithQueryClient";
import { ServiceTestingChoice } from "./ServiceTestingChoice";

vi.mock("@hey-hey/ui-common/clients", () => ({
  dataClient: { request: vi.fn() },
}));

const request = vi.mocked(dataClient.request);
const sent = () => request.mock.calls.map(([config]) => config);

beforeEach(() => {
  request.mockReset();
  request.mockResolvedValue({});
});

const service = (overrides: Partial<ServiceDto> = {}): ServiceDto => ({
  id: "svc",
  name: "Scripts",
  organizationId: "org",
  status: "ACTIVE",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  ...overrides,
});

const recorded = service({
  config: {
    testing: {
      version: 1,
      choice: "not_wanted",
      reason: "Experimental, no tests for now",
      scope: "the admin CLI",
      recordedAt: "2026-12-01T12:00:00.000Z",
      recordedBy: "Sam",
    },
  },
});

it("shows the choice with its wording, scope, who recorded it and when", () => {
  renderWithQueryClient(
    <ServiceTestingChoice
      organizationId="org"
      service={recorded}
      onChanged={vi.fn()}
    />,
  );

  const current = screen.getByTestId("service-testing-choice-current");
  expect(current).toHaveTextContent("Not wanted");
  expect(current).toHaveTextContent("Experimental, no tests for now");
  expect(current).toHaveTextContent("the admin CLI");
  expect(current).toHaveTextContent("Sam");
});

it("records a choice without sending a date or person", async () => {
  const onChanged = vi.fn();
  renderWithQueryClient(
    <ServiceTestingChoice
      organizationId="org"
      service={service()}
      onChanged={onChanged}
    />,
  );

  await userEvent.click(
    screen.getByRole("button", { name: "Record a choice" }),
  );
  await userEvent.type(screen.getByLabelText("Reason"), "Not set up yet");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(sent()).toEqual([
    {
      method: "PATCH",
      url: "/organizations/org/services/svc",
      data: { testing: { choice: "not_wanted", reason: "Not set up yet" } },
    },
  ]);
});

it("clears a recorded choice", async () => {
  renderWithQueryClient(
    <ServiceTestingChoice
      organizationId="org"
      service={recorded}
      onChanged={vi.fn()}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Clear" }));

  await waitFor(() =>
    expect(sent()).toEqual([
      {
        method: "PATCH",
        url: "/organizations/org/services/svc",
        data: { testing: null },
      },
    ]),
  );
});

it("says an unreadable choice is unknown while the rest of the page works", () => {
  renderWithQueryClient(
    <ServiceTestingChoice
      organizationId="org"
      service={service({ unreadableConfigEntries: ["testing"] })}
      onChanged={vi.fn()}
    />,
  );

  expect(screen.getByText(/could not be read/)).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Record a choice" }),
  ).toBeInTheDocument();
});
