import { ThemeProvider, createTheme } from "@mui/material/styles";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReportDto, TestReportPayload } from "../../../api";
import "../../../i18n";
import { ReportViewer } from "../ReportViewer";

const runId = "44444444-4444-4444-8444-444444444444";
const videoId = "11111111-1111-4111-8111-111111111111";
const formId = "22222222-2222-4222-8222-222222222222";
const paymentId = "33333333-3333-4333-8333-333333333333";

const media: NonNullable<TestReportPayload["media"]> = {
  runId,
  machineId: "machine-1",
  files: [
    {
      mediaId: videoId,
      fileName: "expired-card.webm",
      mediaType: "video/webm",
    },
    { mediaId: formId, fileName: "checkout-form.png", mediaType: "image/png" },
    {
      mediaId: paymentId,
      fileName: "after-payment.png",
      mediaType: "image/png",
    },
  ],
};

const renderReport = (payload: Partial<TestReportPayload>) => {
  const report = {
    id: "report-1",
    organizationId: "org-1",
    projectId: "project-1",
    reportType: "TEST_REPORT",
    audience: "PROJECT_VISIBLE",
    title: "Test report",
    payload: {
      reportType: "TEST_REPORT",
      summary: "The order was accepted.",
      testId: "55555555-5555-4555-8555-555555555555",
      testVersion: "2026-12-27T10:00:00.000Z",
      requirements: [],
      guidance: null,
      target: "staging",
      steps: [
        { name: "Pay", outcome: "FAILED", detail: "The order was accepted." },
      ],
      outcome: "FAILED",
      failureReason: "The order was accepted.",
      evidence: [{ label: "Build log", url: "https://ci.example.com/1" }],
      ...payload,
    },
    version: 1,
    schemaVersion: 1,
    ragEnabled: false,
    createdAt: "2026-12-27T10:00:00.000Z",
    expiresAt: null,
    entities: [],
  } as unknown as ReportDto;
  render(
    <MemoryRouter>
      <ThemeProvider theme={createTheme()}>
        <ReportViewer report={report} />
      </ThemeProvider>
    </MemoryRouter>,
  );
};

const localCli = vi.fn<typeof fetch>();
const answerAs = (machineId: string) =>
  localCli.mockImplementation(async () =>
    Response.json({ machineId, bindings: [] }),
  );

