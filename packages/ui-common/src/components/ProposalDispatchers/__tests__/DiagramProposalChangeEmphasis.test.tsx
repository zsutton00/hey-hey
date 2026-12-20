import { ThemeProvider, createTheme } from "@mui/material/styles";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import axios from "axios";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentEdgeCategory,
  AgentEdgeType,
  ProposalAction,
  ProposalEdgeTargetType,
  ProposalEdgeType,
  ProposalStatus,
  ProposalType,
  TargetEntityType,
  type ProjectedWorkItem,
  type ProjectedWorkItemChangeSetResponse,
  type ProjectedWorkItemRelationship,
  type ProposalResponseDto,
  type WorkItemChangeSetIdentity,
  type WorkItemChangeSetOperation,
  type WorkItemTypeDefinitionDto,
} from "../../../api";
import { createApiRuntime, registerApiRuntime } from "../../../clients";
import { ProjectContext } from "../../../contexts";
import { legacyStatuses } from "../../../test/fixtures/workItemStatuses";
import { workItemHandlers } from "../../../test/workItemGraphQLHandlers";
import type { FakeWorkItem } from "../../../test/workItemGraphQLAnswers";
import { WorkItemGraphProposalRenderer } from "../WorkItemGraphProposalRenderer";

// The real renderer and graph surface run; only the network is faked.

const ORG = "org-1";
const PROJECT = "project-1";

type ExistingIdentity = Extract<
  WorkItemChangeSetIdentity,
  { refType: "existing" }
>;

const existing = (id: string): ExistingIdentity => ({
  refType: "existing",
  id,
});
const temporary = (tempId: string): WorkItemChangeSetIdentity => ({
  refType: "temporary",
  tempId,
});

const diagram = existing("diagram-1");
const planner = existing("element-planner");
const store = existing("element-store");
const reviewer = temporary("element-reviewer");
const retryTask = existing("task-retry");
const auditTask = existing("task-audit");
const storeTask = existing("task-store");

const CURRENT_DESCRIPTION =
  "Plans a coding task and waits for approval before work starts.";
const PROPOSED_DESCRIPTION =
  "Plans a coding task and waits for a recorded approval before work starts.";
const STORE_DESCRIPTION = "Keeps every approved plan.";
const REVIEWER_DESCRIPTION = "Reviews the finished work.";

const typeDefinition = (
  key: string,
  extra: Partial<WorkItemTypeDefinitionDto> = {},
): WorkItemTypeDefinitionDto => ({
  key,
  name: key,
  role: "project-info",
  sections: [],
  statuses: legacyStatuses([]),
  ...extra,
});

const workItemTypes = [
  typeDefinition("DIAGRAM", {
    capabilities: {
      graph: {
        nodeChildType: "DIAGRAM_ELEMENT",
        layout: {
          sectionKey: "authoredPositions",
          schemaRef: "work-item-graph-layout.v1",
        },
        layoutPreference: {
          sectionKey: "layoutPreference",
          schemaRef: "work-item-graph-layout-preference.v1",
        },
        readableRelationships: [],
        editableRelationships: [],
        rendererKey: "work-item-graph",
        editorKey: "work-item-graph-editor",
        supportedActions: [],
      },
    },
  }),
  typeDefinition("DIAGRAM_ELEMENT"),
  typeDefinition("STANDARD", { name: "Task", role: "work-item" }),
].map((definition) => ({ definition, status: "ACTIVE", projectId: PROJECT }));

const elementSections = (id: string, description: string) => [
  {
    id: `${id}-description`,
    key: "description",
    content: description,
    materializedMarkdown: description,
  },
  {
    id: `${id}-diagramElementMetadata`,
    key: "diagramElementMetadata",
    content: { role: "COMPONENT" },
    materializedMarkdown: JSON.stringify({ role: "COMPONENT" }),
  },
];

const element = (
  identity: WorkItemChangeSetIdentity,
  name: string,
  description: string,
): ProjectedWorkItem => ({
  identity,
  label: name,
  name,
  type: "DIAGRAM_ELEMENT",
  parent: diagram,
  sections: elementSections(
    identity.refType === "existing" ? identity.id : identity.tempId,
    description,
  ),
  deleted: false,
});

