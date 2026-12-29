import { restrictTaskWhere } from '../../read-restriction/read-policy';
import type { Prisma } from '@prisma/client';
import type { TestCheckedItem } from '@hey-hey/contracts/api/models';
import type { AgentEdge } from '../../generated/graphs';
import { AgentEdgeType } from '../../generated/graphs/model/agentEdgeType';
import type { AgentEdgeClientService } from '../agent-edge-client.service';
import type { OrganizationId, ProjectId } from '../../types';
import { inspectFeatureRequirementsSection } from './feature-requirements-reader';
import {
  type CheckedItemFingerprinter,
  checkedItemKey,
  fingerprintCheckedContent,
  isRequirementEntry,
} from './test-checked-items';
import { WORK_ITEM_TYPE_KEYS } from './work-item-type-keys';

const FEATURE_DESCRIPTION_SECTION_KEY = 'description';
const FEATURE_REQUIREMENTS_SECTION_KEY = 'requirements';
const DIAGRAM_CONNECTION_TYPES: ReadonlySet<string> = new Set([
  AgentEdgeType.Standard,
  AgentEdgeType.Conditional,
  AgentEdgeType.Loop,
]);

const SECTION_SELECT = {
  select: { key: true, materializedMarkdown: true },
} as const;

type StoredSection = { key: string; materializedMarkdown: string | null };

type StoredItem = {
  id: string;
  type: string;
  name: string;
  parentTaskId: string | null;
  sections: StoredSection[];
};

/** Reads go through the caller's client so they join its transaction. */
export type CheckedItemStore = Pick<Prisma.TransactionClient, 'task'>;

/** Reads the flow connections touching a Diagram's nodes from Graph. */
export type DiagramConnectionReader = (
  nodeIds: ReadonlySet<string>,
) => Promise<AgentEdge[]>;

/** Reads a Diagram's connections through the Graph incident-edge read. */
export function graphDiagramConnectionReader(
  agentEdgeClient: Pick<AgentEdgeClientService, 'findIncident'>,
  organizationId: OrganizationId,
  projectId: ProjectId,
  token: string,
): DiagramConnectionReader {
  return (nodeIds) =>
    agentEdgeClient.findIncident(
      organizationId,
      projectId,
      {
        nodeIds: new Set(nodeIds),
        types: new Set([
          AgentEdgeType.Standard,
          AgentEdgeType.Conditional,
          AgentEdgeType.Loop,
        ]),
      },
      token,
    );
}

export type CheckedItemResolutionCode =
  | 'checked_item_not_found'
  | 'checked_requirement_not_found'
  | 'checked_item_wrong_type'
  | 'checked_feature_requirements_unreadable';

/**
 * An entry names something that cannot be checked: a missing or archived
 * item, a requirement its Feature does not carry, or a part the item does
 * not have.
 */
export class CheckedItemResolutionError extends Error {
  constructor(
    readonly code: CheckedItemResolutionCode,
    readonly entryKey: string,
    message: string,
  ) {
    super(message);
    this.name = 'CheckedItemResolutionError';
  }
}

function canonical(value: unknown): string {
  return JSON.stringify(value);
}

function sortedSections(sections: readonly StoredSection[]) {
  return [...sections]
    .filter((section) => section.materializedMarkdown !== null)
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((section) => [section.key, section.materializedMarkdown]);
}

function sectionContent(item: StoredItem, key: string): string | null {
  return (
    item.sections.find((section) => section.key === key)
      ?.materializedMarkdown ?? null
  );
}

function connectionShape(edge: AgentEdge) {
  return [
    edge.sourceNodeId,
    edge.targetNodeId,
    edge.type,
    edge.direction ?? null,
    edge.predicate ?? null,
    edge.actionLabel ?? null,
    edge.transitionRole ?? null,
  ];
}

/**
 * Build the fingerprinter for one project. Every read is limited to the items
 * the entries name (and a Diagram's own elements), so the cost follows the
 * Test, never the project.
 */