beforeEach(() => {
  vi.stubGlobal("fetch", localCli);
  // jsdom has no media playback.
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue(undefined);
});
afterEach(() => {
  localCli.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("plays the video and shows the screenshots in place on the computer that ran the Test", async () => {
  answerAs("machine-1");
  renderReport({ media });

  const video = await screen.findByTestId("test-run-media-video");
  const source = new URL(video.getAttribute("src") ?? "");
  expect(source.hostname).toBe("localhost");
  expect(source.pathname).toBe(`/api/local/runs/${runId}/media/${videoId}`);
  expect(source.searchParams.get("machineId")).toBe("machine-1");
  // The CLI refuses media requested without an Origin.
  expect(video).toHaveAttribute("crossorigin", "anonymous");
  expect(video).toHaveAttribute("controls");
  expect(screen.getByAltText("checkout-form.png")).toBeInTheDocument();
  expect(screen.getByAltText("after-payment.png")).toBeInTheDocument();
  expect(screen.getByText("Build log")).toHaveAttribute(
    "href",
    "https://ci.example.com/1",
  );
});

it("opens any file larger, moves between them and closes back to the report", async () => {
  answerAs("machine-1");
  renderReport({ media });

  const [screenshot] = await screen.findAllByTestId(
    "test-run-media-screenshot",
  );
  fireEvent.click(screenshot!);
  expect(screen.getByTestId("test-run-media-stage-image")).toHaveAttribute(
    "alt",
    "checkout-form.png",
  );
  expect(screen.getByTestId("test-run-media-position")).toHaveTextContent(
    "Screenshot · 2 of 3",
  );

  fireEvent.click(screen.getByTestId("test-run-media-previous"));
  expect(screen.getByTestId("test-run-media-stage-video")).toBeInTheDocument();
  expect(screen.getByTestId("test-run-media-previous")).toBeDisabled();
  fireEvent.click(screen.getAllByTestId("test-run-media-strip-item")[2]!);
  expect(screen.getByTestId("test-run-media-stage-image")).toHaveAttribute(
    "alt",
    "after-payment.png",
  );

  fireEvent.keyDown(screen.getByTestId("test-run-media-strip"), {
    key: "Escape",
  });
  await waitFor(() =>
    expect(
      screen.queryByTestId("test-run-media-player"),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByTestId("test-run-media-video")).toBeInTheDocument();
});

it("says which file is gone and still shows everything else", async () => {
  answerAs("machine-1");
  renderReport({
    media: {
      ...media,
      files: [
        ...media.files,
        { mediaId: null, fileName: "never-copied.png", mediaType: "image/png" },
      ],
    },
  });

  fireEvent.error(await screen.findByTestId("test-run-media-video"));

  const missing = screen
    .getAllByTestId("test-run-media-missing")
    .map((row) => row.textContent);
  expect(missing).toEqual([
    "expired-card.webmNo longer available",
    "never-copied.pngCould not be saved",
  ]);
  expect(screen.queryByTestId("test-run-media-video")).not.toBeInTheDocument();
  expect(screen.getAllByTestId("test-run-media-screenshot")).toHaveLength(2);

  fireEvent.click(screen.getAllByTestId("test-run-media-screenshot")[0]!);
  expect(screen.getAllByTestId("test-run-media-strip-item")).toHaveLength(2);
});

it.each([
  { device: "another paired computer", arrange: () => answerAs("machine-2") },
  {
    device: "a phone with no CLI",
    arrange: () => localCli.mockRejectedValue(new TypeError("Failed to fetch")),
  },
])("only names the files on $device", async ({ arrange }) => {
  arrange();
  renderReport({ media });

  const section = await screen.findByTestId("test-run-media-elsewhere");
  expect(section).toHaveTextContent(
    "Available on the computer that ran this Test.",
  );
  expect(
    screen.getAllByTestId("test-run-media-named").map((row) => row.textContent),
  ).toEqual([
    "expired-card.webmVideo",
    "checkout-form.pngScreenshot",
    "after-payment.pngScreenshot",
  ]);
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(document.querySelector("video")).toBeNull();
});

it("leaves a report without media as it was, without contacting the CLI", () => {
  renderReport({});

  expect(screen.getByText("Build log")).toBeInTheDocument();
  expect(screen.queryByLabelText("Video and screenshots")).toBeNull();
  expect(localCli).not.toHaveBeenCalled();
});

const currentWording = `sha256:${"1".repeat(64)}`;
const checkedAs = (
  scriptState: "CURRENT" | "OLDER",
): Partial<TestReportPayload> => ({
  freshness: {
    revision: "v1",
    wordingFingerprint: currentWording,
    changedItems: [],
    scriptState,
    scriptVersion: "2026-12-20T10:00:00.000Z",
  },
});

it.each([
  {
    happened: "wrote a script with no branch to save it to",
    payload: {
      ...checkedAs("OLDER"),
      ranAnyway: true,
      script: {
        path: "tests/pay.spec.ts",
        testVersion: "2026-12-27T10:00:00.000Z",
        wordingFingerprint: currentWording,
        origin: "WRITTEN" as const,
      },
    },
    shown: [
      "tests/pay.spec.ts",
      "Written by this run",
      "Not saved to a branch",
    ],
    behind: false,
  },
  {
    happened: "found an older script the check before the run called current",
    payload: {
      ...checkedAs("CURRENT"),
      ranAnyway: false,
      script: {
        path: "tests/pay.spec.ts",
        commit: "4f2a91c",
        testVersion: "2026-12-01T10:00:00.000Z",
        wordingFingerprint: `sha256:${"2".repeat(64)}`,
        origin: "FOUND" as const,
      },
    },
    shown: ["tests/pay.spec.ts", "Used the script already there", "4f2a91c"],
    behind: true,
  },
])("says what happened to the script when the run $happened", (example) => {
  renderReport(example.payload);

  const script = screen.getByTestId("test-run-report-script");
  for (const text of example.shown) {
    expect(script).toHaveTextContent(text);
  }
  expect(screen.queryByTestId("test-run-report-script-wording") !== null).toBe(
    example.behind,
  );
});

it("shows a report saved before script origins as it was", () => {
  renderReport({
    ...checkedAs("OLDER"),
    ranAnyway: true,
    script: {
      path: "tests/pay.spec.ts",
      commit: "4f2a91c",
      testVersion: "2026-12-20T10:00:00.000Z",
      wordingFingerprint: currentWording,
    },
  });

  expect(screen.queryByTestId("test-run-report-script")).toBeNull();
  expect(screen.getByTestId("test-run-report-script-wording")).toBeVisible();
});
