import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../i18n";
import { apiClient } from "../../../clients";
import {
  GitHubAppSetupDialog,
  GitHubIntegrationForm,
} from "../components/github";
import type { IntegrationResponseDto } from "../../../api";

vi.mock("../../../clients", () => ({
  apiClient: {
    startGitHubAppSetup: vi.fn(),
    getGitHubAppSetup: vi.fn(),
    completeGitHubAppSetup: vi.fn(),
    testIntegrationConnection: vi.fn(),
  },
}));

// Needs the signed-in identity, which these screens only use to disconnect.
vi.mock("../../../hooks/useIntegrationService", () => ({
  useIntegrationService: () => ({ deleteIntegration: vi.fn() }),
}));

const reply = (data: unknown) => ({ data: { data } }) as never;

const integration = {
  id: "integration-1",
  type: "GITHUB",
  config: {},
  connectionStatus: "PENDING",
} as IntegrationResponseDto;

const form = (value: IntegrationResponseDto) => (
  <GitHubIntegrationForm
    integration={value}
    organizationId="org-1"
    projectId="project-1"
  />
);

describe("Connecting GitHub", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("sends the user to GitHub, then connects the chosen repositories", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    vi.mocked(apiClient.startGitHubAppSetup).mockResolvedValue(
      reply({ url: "https://github.com/login/oauth/authorize?state=s" }),
    );
    const first = render(
      form({
        ...integration,
        connectionStatus: "CONNECTED",
        config: { token: "***MASKED***" },
      }),
    );

    fireEvent.click(
      screen.getByRole("button", { name: /connect github account/i }),
    );
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        "https://github.com/login/oauth/authorize?state=s",
      ),
    );
    expect(apiClient.startGitHubAppSetup).toHaveBeenCalledWith({
      organizationId: "org-1",
      projectId: "project-1",
      gitHubAppSetupStartDto: { integrationId: "integration-1" },
    });
    first.unmount();

    vi.mocked(apiClient.getGitHubAppSetup).mockResolvedValue(
      reply({
        status: "choose_repositories",
        integrationId: "integration-1",
        installUrl: "https://github.com/apps/hey-hey/installations/new",
        installations: [
          { id: 100, accountLogin: "acme", accountType: "Organization" },
        ],
        selectedInstallationId: 100,
        repositories: [{ id: 1, fullName: "acme/api" }],
      }),
    );
    vi.mocked(apiClient.completeGitHubAppSetup).mockResolvedValue(reply({}));
    const onConnected = vi.fn();
    render(
      <GitHubAppSetupDialog
        organizationId="org-1"
        projectId="project-1"
        setup="attempt-1"
        onClose={vi.fn()}
        onConnected={onConnected}
      />,
    );

    fireEvent.click(await screen.findByText("acme/api"));
    fireEvent.click(
      screen.getByRole("button", { name: "Connect repositories" }),
    );

    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    expect(apiClient.completeGitHubAppSetup).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: "attempt-1",
        completeGitHubAppSetupDto: { installationId: 100, repositoryIds: [1] },
      }),
    );
  });

  it("shows lost repository access and offers reconnect", async () => {
    vi.mocked(apiClient.testIntegrationConnection).mockResolvedValue(
      reply({
        connectionStatus: "ERROR",
        message: "The GitHub App can no longer access: acme/api",
      }),
    );
    render(
      form({
        ...integration,
        connectionStatus: "CONNECTED",
        config: {
          connectionKind: "github_app",
          repositories: [{ fullName: "acme/api" }],
        },
      } as IntegrationResponseDto),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("acme/api");
    expect(screen.getByRole("button", { name: /reconnect/i })).toBeEnabled();
  });

  it("shows who still has to approve", async () => {
    vi.mocked(apiClient.testIntegrationConnection).mockResolvedValue(
      reply({ connectionStatus: "PENDING", message: "Waiting" }),
    );

    render(
      form({
        ...integration,
        config: {
          connectionKind: "github_app",
          pendingReason: "owner_approval",
          installationAccount: { login: "initech", type: "Organization" },
          token: "***MASKED***",
        },
      } as IntegrationResponseDto),
    );

    expect(
      screen.getByText(/waiting for an owner of initech/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Check again" }),
    ).toBeInTheDocument();
  });
});