const task = (identity: ExistingIdentity, name: string): FakeWorkItem => ({
  id: identity.id,
  name,
  type: "STANDARD",
  status: "ACTIVE",
});

const currentItems: FakeWorkItem[] = [
  { id: diagram.id, name: "Coding flow", type: "DIAGRAM", status: "ACTIVE" },
  ...[
    { identity: planner, name: "Planner", description: CURRENT_DESCRIPTION },
    { identity: store, name: "Plan store", description: STORE_DESCRIPTION },
  ].map(({ identity, name, description }) => ({
    id: identity.id,
    name,
    type: "DIAGRAM_ELEMENT",
    status: "ACTIVE",
    parentTaskId: diagram.id,
    sections: elementSections(identity.id, description),
  })),
  task(retryTask, "Retry approvals"),
  task(auditTask, "Audit plans"),
  task(storeTask, "Store plans"),
];

const fulfillment = (
  identity: WorkItemChangeSetIdentity,
  source: WorkItemChangeSetIdentity,
  target: WorkItemChangeSetIdentity,
): ProjectedWorkItemRelationship => ({
  identity,
  label: AgentEdgeType.FulfilledBy,
  source,
  target,
  sourceEntityType: TargetEntityType.Task,
  targetEntityType: TargetEntityType.Task,
  edgeType: AgentEdgeType.FulfilledBy,
  category: AgentEdgeCategory.Meta,
  deleted: false,
});

const identityLabels = {
  "existing:diagram-1": "Coding flow",
  "existing:element-planner": "Planner",
  "existing:element-store": "Plan store",
  "temporary:element-reviewer": "Reviewer",
  "existing:task-retry": "Retry approvals",
  "existing:task-audit": "Audit plans",
  "existing:task-store": "Store plans",
};

const projectionOf = (
  rootIdentity: WorkItemChangeSetIdentity,
  children: ProjectedWorkItem[],
  incidentRelationships: ProjectedWorkItemRelationship[],
): ProjectedWorkItemChangeSetResponse => {
  const layout = {
    key: "authoredPositions",
    content: {
      schemaVersion: "work-item-graph-layout.v1",
      nodes: children.map(({ identity }, index) => ({
        node:
          identity.refType === "existing"
            ? { kind: "persistedWorkItem", workItemId: identity.id }
            : { kind: "temporaryWorkItem", temporaryRef: identity.tempId },
        position: { x: 40 + index * 220, y: 40 },
      })),
    },
  };

  return {
    valid: true,
    projectedRoot: {
      identity: rootIdentity,
      label: "Coding flow",
      name: "Coding flow",
      type: "DIAGRAM",
      sections: [layout],
      deleted: false,
    },
    children,
    sections: [layout],
    incidentRelationships,
    identityLabels,
    issues: [],
    warnings: [],
  };
};

const declaredEdge = (sourceRef: WorkItemChangeSetIdentity) => ({
  sourceRef,
  targetEntityId: "proposal-design",
  targetEntityType: ProposalEdgeTargetType.Proposal,
  edgeType: ProposalEdgeType.RelatedTo,
  targetEntityTitle: "Approval design",
});

const proposalOf = (
  id: string,
  action: ProposalAction,
  root: WorkItemChangeSetIdentity,
  operations: WorkItemChangeSetOperation[],
) =>
  ({
    id,
    organizationId: ORG,
    projectId: PROJECT,
    action,
    status: ProposalStatus.Draft,
    type: ProposalType.Single,
    targetEntityId: root.refType === "existing" ? root.id : "",
    targetEntityType: TargetEntityType.Task,
    title: "Coding flow",
    updates: { root, operations },
    edges: [declaredEdge(planner)],
    approvals: [],
    requiredApprovals: 1,
    requestorId: "user-1",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  }) satisfies ProposalResponseDto;

