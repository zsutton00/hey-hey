import { render, screen } from "@testing-library/react";
import axios from "axios";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthorizationProtocolVersion,
  CurrentControllerMachineEligibilityState,
  MachineExecutionReadinessState,
  type MachineDto,
} from "../../../api";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import { DesktopBridgeStatus } from "../DesktopBridgeStatus";

const pairedMachine = (machineId: string, active: boolean): MachineDto => ({
  machineId,
  name: machineId,
  pairedAt: "2026-11-01T00:00:00.000Z",
  active,
  authorizationProtocolVersion: AuthorizationProtocolVersion.NUMBER_2,
  executionReadiness: MachineExecutionReadinessState.Ready,
  currentControllerEligibility:
    CurrentControllerMachineEligibilityState.Eligible,
  currentControllerCredentialId: null,
  bindings: [],
});

const machinesResponse = (machines: MachineDto[]) =>
  HttpResponse.json({
    success: true,
    message: "Machines loaded.",
    data: { machines },
    timestamp: "2026-11-25T00:00:00.000Z",
    statusCode: 200,
  });

const thisMacIs = (machineId: string) =>
  http.get("*/api/local/repos", () =>
    HttpResponse.json({ machineId, bindings: [] }),
  );

const renderStatus = () =>
  render(
    <DesktopBridgeStatus
      connected={<span data-testid="this-mac-connected">Connected</span>}
    />,
  );

// The system-browser tab the app hands off to: local deployment, no app underlay.
describe("DesktopBridgeStatus in a browser tab outside the app window", () => {
  beforeEach(() => {
    const network = axios.create({ baseURL: "http://localhost:3000/api/v1" });
    registerApiRuntime(
      createApiRuntime({
        baseUrl: "http://localhost:3000/api/v1",
        transport: {
          axios: network,
          request: (config) => network.request(config),
          setAuthToken: vi.fn(),
        },
      }),
    );
    window.__HEY_HEY_RUNTIME_CONFIG__ = { deployment: "local" };
    window.history.replaceState({}, "", "/projects/p?desktopBrowser=1");
  });

  afterEach(() => {
    delete window.__HEY_HEY_RUNTIME_CONFIG__;
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  it("offers recovery when this Mac is offline even though another paired machine is online", async () => {
    globalThis.mswServer.use(
      thisMacIs("this-mac"),
      http.get("*/api/v1/machines", () =>
        machinesResponse([
          pairedMachine("this-mac", false),
          pairedMachine("other-machine", true),
        ]),
      ),
    );

    renderStatus();

    expect(
      await screen.findByTestId("desktop-bridge-reopen"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("this-mac-connected")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("desktop-bridge-status-unavailable"),
    ).not.toBeInTheDocument();
  });

  it("shows connected when this Mac's own machine is online", async () => {
    globalThis.mswServer.use(
      thisMacIs("this-mac"),
      http.get("*/api/v1/machines", () =>
        machinesResponse([
          pairedMachine("this-mac", true),
          pairedMachine("other-machine", false),
        ]),
      ),
    );

    renderStatus();

    expect(await screen.findByTestId("this-mac-connected")).toBeInTheDocument();
  });

  it("says the status is unavailable, with recovery, when it cannot tell which machine is this Mac", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    globalThis.mswServer.use(
      http.get("*/api/local/repos", () => HttpResponse.error()),
      http.get("*/api/v1/machines", () =>
        machinesResponse([pairedMachine("other-machine", true)]),
      ),
    );

    renderStatus();

    expect(
      await screen.findByTestId("desktop-bridge-status-unavailable"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("desktop-bridge-reopen")).toBeInTheDocument();
    expect(screen.queryByTestId("this-mac-connected")).not.toBeInTheDocument();
  });
});