export function createCheckedItemFingerprinter(params: {
  db: CheckedItemStore;
  organizationId: string;
  projectId: string;
  readDiagramConnections: DiagramConnectionReader;
  /** A pre-run comparison treats a removed target as changed. */
  allowMissingTargets?: boolean;
  labels?: Map<string, string>;
}): CheckedItemFingerprinter {
  return async (entries) => {
    const itemIds = [
      ...new Set(
        entries.map((entry) =>
          isRequirementEntry(entry) ? entry.featureId : entry.itemId,
        ),
      ),
    ];
    const items: StoredItem[] = await params.db.task.findMany({
      where: restrictTaskWhere({
        id: { in: itemIds },
        organizationId: params.organizationId,
        projectId: params.projectId,
        archivedAt: null,
      }),
      select: {
        id: true,
        name: true,
        type: true,
        parentTaskId: true,
        sections: SECTION_SELECT,
      },
    });
    const itemsById = new Map(items.map((item) => [item.id, item]));

    const diagramIds = items
      .filter((item) => item.type === WORK_ITEM_TYPE_KEYS.Diagram)
      .map((item) => item.id);
    const diagramContent = await readDiagramContent(params, diagramIds);
    const diagramNames = params.labels
      ? await readElementDiagramNames(params, items)
      : new Map<string, string>();

    const result = new Map<string, string>();
    for (const entry of entries) {
      const key = checkedItemKey(entry);
      if (params.labels) {
        const item = itemsById.get(
          isRequirementEntry(entry) ? entry.featureId : entry.itemId,
        );
        const requirement =
          item && isRequirementEntry(entry)
            ? inspectFeatureRequirementsSection(
                sectionContent(item, FEATURE_REQUIREMENTS_SECTION_KEY),
              ).section?.records.find(
                (record) => record.id === entry.requirementId,
              )
            : undefined;
        params.labels.set(
          key,
          requirement?.statement ??
            (item && isRequirementEntry(entry)
              ? `Removed requirement on ${item.name}`
              : item
                ? itemLabel(item, diagramNames)
                : 'Removed checked item'),
        );
      }
      try {
        const content = canonicalCheckedContent(
          entry,
          key,
          itemsById,
          diagramContent,
        );
        result.set(key, fingerprintCheckedContent(content));
      } catch (error) {
        if (
          params.allowMissingTargets &&
          error instanceof CheckedItemResolutionError &&
          (error.code === 'checked_item_not_found' ||
            error.code === 'checked_requirement_not_found' ||
            error.code === 'checked_item_wrong_type')
        ) {
          continue;
        }
        throw error;
      }
    }
    return result;
  };
}

/** Names of the Diagrams that hold the listed Diagram Elements, by Diagram id. */
async function readElementDiagramNames(
  params: { db: CheckedItemStore; organizationId: string; projectId: string },
  items: readonly StoredItem[],
): Promise<Map<string, string>> {
  const diagramIds = items.flatMap((item) =>
    item.type === WORK_ITEM_TYPE_KEYS.DiagramElement && item.parentTaskId
      ? [item.parentTaskId]
      : [],
  );
  if (diagramIds.length === 0) {
    return new Map();
  }

  const diagrams = await params.db.task.findMany({
    where: restrictTaskWhere({
      id: { in: diagramIds },
      organizationId: params.organizationId,
      projectId: params.projectId,
    }),
    select: { id: true, name: true },
  });
  return new Map(diagrams.map(({ id, name }) => [id, name]));
}

/** An element is named with its Diagram, since its own name may be generic. */
function itemLabel(
  item: StoredItem,
  diagramNames: ReadonlyMap<string, string>,
): string {
  const diagramName = item.parentTaskId
    ? diagramNames.get(item.parentTaskId)
    : undefined;
  return item.type === WORK_ITEM_TYPE_KEYS.DiagramElement && diagramName
    ? `${item.name} in ${diagramName}`
    : item.name;
}

