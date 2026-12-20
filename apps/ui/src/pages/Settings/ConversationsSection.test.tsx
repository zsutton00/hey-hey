import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { SetupServer } from "msw/node";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConversationsSection } from "./ConversationsSection";

vi.mock("@hey-hey/ui-common/context", () => ({
  useOptionalOrganization: () => ({ currentOrganization: { id: "org-1" } }),
}));

vi.mock("@hey-hey/ui-common/hooks", () => ({
  useUserIdentity: () => ({ userId: "user-1" }),
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: vi.fn() },
  useTranslation: () => ({ t: (key: string) => key }),
}));

const server = (globalThis as unknown as { mswServer: SetupServer }).mswServer;

const URL =
  "*/organizations/org-1/projects/:projectId/me/settings/conversation_transcript_sharing";

/** A server holding one saved value per project. */
const saved = new Map<string, { share: boolean; revision: number }>();

const resource = (projectId: string) => {
  const row = saved.get(projectId) ?? { share: false, revision: 0 };
  return {
    success: true,
    data: {
      settingsFamily: "conversation_transcript_sharing",
      schemaVersion: 1,
      scope: { type: "project", projectId },
      persistenceRevision: row.revision,
      effectiveValueSource: row.revision ? "persisted" : "default",
      value: { shareNewTranscripts: row.share },
    },
  };
};

const writes: unknown[] = [];

const readHandler = http.get(URL, ({ params }) =>
  HttpResponse.json(resource(String(params.projectId))),
);

const writeHandler = http.put(URL, async ({ params, request }) => {
  const projectId = String(params.projectId);
  const body = (await request.json()) as {
    expectedPersistenceRevision: number;
    value: { shareNewTranscripts: boolean };
  };
  writes.push(body);
  saved.set(projectId, {
    share: body.value.shareNewTranscripts,
    revision: body.expectedPersistenceRevision + 1,
  });
  return HttpResponse.json(resource(projectId));
});

let goTo: (path: string) => void;

const Navigator = () => {
  goTo = useNavigate();
  return null;
};

const renderSection = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={["/projects/project-1/settings"]}>
        <Navigator />
        <Routes>
          <Route
            path="/projects/:projectId/settings"
            element={<ConversationsSection />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

const findSwitch = () => screen.findByRole("switch");

describe("ConversationsSection", () => {
  beforeEach(() => {
    saved.clear();
    writes.length = 0;
    server.use(readHandler, writeHandler);
  });

  it("saves the choice for this project with the revision it read", async () => {
    renderSection();
    expect(
      screen.getByTestId("settings-transcript-sharing-loading"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();

    const toggle = await findSwitch();
    expect(toggle).not.toBeChecked();
    expect(
      screen.getByTestId("settings-transcript-sharing-note"),
    ).toBeInTheDocument();

    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toBeChecked());
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(writes).toEqual([
      {
        settingsFamily: "conversation_transcript_sharing",
        schemaVersion: 1,
        scope: { type: "project", projectId: "project-1" },
        expectedPersistenceRevision: 0,
        value: { shareNewTranscripts: true },
      },
    ]);
  });

  it("offers a retry instead of guessing off when loading fails", async () => {
    saved.set("project-1", { share: true, revision: 1 });
    // A refusal is not retried automatically, so it surfaces at once.
    server.use(http.get(URL, () => new HttpResponse(null, { status: 403 })));
    renderSection();

    await screen.findByTestId("settings-transcript-sharing-load-error");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();

    server.use(readHandler);
    fireEvent.click(screen.getByTestId("settings-transcript-sharing-retry"));

    expect(await findSwitch()).toBeChecked();
  });

  it.each([
    [500, "transcriptSharing.saveError", false],
    [409, "transcriptSharing.conflict", true],
  ])(
    "reports a save refused with %s and shows what is saved",
    async (status, message, savedElsewhere) => {
      server.use(
        http.put(URL, () => {
          if (savedElsewhere) {
            saved.set("project-1", { share: true, revision: 4 });
          }
          return new HttpResponse(null, { status });
        }),
      );
      renderSection();
      const toggle = await findSwitch();

      fireEvent.click(toggle);

      expect(
        await screen.findByTestId("settings-transcript-sharing-save-error"),
      ).toHaveTextContent(message);
      expect((toggle as HTMLInputElement).checked).toBe(savedElsewhere);
      expect(toggle).toBeEnabled();
    },
  );

  it("never shows one project's choice or save failure in another", async () => {
    saved.set("project-1", { share: true, revision: 1 });
    server.use(http.put(URL, () => new HttpResponse(null, { status: 500 })));
    renderSection();
    fireEvent.click(await findSwitch());
    await screen.findByTestId("settings-transcript-sharing-save-error");

    goTo("/projects/project-2/settings");

    await screen.findByTestId("settings-transcript-sharing-loading");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(await findSwitch()).not.toBeChecked();
    expect(
      screen.queryByTestId("settings-transcript-sharing-save-error"),
    ).not.toBeInTheDocument();
  });
});
