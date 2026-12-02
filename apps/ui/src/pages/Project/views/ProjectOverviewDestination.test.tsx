import {
  ProjectMaturity,
  ProjectStatus,
  type ProjectResponseDto,
} from "@hey-hey/contracts/api";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { I18nextProvider } from "react-i18next";
import i18n from "@hey-hey/ui-common/i18n";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ProjectOverviewDestination } from "./ProjectOverviewDestination";

const overview = vi.hoisted(() => vi.fn());
const account = vi.hoisted(() => ({ isLocalAccount: false }));
vi.mock("@hey-hey/ui-common/context", async (original) => ({
  ...(await original<typeof import("@hey-hey/ui-common/context")>()),
  useAuth: () => ({ user: account }),
}));
vi.mock("@hey-hey/ui-common/components", async (original) => ({
  ...(await original<typeof import("@hey-hey/ui-common/components")>()),
  ProjectOverview: (props: { organizationId: string; projectId: string }) => {
    overview(props);
    return <div>Established Overview</div>;
  },
}));

const project = (
  status: ProjectStatus,
  hasEstablishedActivity: boolean,
): ProjectResponseDto => ({
  id: "00000000-0000-4000-8000-000000000001",
  organizationId: "00000000-0000-4000-8000-000000000002",
  name: "Project Alpha",
  status,
  hasEstablishedActivity,
  maturity: ProjectMaturity.TakingShape,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const Location = () => (
  <div data-testid="location">
    {useLocation().pathname}
    {useLocation().search}
  </div>
);

describe("ProjectOverviewDestination", () => {
  it("forwards replacement organization and project scope to Overview", () => {
    const view = (organizationId: string, projectId: string) => (
      <ProjectOverviewDestination
        organizationId={organizationId}
        projectId={projectId}
        project={project(ProjectStatus.Active, false)}
        isLoading={false}
        error={null}
        onRetry={vi.fn()}
      />
    );
    const { rerender } = render(view("first-org", "first-project"));
    rerender(view("next-org", "next-project"));
    expect(overview).toHaveBeenLastCalledWith({
      organizationId: "next-org",
      projectId: "next-project",
    });
    expect(screen.queryByTestId("project-setup-introduction")).toBeNull();
  });
  it("holds the destination in loading and error states", async () => {
    const retry = vi.fn();
    const { rerender } = render(
      <ProjectOverviewDestination
        organizationId="org"
        projectId="project"
        project={null}
        isLoading
        error={null}
        onRetry={retry}
      />,
    );
    expect(
      screen.getByTestId("project-overview-destination-loading"),
    ).toBeInTheDocument();

    rerender(
      <ProjectOverviewDestination
        organizationId="org"
        projectId="project"
        project={null}
        isLoading={false}
        error={new Error("failed")}
        onRetry={retry}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it.each([
    [
      false,
      "/projects/00000000-0000-4000-8000-000000000001/onboarding?isNew=t",
    ],
    [
      true,
      "/welcome?projectId=00000000-0000-4000-8000-000000000001&welcomeStep=start",
    ],
  ])(
    "shows four setup steps and opens the account's start destination (local: %s)",
    async (isLocalAccount, expected) => {
      account.isLocalAccount = isLocalAccount;
      render(
        <I18nextProvider i18n={i18n}>
          <MemoryRouter>
            <NuqsTestingAdapter>
              <ProjectOverviewDestination
                organizationId="org"
                projectId="00000000-0000-4000-8000-000000000001"
                project={project(ProjectStatus.Onboarding, false)}
                isLoading={false}
                error={null}
                onRetry={vi.fn()}
              />
              <Location />
            </NuqsTestingAdapter>
          </MemoryRouter>
        </I18nextProvider>,
      );

      expect(
        screen.getByTestId("project-setup-introduction"),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Setting up Project Alpha" }),
      ).toBeVisible();
      for (const step of [2, 3, 4]) {
        await userEvent.click(screen.getByRole("button", { name: "Next" }));
        await screen.findByText(`Step ${step} of 4`);
      }

      await userEvent.click(
        screen.getByRole("link", { name: "Start setting up your project" }),
      );
      expect(screen.getByTestId("location")).toHaveTextContent(expected);
    },
  );

  it("delegates an active project to the established Overview even without activity", () => {
    render(
      <ProjectOverviewDestination
        organizationId="org"
        projectId="project"
        project={project(ProjectStatus.Active, false)}
        isLoading={false}
        error={null}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText("Established Overview")).toBeInTheDocument();
    expect(overview).toHaveBeenLastCalledWith({
      organizationId: "org",
      projectId: "project",
    });
    expect(
      screen.queryByTestId("project-setup-introduction"),
    ).not.toBeInTheDocument();
  });
});