const renderProposal = (
  proposal: ReturnType<typeof proposalOf>,
  projection: ProjectedWorkItemChangeSetResponse,
) => {
  globalThis.mswServer.use(
    ...workItemHandlers(currentItems),
    http.get("*/projects/:projectId/work-item-type-summaries", () =>
      HttpResponse.json({ data: workItemTypes }),
    ),
    http.get("*/projects/:projectId/work-item-types", () =>
      HttpResponse.json({ data: workItemTypes }),
    ),
    http.get("*/projects/:projectId/work-item-types/:key", ({ params }) =>
      HttpResponse.json({
        data: workItemTypes.find(
          ({ definition }) => definition.key === params.key,
        ),
      }),
    ),
    http.post("*/proposals/:proposalId/validate", () =>
      HttpResponse.json({ data: projection }),
    ),
  );

  return render(
    <MemoryRouter>
      <ThemeProvider theme={createTheme()}>
        <ProjectContext.Provider
          value={{
            organizationId: ORG,
            projectId: PROJECT,
            navigate: vi.fn(),
          }}
        >
          <WorkItemGraphProposalRenderer
            proposal={proposal}
            status={{ state: "pending" }}
            onApply={vi.fn()}
            organizationId={ORG}
            projectId={PROJECT}
          />
        </ProjectContext.Provider>
      </ThemeProvider>
    </MemoryRouter>,
  );
};

const card = (elementId: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    `[data-testid="workflow-inline-step"][data-step-id="${elementId}"]`,
  );
  if (!found) {
    throw new Error(`No card for ${elementId}`);
  }

  return found;
};

/** The card's frame holds both the card and its linked-item icons. */
const linkIcons = (elementId: string): HTMLElement[] => {
  const frame = card(elementId).closest<HTMLElement>(
    '[data-testid="workflow-inline-step-frame"]',
  )!;

  return within(frame).queryAllByTestId("diagram-element-direct-link");
};

const cardColors = (elementId: string) => {
  const style = window.getComputedStyle(card(elementId));

  return {
    border: style.border,
    backgroundColor: style.backgroundColor,
    boxShadow: style.boxShadow,
  };
};

const highlightedText = () =>
  screen
    .queryAllByTestId("diagram-element-changed-text")
    .map((mark) => mark.textContent?.trim());

