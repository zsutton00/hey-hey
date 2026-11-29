import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { MemoryRouter, useLocation } from "react-router-dom";
import { ReactFlowProvider, type NodeProps } from "reactflow";
import { WorkStatus } from "../../../api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ExecutionGraphNode,
  type ExecutionGraphNodeData,
} from "./ExecutionGraphNode";
import type { ExecutionGraphNodeState } from "./executionGraphViewModel";
import { createHeyTheme } from "../../../contexts/ThemeContext";
import { MentionEditorContext } from "../../SmarterTextAreaCard/EditorContext";

const states: ExecutionGraphNodeState[] = [
  "idle",
  "eligible",
  "active",
  "blocked",
  "waiting_for_user",
  "completed",
  "stopped",
  "errored",
];

const nodeProps = (
  state: ExecutionGraphNodeState,
  selected: boolean,
  animateCurrentTask = true,
): NodeProps<ExecutionGraphNodeData> => ({
  id: state,
  type: "executionGraphNode",
  data: {
    node: { id: state, title: state, state, metadata: [] },
    hasIncomingEdges: false,
    hasOutgoingEdges: false,
    siblingIndex: 0,
    siblingCount: 1,
    animateCurrentTask,
  },
  selected,
  isConnectable: false,
  zIndex: 0,
  xPos: 0,
  yPos: 0,
  dragging: false,
});

const CurrentPath = () => (
  <span data-testid="current-path">{useLocation().pathname}</span>
);

const renderCardWithMentions = (
  mode: "light" | "dark",
  state: ExecutionGraphNodeState,
  selected: boolean,
  onCardClick: () => void = () => {},
) => {
  const props = nodeProps(state, selected);
  const theme = createHeyTheme(mode);
  render(
    <ThemeProvider theme={theme}>
      <MemoryRouter>
        <MentionEditorContext.Provider
          value={{
            organizationId: "org-1",
            projectId: "project-1",
            navigate: vi.fn(),
          }}
        >
          <ReactFlowProvider>
            <div onClick={onCardClick}>
              <ExecutionGraphNode
                {...props}
                data={{
                  ...props.data,
                  node: {
                    ...props.data.node,
                    title: "Extend @[feature:feature-1|Billing]",
                    summary: "Follows @[design_doc:doc-1|Ledger]",
                  },
                }}
              />
            </div>
            <CurrentPath />
          </ReactFlowProvider>
        </MentionEditorContext.Provider>
      </MemoryRouter>
    </ThemeProvider>,
  );
  return screen.getAllByTestId("mention-badge");
};

