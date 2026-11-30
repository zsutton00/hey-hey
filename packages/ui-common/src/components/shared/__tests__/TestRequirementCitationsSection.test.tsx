import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FeatureUnavailableError } from "../../../data/collections/featureDocumentContent";
import { TestRequirementCitationsSection } from "../TestRequirementCitationsSection";

const FEATURE_ID = "11111111-1111-4111-8111-111111111111";
const REQUIREMENT_ID = "33333333-3333-4333-8333-333333333333";

const hookMocks = vi.hoisted(() => ({
  useFeatureDocumentContent: vi.fn(),
  retry: vi.fn(),
  useEntityNames: vi.fn(() => ({
    names: new Map<string, string>(),
    isLoading: false,
    error: null,
  })),
}));

vi.mock("../../../data/hooks/useEntityNames", () => ({
  useEntityNames: hookMocks.useEntityNames,
}));

vi.mock("../../../data/hooks/useFeatureDocumentContent", () => ({
  useFeatureDocumentContent: hookMocks.useFeatureDocumentContent,
}));

vi.mock("../../Features/FeaturePicker", () => ({
  FeaturePicker: ({
    onChange,
  }: {
    onChange: (featureId: string | null) => void;
  }) => (
    <button
      type="button"
      data-testid="feature-picker"
      onClick={() => onChange(FEATURE_ID)}
    />
  ),
}));

vi.mock("../MarkdownRenderer", () => ({
  MarkdownRenderer: ({ children }: { children: string }) => (
    <span data-testid="feature-link">{children}</span>
  ),
}));

const savedCitation = JSON.stringify({
  citations: [{ featureId: FEATURE_ID, requirementId: REQUIREMENT_ID }],
});

const feature = (records: Array<{ id: string; statement: string }>) => ({
  id: FEATURE_ID,
  name: "Checkout",
  sections: [
    {
      key: "requirements",
      materializedMarkdown: JSON.stringify({
        records: records.map((record) => ({
          ...record,
          designedBy: [],
          fulfilledBy: [],
          contracts: [],
        })),
      }),
    },
  ],
});

const showEntry = (entry: unknown, content = savedCitation) => {
  hookMocks.useFeatureDocumentContent.mockReturnValue({
    entries: new Map([[FEATURE_ID, entry]]),
    retry: hookMocks.retry,
  });
  render(
    <TestRequirementCitationsSection
      content={content}
      organizationId="org-1"
      projectId="project-1"
    />,
  );
};

const emptyCitations = JSON.stringify({ citations: [] });

/** The editor, with its Feature picker already used to pick the Feature. */
const pickFeature = (entry: unknown) => {
  hookMocks.useFeatureDocumentContent.mockReturnValue({
    entries: new Map([[FEATURE_ID, entry]]),
    retry: hookMocks.retry,
  });
  render(
    <TestRequirementCitationsSection
      content={emptyCitations}
      organizationId="org-1"
      projectId="project-1"
      onChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByTestId("feature-picker"));
};

const pickerState = () => screen.queryByTestId("test-requirement-picker-state");

const citation = () => screen.getByTestId("test-requirement-citation");
const state = () => within(citation()).queryByTestId("test-requirement-state");

