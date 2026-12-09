import { act, render, screen } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { ReportDto } from "../../../api";
import { buildHtmlCssDocument } from "../../shared/htmlCssSketchTheme";
import { ReportViewer } from "../ReportViewer";

const visual = (payload: Record<string, unknown> = {}): ReportDto =>
  ({
    id: "visual-1",
    organizationId: "org-1",
    projectId: "project-1",
    reportType: "INLINE_VISUAL",
    audience: "PROJECT_VISIBLE",
    title: "Visual",
    payload: {
      reportType: "INLINE_VISUAL",
      fidelity: "sketch",
      html: "<button>Upgrade</button>",
      css: "button { color: red }",
      ...payload,
    },
    version: 1,
    schemaVersion: 1,
    ragEnabled: false,
    createdAt: "2026-12-04T00:00:00.000Z",
    expiresAt: null,
    entities: [],
  }) as ReportDto;

const renderViewer = (element: React.ReactElement) =>
  render(
    <MemoryRouter>
      <ThemeProvider theme={createTheme({ palette: { mode: "dark" } })}>
        {element}
      </ThemeProvider>
    </MemoryRouter>,
  );

const frame = () =>
  screen.getByTestId("report-viewer-visual-1-inline-visual-frame");

describe("inline visual reports", () => {
  it.each([
    ["sketch", "Sketch", "sketch"],
    ["accurate", "Accurate preview", "modern"],
  ])("labels a %s visual and isolates it", (fidelity, label, theme) => {
    renderViewer(<ReportViewer report={visual({ fidelity })} />);

    expect(
      screen.getByTestId("report-viewer-visual-1-inline-visual-fidelity"),
    ).toHaveTextContent(label);
    expect(frame()).toHaveAttribute("sandbox", "allow-scripts");
    const document = frame().getAttribute("srcdoc") ?? "";
    expect(document).toContain(`data-host-theme="${theme}"`);
    expect(document).toContain("default-src 'none'");
  });

  it("shows only the label and a link where a reply places it", () => {
    renderViewer(
      <ReportViewer
        report={visual()}
        renderHeader={false}
        titleLink={{
          entityId: "visual-1",
          projectId: "project-1",
          title: "Visual",
        }}
      />,
    );

    expect(
      screen.getByTestId("report-viewer-visual-1-inline-visual-open"),
    ).toHaveAttribute("href", expect.stringContaining("visual-1"));
    expect(
      screen.getByTestId("report-viewer-visual-1").className,
    ).not.toContain("MuiPaper");
  });

  it("sizes the frame to what its own document reports", () => {
    renderViewer(<ReportViewer report={visual()} />);
    const iframe = frame() as HTMLIFrameElement;
    const token = /channelToken: "([^"]+)"/.exec(
      iframe.getAttribute("srcdoc") ?? "",
    )?.[1];

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: {
            type: "hey-hey-html-css-height",
            channelToken: token,
            height: 377,
          },
        }),
      );
    });

    expect(getComputedStyle(iframe).height).toBe("377px");
  });

  it("shows a fallback for a visual it cannot draw", () => {
    renderViewer(<ReportViewer report={visual({ fidelity: "photo" })} />);

    expect(
      screen.getByTestId("report-viewer-visual-1-inline-visual-unavailable"),
    ).toBeInTheDocument();
  });

  it("keeps SVG drawing but removes scripts, handlers and animated links", () => {
    const document = new DOMParser().parseFromString(
      buildHtmlCssDocument(
        `<svg><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs>
          <rect fill="url(#g)" onclick="alert(1)" width="10" height="10"/>
          <a><text>go</text>
            <animate attributeName="href" values="https://example.com"/>
            <set attributeName="xlink:href" to="https://example.com"/>
            <animate attributeName="opacity" values="0;1"/>
          </a></svg><script>alert(1)</script><img src="https://example.com/x.png">`,
        "",
        "modern",
      ),
      "text/html",
    );

    expect(document.body.innerHTML).not.toMatch(/example\.com|onclick|alert/);
    expect(document.querySelector("linearGradient stop")).not.toBeNull();
    expect(document.querySelector("rect")?.getAttribute("fill")).toBe(
      "url(#g)",
    );
    expect(document.querySelector("text")?.textContent).toBe("go");
    expect(document.querySelectorAll("animate")).toHaveLength(1);
  });
});