async function readDiagramContent(
  params: {
    db: CheckedItemStore;
    organizationId: string;
    projectId: string;
    readDiagramConnections: DiagramConnectionReader;
  },
  diagramIds: readonly string[],
): Promise<Map<string, { elements: StoredItem[]; connections: AgentEdge[] }>> {
  const result = new Map<
    string,
    { elements: StoredItem[]; connections: AgentEdge[] }
  >();
  if (diagramIds.length === 0) {
    return result;
  }

  const elements: StoredItem[] = await params.db.task.findMany({
    where: {
      parentTaskId: { in: [...diagramIds] },
      organizationId: params.organizationId,
      projectId: params.projectId,
      type: WORK_ITEM_TYPE_KEYS.DiagramElement,
      archivedAt: null,
    },
    select: {
      id: true,
      type: true,
      name: true,
      parentTaskId: true,
      sections: SECTION_SELECT,
    },
  });

  for (const diagramId of diagramIds) {
    const own = elements.filter(
      (element) => element.parentTaskId === diagramId,
    );
    const nodeIds = new Set([diagramId, ...own.map((element) => element.id)]);
    const edges = await params.readDiagramConnections(nodeIds);
    const connections = edges.filter(
      (edge) =>
        DIAGRAM_CONNECTION_TYPES.has(edge.type) &&
        nodeIds.has(edge.sourceNodeId) &&
        nodeIds.has(edge.targetNodeId),
    );
    result.set(diagramId, { elements: own, connections });
  }
  return result;
}

function requireItem(
  itemsById: ReadonlyMap<string, StoredItem>,
  itemId: string,
  key: string,
): StoredItem {
  const item = itemsById.get(itemId);
  if (!item) {
    throw new CheckedItemResolutionError(
      'checked_item_not_found',
      key,
      `Checked item ${itemId} does not exist in this project or is archived.`,
    );
  }
  return item;
}

function wrongType(key: string, item: StoredItem, expected: string): never {
  throw new CheckedItemResolutionError(
    'checked_item_wrong_type',
    key,
    `Checked item ${item.id} is a ${item.type}; ${expected}.`,
  );
}

function canonicalCheckedContent(
  entry: TestCheckedItem,
  key: string,
  itemsById: ReadonlyMap<string, StoredItem>,
  diagramContent: ReadonlyMap<
    string,
    { elements: StoredItem[]; connections: AgentEdge[] }
  >,
): string {
  if (isRequirementEntry(entry)) {
    const feature = requireItem(itemsById, entry.featureId, key);
    if (feature.type !== WORK_ITEM_TYPE_KEYS.Feature) {
      wrongType(key, feature, 'a requirement must belong to a Feature');
    }
    const read = inspectFeatureRequirementsSection(
      sectionContent(feature, FEATURE_REQUIREMENTS_SECTION_KEY),
    );
    if (read.state === 'malformed') {
      throw new CheckedItemResolutionError(
        'checked_feature_requirements_unreadable',
        key,
        `Feature ${feature.id} requirements cannot be read (${read.error.code}).`,
      );
    }
    const record = read.section?.records.find(
      (candidate) => candidate.id === entry.requirementId,
    );
    if (!record) {
      throw new CheckedItemResolutionError(
        'checked_requirement_not_found',
        key,
        `Feature ${feature.id} has no requirement ${entry.requirementId}.`,
      );
    }
    return canonical(['requirement', record.statement]);
  }

  const item = requireItem(itemsById, entry.itemId, key);
  if (entry.part === 'DESCRIPTION') {
    if (item.type !== WORK_ITEM_TYPE_KEYS.Feature) {
      wrongType(key, item, 'only a Feature has a checked description');
    }
    return canonical([
      'description',
      sectionContent(item, FEATURE_DESCRIPTION_SECTION_KEY) ?? '',
    ]);
  }

  if (item.type === WORK_ITEM_TYPE_KEYS.Mockup) {
    return canonical(['mockup', sortedSections(item.sections)]);
  }
  if (item.type === WORK_ITEM_TYPE_KEYS.Diagram) {
    const diagram = diagramContent.get(item.id) ?? {
      elements: [],
      connections: [],
    };
    return canonical([
      'diagram',
      sortedSections(item.sections),
      [...diagram.elements]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((element) => [
          element.id,
          element.name,
          sortedSections(element.sections),
        ]),
      diagram.connections
        .map(connectionShape)
        .sort((a, b) => canonical(a).localeCompare(canonical(b))),
    ]);
  }
  if (item.type === WORK_ITEM_TYPE_KEYS.DiagramElement) {
    // The name is the label drawn on the Diagram, so it is content here as it
    // is in the whole Diagram. Connections belong to the Diagram alone.
    return canonical([
      'diagram_element',
      item.name,
      sortedSections(item.sections),
    ]);
  }
  return wrongType(
    key,
    item,
    'only a Mockup, a Diagram or a Diagram Element has checked content',
  );
}