describe("TestRequirementCitationsSection read states", () => {
  beforeEach(() => {
    hookMocks.retry.mockReset();
  });

  it("shows Loading requirement… only while the read is pending", () => {
    showEntry({ status: "loading" });

    expect(state()).toHaveAttribute("data-state", "loading");
    expect(state()).toHaveTextContent("Loading requirement…");
  });

  it("keeps the saved citation and its Feature link visible when the read fails, and offers a retry", () => {
    showEntry({ status: "error", error: new Error("network down") });

    expect(state()).toHaveAttribute("data-state", "read-failed");
    expect(state()).not.toHaveTextContent("Loading requirement…");
    expect(screen.getByTestId("feature-link")).toHaveTextContent(
      `@[feature:${FEATURE_ID}|Feature]`,
    );

    fireEvent.click(screen.getByTestId("test-requirement-retry"));
    expect(hookMocks.retry).toHaveBeenCalledWith(FEATURE_ID);
  });

  it("says the Feature is unavailable when it is gone, without offering a retry", () => {
    showEntry({ status: "error", error: new FeatureUnavailableError() });

    expect(state()).toHaveAttribute("data-state", "feature-unavailable");
    expect(state()).toHaveTextContent("This Feature is no longer available.");
    expect(screen.queryByTestId("test-requirement-retry")).toBeNull();
    expect(citation()).toBeInTheDocument();
  });

  it("says the requirement is gone when the Feature loaded without it", () => {
    showEntry({
      status: "ready",
      data: feature([
        {
          id: "44444444-4444-4444-8444-444444444444",
          statement: "A different requirement.",
        },
      ]),
    });

    expect(state()).toHaveAttribute("data-state", "requirement-removed");
    expect(state()).toHaveTextContent(
      "This requirement is no longer on the Feature.",
    );
    expect(screen.getByTestId("feature-link")).toHaveTextContent("Checkout");
  });

  it("shows the Feature's current statement once the requirement is read", () => {
    showEntry({
      status: "ready",
      data: feature([{ id: REQUIREMENT_ID, statement: "Totals include tax." }]),
    });

    expect(state()).toBeNull();
    expect(citation()).toHaveTextContent("Totals include tax.");
  });

  it("keeps the cached statement and shows the failed refresh with a retry", () => {
    showEntry({
      status: "error",
      error: new Error("network down"),
      data: feature([{ id: REQUIREMENT_ID, statement: "Totals include tax." }]),
    });

    expect(citation()).toHaveTextContent("Totals include tax.");
    expect(state()).toHaveAttribute("data-state", "refresh-failed");

    fireEvent.click(screen.getByTestId("test-requirement-retry"));
    expect(hookMocks.retry).toHaveBeenCalledWith(FEATURE_ID);
  });

  describe("the requirement picker follows the picked Feature's own read", () => {
    it("shows loading while the read is pending, not an empty Feature", () => {
      pickFeature({ status: "loading" });

      expect(pickerState()).toHaveAttribute("data-state", "loading");
      expect(pickerState()).toHaveTextContent("Loading requirements…");
      expect(screen.queryByText("This Feature has no requirements")).toBeNull();
    });

    it("shows an error with a retry when the read fails", () => {
      pickFeature({ status: "error", error: new Error("network down") });

      expect(pickerState()).toHaveAttribute("data-state", "failed");
      expect(screen.queryByText("This Feature has no requirements")).toBeNull();

      fireEvent.click(screen.getByTestId("test-requirement-picker-retry"));
      expect(hookMocks.retry).toHaveBeenCalledWith(FEATURE_ID);
    });

    it("says the Feature has no requirements only after a successful empty read", () => {
      pickFeature({ status: "ready", data: feature([]) });

      expect(pickerState()).toHaveAttribute("data-state", "empty");
      expect(pickerState()).toHaveTextContent(
        "This Feature has no requirements",
      );
    });

    it("reports a failed refresh in the picker even though requirements are cached, and offers a retry", () => {
      pickFeature({
        status: "error",
        error: new Error("network down"),
        data: feature([
          { id: REQUIREMENT_ID, statement: "Totals include tax." },
        ]),
      });

      expect(pickerState()).toHaveAttribute("data-state", "failed");
      expect(
        screen.getByRole("button", { name: "Cite requirement" }),
      ).toBeDisabled();

      fireEvent.click(screen.getByTestId("test-requirement-picker-retry"));
      expect(hookMocks.retry).toHaveBeenCalledWith(FEATURE_ID);
    });

    it("does not cite a selected requirement that a successful refresh has removed", () => {
      const onChange = vi.fn();
      const readyWith = (records: Array<{ id: string; statement: string }>) =>
        hookMocks.useFeatureDocumentContent.mockReturnValue({
          entries: new Map([
            [FEATURE_ID, { status: "ready", data: feature(records) }],
          ]),
          retry: hookMocks.retry,
        });
      // A new element each time, so React re-renders the section and re-reads
      // the mocked read result, while the same type keeps the user's selection.
      const section = () => (
        <TestRequirementCitationsSection
          content={emptyCitations}
          organizationId="org-1"
          projectId="project-1"
          onChange={onChange}
        />
      );

      readyWith([{ id: REQUIREMENT_ID, statement: "Totals include tax." }]);
      const { rerender } = render(section());
      fireEvent.click(screen.getByTestId("feature-picker"));
      fireEvent.mouseDown(screen.getByRole("combobox"));
      fireEvent.click(
        screen.getByRole("option", { name: "Totals include tax." }),
      );
      expect(
        screen.getByRole("button", { name: "Cite requirement" }),
      ).toBeEnabled();

      // The refresh succeeds and the requirement is no longer on the Feature.
      readyWith([
        {
          id: "44444444-4444-4444-8444-444444444444",
          statement: "A different requirement.",
        },
      ]);
      rerender(section());

      const cite = screen.getByRole("button", { name: "Cite requirement" });
      expect(cite).toBeDisabled();
      fireEvent.click(cite);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("offers the Feature's requirements once they are read", () => {
      pickFeature({
        status: "ready",
        data: feature([
          { id: REQUIREMENT_ID, statement: "Totals include tax." },
        ]),
      });

      expect(pickerState()).toBeNull();
      expect(screen.getByRole("combobox")).not.toHaveAttribute(
        "aria-disabled",
        "true",
      );
    });
  });
});

describe("TestRequirementCitationsSection checked items and snapshots", () => {
  const MOCKUP_ID = "44444444-4444-4444-8444-444444444444";
  const SECOND_REQUIREMENT_ID = "55555555-5555-4555-8555-555555555555";
  const snapshot = (digit: string) => ({
    fingerprint: `sha256:${digit.repeat(64)}`,
    takenAt: "2026-11-30T08:00:00.000Z",
  });
  // Stored as Hey Hey writes it on approval.
  const stored = {
    citations: [
      {
        featureId: FEATURE_ID,
        requirementId: REQUIREMENT_ID,
        snapshot: snapshot("a"),
      },
      {
        featureId: FEATURE_ID,
        requirementId: SECOND_REQUIREMENT_ID,
        snapshot: snapshot("b"),
      },
      { itemId: MOCKUP_ID, part: "CONTENT", snapshot: snapshot("c") },
    ],
  };

  it("shows a checked Mockup beside requirements and never shows a snapshot", () => {
    hookMocks.useEntityNames.mockReturnValue({
      names: new Map([[`TASK:${MOCKUP_ID}`, "Checkout screen"]]),
      isLoading: false,
      error: null,
    });
    showEntry(
      {
        status: "ready",
        data: feature([
          { id: REQUIREMENT_ID, statement: "Totals include tax." },
          { id: SECOND_REQUIREMENT_ID, statement: "Totals show currency." },
        ]),
      },
      JSON.stringify(stored),
    );

    expect(screen.getAllByTestId("test-requirement-citation")).toHaveLength(2);
    const item = screen.getByTestId("test-checked-item");
    expect(item).toHaveAttribute("data-part", "CONTENT");
    expect(item).toHaveTextContent(`@[task:${MOCKUP_ID}|Checkout screen]`);
    expect(document.body.textContent).not.toContain("sha256:");
  });

  it("keeps every other entry and its snapshot when a requirement is removed", () => {
    const onChange = vi.fn();
    hookMocks.useFeatureDocumentContent.mockReturnValue({
      entries: new Map([
        [
          FEATURE_ID,
          {
            status: "ready",
            data: feature([
              { id: REQUIREMENT_ID, statement: "Totals include tax." },
              { id: SECOND_REQUIREMENT_ID, statement: "Totals show currency." },
            ]),
          },
        ],
      ]),
      retry: hookMocks.retry,
    });
    render(
      <TestRequirementCitationsSection
        content={JSON.stringify(stored)}
        organizationId="org-1"
        projectId="project-1"
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getAllByLabelText("Remove citation")[0]!);

    expect(JSON.parse(onChange.mock.calls[0]![0] as string)).toEqual({
      citations: [stored.citations[1], stored.citations[2]],
    });
  });
});
