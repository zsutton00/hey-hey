import React from "react";
import { render, waitFor } from "@testing-library/react";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ProjectContext } from "../../../contexts";
import { DiffRenderer } from "../../SuggestedContent/DiffRenderer";
import { MarkdownRenderer } from "../MarkdownRenderer";

// The package aliases react-markdown to a stand-in parser. Math is a parsing
// behaviour, so these tests run the real one.
vi.mock("react-markdown", () =>
  vi.importActual("../../../../node_modules/react-markdown/index.js"),
);

const renderInProject = (node: React.ReactElement) =>
  render(
    <MemoryRouter>
      <ThemeProvider theme={createTheme()}>
        <ProjectContext.Provider
          value={{
            organizationId: "org-1",
            projectId: "project-1",
            navigate: vi.fn(),
          }}
        >
          {node}
        </ProjectContext.Provider>
      </ThemeProvider>
    </MemoryRouter>,
  );

/** The TeX source of every typeset formula, once `count` of them have loaded. */
const typeset = async (container: HTMLElement, count: number) => {
  await waitFor(() =>
    expect(container.querySelectorAll(".katex")).toHaveLength(count),
  );
  return Array.from(
    container.querySelectorAll("annotation"),
    (annotation) => annotation.textContent,
  );
};

const renderMarkdown = (markdown: string) =>
  renderInProject(<MarkdownRenderer>{markdown}</MarkdownRenderer>).container;

describe("MarkdownRenderer math", () => {
  it("shows a one-line $$ formula as display math, then the prose with inline math", async () => {
    const container = renderMarkdown(
      "$$\\text{work} \\le 2n + n = O(n)$$\nIt's $O(n)$ total.",
    );

    expect(await typeset(container, 2)).toEqual([
      "\\text{work} \\le 2n + n = O(n)",
      "O(n)",
    ]);
    expect(container.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(container.querySelector(".katex-display br")).toBeNull();
    expect(container.querySelector("p br")).toBeNull();
    expect(container.textContent).toContain("total.");
  });

  it("shows a fenced $$ block as display math outside a code box", async () => {
    const container = renderMarkdown("Before\n\n$$\na_1 + a_2\n$$\n\nAfter");

    await typeset(container, 1);
    expect(container.querySelector(".katex-display")).not.toBeNull();
    expect(container.querySelector("pre, code")).toBeNull();
  });

  it("keeps a $$ formula inside a sentence inline", async () => {
    const container = renderMarkdown("So $$x^2$$ holds.");

    await typeset(container, 1);
    expect(container.querySelector(".katex-display")).toBeNull();
  });

  it.each([
    "from $5 to $10",
    "$5 (see [docs](https://example.com)) or **$10**",
    "Set $HOME and $PATH first",
    "costs $ x $ here",
    "an escaped \\$x$ sign",
  ])("leaves dollar text alone: %s", (markdown) => {
    const container = renderMarkdown(markdown);

    expect(container.querySelector(".katex, code")).toBeNull();
    expect(container.textContent).toBe(
      markdown
        .replace("[docs](https://example.com)", "docs")
        .replaceAll("**", "")
        .replace("\\$", "$"),
    );
  });

  it("keeps dollar signs inside code literal", () => {
    const container = renderMarkdown(
      "Use $HOME or `$PATH` and `$x$`.\n\n```\n$y$\n$$z$$\n```",
    );

    expect(container.querySelector(".katex")).toBeNull();
    expect(
      Array.from(
        container.querySelectorAll("code"),
        (code) => code.textContent,
      ),
    ).toEqual(["$PATH", "$x$", "$y$\n$$z$$\n"]);
  });

  it("keeps invalid math readable without breaking what follows", async () => {
    const container = renderMarkdown("Bad $\\frac{$ here.\n\nNext paragraph.");

    await waitFor(() =>
      expect(container.querySelector(".katex-error")).toHaveTextContent(
        "\\frac{",
      ),
    );
    expect(container.textContent).toContain("Next paragraph.");
  });

  it("uses a surface's own code component for code and still typesets math", async () => {
    const { container } = renderInProject(
      <MarkdownRenderer
        components={{
          code: ({ children }) => <code data-surface>{children}</code>,
        }}
      >
        {"`a` and $b$"}
      </MarkdownRenderer>,
    );

    await typeset(container, 1);
    expect(container.querySelectorAll("code[data-surface]")).toHaveLength(1);
  });

  it.each([false, true])(
    "keeps a mention whose title holds math as one badge (allowMentionEscapes %s)",
    (allowMentionEscapes) => {
      const { container } = renderInProject(
        <MarkdownRenderer
          badgeMentions
          allowMentionEscapes={allowMentionEscapes}
        >
          {"See @[task:abc-123|Make $x$ and $O(n)$ fast] now."}
        </MarkdownRenderer>,
      );

      const badges = container.querySelectorAll("[data-mention-token]");
      expect(badges).toHaveLength(1);
      expect(badges[0]).toHaveTextContent("Make $x$ and $O(n)$ fast");
      expect(container.querySelector(".katex")).toBeNull();
    },
  );

  it.each(["inline", "split"] as const)(
    "shows a changed formula as one removed and one added formula (%s)",
    async (mode) => {
      const { container } = renderInProject(
        <DiffRenderer
          oldContent="The loop is $O(n)$ overall."
          newContent="The loop is $O(n^2)$ overall."
          viewMode={mode}
        />,
      );

      expect(await typeset(container, 2)).toEqual(["O(n)", "O(n^2)"]);
      expect(container.textContent).not.toContain("$");
    },
  );
});