describe("Diagram proposal change emphasis", () => {
  beforeEach(() => {
    const baseUrl = "http://localhost:3000/api/v1";
    const network = axios.create({ baseURL: baseUrl });
    registerApiRuntime(
      createApiRuntime({
        baseUrl,
        transport: {
          axios: network,
          request: (config) => network.request(config),
          setAuthToken: vi.fn(),
        },
      }),
    );
  });

  it("highlights only the reworded text and new link icons on an existing element", async () => {
    const added = temporary("fulfillment-retry");
    const operations: WorkItemChangeSetOperation[] = [
      {
        op: "section.replace",
        ref: planner,
        key: "description",
        content: PROPOSED_DESCRIPTION,
      },
      {
        op: "relationship.create",
        ref: added,
        source: planner,
        target: retryTask,
        edgeType: AgentEdgeType.FulfilledBy,
        category: AgentEdgeCategory.Meta,
      },
      {
        op: "workItem.create",
        ref: reviewer,
        name: "Reviewer",
        type: "DIAGRAM_ELEMENT",
        parent: diagram,
      },
      {
        op: "relationship.create",
        ref: temporary("fulfillment-reviewer"),
        source: reviewer,
        target: auditTask,
        edgeType: AgentEdgeType.FulfilledBy,
        category: AgentEdgeCategory.Meta,
      },
    ];

    renderProposal(
      proposalOf("proposal-update", ProposalAction.Update, diagram, operations),
      projectionOf(
        diagram,
        [
          element(planner, "Planner", PROPOSED_DESCRIPTION),
          element(store, "Plan store", STORE_DESCRIPTION),
          element(reviewer, "Reviewer", REVIEWER_DESCRIPTION),
        ],
        [
          // The current link comes first, as the graph read returns it.
          fulfillment(existing("fulfillment-audit"), planner, auditTask),
          fulfillment(added, planner, retryTask),
          fulfillment(existing("fulfillment-store"), store, storeTask),
          fulfillment(temporary("fulfillment-reviewer"), reviewer, auditTask),
        ],
      ),
    );

    // Highlights appear once the current Diagram has loaded.
    await waitFor(() => expect(highlightedText()).toEqual(["a recorded"]), {
      timeout: 5000,
    });
    expect(card(planner.id)).toHaveTextContent(PROPOSED_DESCRIPTION);

    // The changed card looks like the untouched one, unlike the added one.
    expect(card(planner.id)).toHaveAttribute("data-step-created", "false");
    expect(cardColors(planner.id)).toEqual(cardColors(store.id));
    const addedCardId = "temporary:element-reviewer";
    expect(card(addedCardId)).toHaveAttribute("data-step-created", "true");
    expect(cardColors(addedCardId)).not.toEqual(cardColors(store.id));

    // Both new links lead the changed card's strip; the current one follows.
    await waitFor(() =>
      expect(
        linkIcons(planner.id).map((icon) => icon.getAttribute("aria-label")),
      ).toEqual([
        "Proposed new link: Preview Retry approvals; Fulfilled by",
        "Proposed new link: Preview Approval design; Related to",
        "Preview Audit plans; Fulfilled by",
      ]),
    );
    expect(
      linkIcons(planner.id).map((icon) =>
        icon.getAttribute("data-proposed-addition"),
      ),
    ).toEqual(["true", "true", null]);
    [...linkIcons(store.id), ...linkIcons(addedCardId)].forEach((icon) => {
      expect(icon).not.toHaveAttribute("data-proposed-addition");
      expect(icon.getAttribute("aria-label")).toMatch(/^Preview /);
    });
    expect(linkIcons(addedCardId)).toHaveLength(1);

    fireEvent.click(linkIcons(planner.id)[0]);
    expect(await screen.findByTestId("entity-hover-card")).toHaveTextContent(
      "Retry approvals",
    );

    // The complete comparison is still there.
    const summary = screen.getByTestId("work-item-graph-change-summary");
    fireEvent.click(
      screen.getByTestId("work-item-graph-change-summary-toggle"),
    );
    await waitFor(() =>
      expect(summary).toHaveTextContent("Updated Description"),
    );
    expect(summary).toHaveTextContent(CURRENT_DESCRIPTION);
    expect(summary).toHaveTextContent(PROPOSED_DESCRIPTION);
    expect(summary).toHaveTextContent("Added FULFILLED BY");
    expect(summary).toHaveTextContent("Retry approvals");
  });

  it("draws an all-new Diagram without highlights or rings", async () => {
    const newDiagram = temporary("diagram-new");
    const newPlanner = temporary("element-new");
    const link = temporary("fulfillment-new");
    const operations: WorkItemChangeSetOperation[] = [
      {
        op: "workItem.create",
        ref: newDiagram,
        name: "Coding flow",
        type: "DIAGRAM",
      },
      {
        op: "workItem.create",
        ref: newPlanner,
        name: "Planner",
        type: "DIAGRAM_ELEMENT",
        parent: newDiagram,
      },
      {
        op: "relationship.create",
        ref: link,
        source: newPlanner,
        target: retryTask,
        edgeType: AgentEdgeType.FulfilledBy,
        category: AgentEdgeCategory.Meta,
      },
    ];

    renderProposal(
      {
        ...proposalOf(
          "proposal-create",
          ProposalAction.Create,
          newDiagram,
          operations,
        ),
        edges: [declaredEdge(newPlanner)],
      },
      projectionOf(
        newDiagram,
        [element(newPlanner, "Planner", PROPOSED_DESCRIPTION)],
        [fulfillment(link, newPlanner, retryTask)],
      ),
    );

    await waitFor(
      () => expect(linkIcons("temporary:element-new")).toHaveLength(2),
      { timeout: 5000 },
    );
    expect(highlightedText()).toEqual([]);
    linkIcons("temporary:element-new").forEach((icon) => {
      expect(icon).not.toHaveAttribute("data-proposed-addition");
      expect(icon.getAttribute("aria-label")).toMatch(/^Preview /);
    });
  });
});