describe("ExecutionGraphNode", () => {
  describe.each(["light", "dark"] as const)("mentions in %s mode", (mode) => {
    // jsdom cascades by rule order, not specificity. Drawing a neutral card
    // first puts the mention's own rules ahead of the card's, as a browser
    // would rank them.
    beforeEach(() => {
      renderCardWithMentions(mode, "idle", false);
      cleanup();
    });

    it.each(["eligible", "active"] as const)(
      "takes the card text color on a primary-filled %s card",
      (state) => {
        const mentions = renderCardWithMentions(mode, state, false);

        expect(mentions).toHaveLength(2);
        for (const mention of mentions) {
          expect(mention.tagName).toBe("A");
          expect(getComputedStyle(mention).color).toBe("inherit");
          expect(getComputedStyle(mention.querySelector("svg")!).color).toBe(
            "inherit",
          );
          expect(mention.querySelector(".mention-text")).toHaveStyle({
            textDecoration: "underline",
          });
        }
      },
    );

    it.each([
      ["idle", false],
      ["active", true],
    ] as const)(
      "keeps its own color on a neutral card (%s, selected: %s)",
      (state, selected) => {
        const mentions = renderCardWithMentions(mode, state, selected);

        for (const mention of mentions) {
          expect(getComputedStyle(mention).color).toBe(
            "var(--mui-palette-primary-main)",
          );
          expect(mention.querySelector(".mention-text")).not.toHaveStyle({
            textDecoration: "underline",
          });
        }
      },
    );
  });

  it("opens a mention without triggering the card's own action", () => {
    const onCardClick = vi.fn();
    const [titleMention] = renderCardWithMentions(
      "light",
      "active",
      false,
      onCardClick,
    );

    fireEvent.click(titleMention);

    expect(onCardClick).not.toHaveBeenCalled();
    expect(screen.getByTestId("current-path")).toHaveTextContent("feature-1");
  });

  it.each(states)("renders the %s state decoration", (state) => {
    render(
      <ReactFlowProvider>
        <ExecutionGraphNode {...nodeProps(state, false)} />
      </ReactFlowProvider>,
    );
    expect(screen.getByTestId("execution-graph-node")).toHaveAttribute(
      "data-node-state",
      state,
    );
  });

  it("keeps selection independent from active execution state", () => {
    const { rerender } = render(
      <ReactFlowProvider>
        <ExecutionGraphNode {...nodeProps("active", false)} />
      </ReactFlowProvider>,
    );
    expect(screen.getByTestId("execution-graph-node")).toHaveAttribute(
      "data-selected",
      "false",
    );
    rerender(
      <ReactFlowProvider>
        <ExecutionGraphNode {...nodeProps("idle", true)} />
      </ReactFlowProvider>,
    );
    expect(screen.getByTestId("execution-graph-node")).toHaveAttribute(
      "data-node-state",
      "idle",
    );
    expect(screen.getByTestId("execution-graph-node")).toHaveAttribute(
      "data-selected",
      "true",
    );
  });

  it("uses a contrasting background for selected nodes", () => {
    const lightTheme = createTheme({ palette: { mode: "light" } });
    render(
      <ThemeProvider theme={lightTheme}>
        <ReactFlowProvider>
          <ExecutionGraphNode {...nodeProps("idle", true)} />
        </ReactFlowProvider>
      </ThemeProvider>,
    );

    expect(screen.getByTestId("execution-graph-node")).toHaveStyle({
      backgroundColor: lightTheme.palette.grey[200],
      outline: "none",
    });

    const darkTheme = createTheme({ palette: { mode: "dark" } });
    render(
      <ThemeProvider theme={darkTheme}>
        <ReactFlowProvider>
          <ExecutionGraphNode {...nodeProps("idle", true)} />
        </ReactFlowProvider>
      </ThemeProvider>,
    );

    expect(screen.getAllByTestId("execution-graph-node")[1]).toHaveStyle({
      backgroundColor: darkTheme.palette.common.white,
      outline: "none",
    });
  });

  it("marks the current task with an amber pulse", () => {
    const theme = createTheme({
      palette: {
        mode: "light",
        warning: { main: "#d99000" },
      },
    });
    render(
      <ThemeProvider theme={theme}>
        <ReactFlowProvider>
          <ExecutionGraphNode {...nodeProps("active", false)} />
        </ReactFlowProvider>
      </ThemeProvider>,
    );

    const card = screen.getByTestId("execution-graph-node");
    expect(card).toHaveStyle({
      outline: `2px solid ${theme.palette.warning.main}`,
    });
    expect(card).toHaveAttribute("data-current-task", "true");
    expect(getComputedStyle(card).borderColor).toBe("rgb(217, 144, 0)");
  });

  it("can keep the current-task outline static", () => {
    render(
      <ReactFlowProvider>
        <ExecutionGraphNode {...nodeProps("active", false, false)} />
      </ReactFlowProvider>,
    );

    expect(screen.getByTestId("execution-graph-node")).toHaveStyle({
      animation: "none",
    });
  });

  it("renders the shared base card chrome for adapter-provided content", () => {
    const props = nodeProps("eligible", false);
    render(
      <ReactFlowProvider>
        <ExecutionGraphNode
          {...props}
          data={{
            ...props.data,
            siblingIndex: 1,
            siblingCount: 2,
            node: {
              ...props.data.node,
              title: "Plan step",
              summary: "Plan rationale",
              entityType: "TASK",
              metadata: [{ id: "type", label: "TASK" }],
            },
          }}
        />
      </ReactFlowProvider>,
    );

    const card = screen.getByTestId("execution-graph-node");
    expect(card).toHaveAttribute("data-primary-emphasis", "true");
    expect(screen.queryByText("Eligible")).not.toBeInTheDocument();
    expect(screen.getByText("NOT STARTED")).toBeInTheDocument();
    expect(screen.getByText("TASK")).toBeInTheDocument();
    expect(screen.getByText("Plan rationale")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it.each([
    [WorkStatus.Verifying, "VERIFYING"],
    [WorkStatus.Cancelled, "CANCELLED"],
    [WorkStatus.Superseded, "SUPERSEDED"],
    [WorkStatus.Archived, "ARCHIVED"],
    [WorkStatus.OnHold, "ON HOLD"],
    [WorkStatus.Backlog, "BACKLOG"],
    [WorkStatus.Completed, "COMPLETED"],
  ])("labels a %s task with its real status", (status, label) => {
    const props = nodeProps("eligible", false);
    render(
      <ReactFlowProvider>
        <ExecutionGraphNode
          {...props}
          data={{
            ...props.data,
            node: { ...props.data.node, taskStatus: status },
          }}
        />
      </ReactFlowProvider>,
    );

    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.queryByText("NOT STARTED")).not.toBeInTheDocument();
  });
});
