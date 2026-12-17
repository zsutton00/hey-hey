import {
  canonicalDiagramType,
  checkDiagramSections,
  diagramElementMetadataSchema,
  diagramMetadataSchema,
  parseDiagramJson,
} from '../../../tasks/diagram-metadata';
import { DiagramKind } from '@hey-hey/contracts/api/models';
import {
  parseDiagramGroupsContent,
  reconcileDiagramGroups,
  validateDiagramGroups,
} from '../../../tasks/diagram-groups';
import type { ProjectionRule, RuleContext } from '../projection-rule';
import {
  nodeKey,
  type IssueLayer,
  type NodeKey,
  type ProjectedEdge,
  type ProjectionState,
} from '../projection-state';
import type { RequestFacts } from '../request-facts';

const STRUCTURAL: IssueLayer = 'structural';
const REFERENTIAL: IssueLayer = 'referential';

const DIAGRAM_TYPES = new Set(['DIAGRAM', 'DIAGRAM_ELEMENT']);
const METADATA_KEYS = new Set(['diagramMetadata', 'diagramElementMetadata']);
const DIAGRAM_METADATA_KEY = 'diagramMetadata';
const DIAGRAM_ELEMENT_METADATA_KEY = 'diagramElementMetadata';

type NodesScope = { nodes: NodeKey[] };

const isDiagramType = (type: string | undefined): boolean =>
  type !== undefined && DIAGRAM_TYPES.has(canonicalDiagramType(type));

export const diagramMetadataRule: ProjectionRule<NodesScope> = {
  id: 'diagram.metadata',
  appliesTo(facts) {
    const nodes = new Set<NodeKey>();
    for (const create of facts.creates)
      if (isDiagramType(create.type)) nodes.add(create.node);
    for (const write of facts.sectionWrites)
      if (
        METADATA_KEYS.has(write.key) &&
        isDiagramType(facts.typeOf(write.node))
      )
        nodes.add(write.node);
    return nodes.size > 0 ? { nodes: [...nodes] } : null;
  },
  loads: (scope) => [{ kind: 'diagramTargets', of: scope.nodes }],
  check(state, scope, ctx) {
    for (const key of scope.nodes) {
      const node = state.nodes.get(key);
      if (!node || node.deleted || !isDiagramType(node.type)) continue;
      try {
        checkDiagramSections({
          type: node.type,
          sections: node.sections,
          definitions: ctx.registry.getSectionDefinitions(
            node.type,
            ctx.projectId,
          ),
          lookupTarget: (reference) => {
            const target = ctx.loaded.diagramTargets.get(reference.entityId);
            return target?.entityType === reference.entityType ? target : null;
          },
        });
      } catch (error) {
        ctx.addIssue(
          `nodes.${key}.sections`,
          'invalid_diagram_metadata',
          error instanceof Error ? error.message : 'Invalid Diagram metadata.',
          REFERENTIAL,
        );
      }
    }
  },
};

/**
 * The Diagram's live elements once the request applies: loaded children plus
 * the elements the request creates, moves, deletes or overlays there.
 */
function projectedDiagramChildren(
  state: ProjectionState,
  diagramKey: NodeKey,
  ctx: RuleContext,
): Set<NodeKey> {
  const namedChildren = [
    ...ctx.facts.creates
      .filter((create) => create.parent === diagramKey)
      .map((create) => create.node),
    ...ctx.facts.updates
      .filter(
        (update) =>
          update.parentChange?.from === diagramKey ||
          update.parentChange?.to === diagramKey,
      )
      .map((update) => update.node),
    ...ctx.facts.deletes
      .filter((deletion) => deletion.parent === diagramKey)
      .map((deletion) => deletion.node),
    ...[...ctx.findings.overlayNodes].filter(
      (key) => nodeKey(state.nodes.get(key)?.parent) === diagramKey,
    ),
  ];

  return new Set(
    [...(ctx.loaded.children.get(diagramKey) ?? []), ...namedChildren].filter(
      (key) => {
        const child = state.nodes.get(key);
        return (
          child !== undefined &&
          !child.deleted &&
          nodeKey(child.parent) === diagramKey
        );
      },
    ),
  );
}

/** The kind a Diagram metadata value declares, or undefined when it is malformed. */
function diagramKindOf(content: unknown): DiagramKind | undefined {
  try {
    const parsed = diagramMetadataSchema.safeParse(parseDiagramJson(content));
    return parsed.success ? parsed.data.kind : undefined;
  } catch {
    return undefined;
  }
}

/** The role a Diagram Element metadata value declares, or undefined when it is malformed. */
function diagramElementRoleOf(content: unknown): string | undefined {
  try {
    const parsed = diagramElementMetadataSchema.safeParse(
      parseDiagramJson(content),
    );
    return parsed.success ? parsed.data.role : undefined;
  } catch {
    return undefined;
  }
}

/** The last value the request writes to a section, if it replaces it. */
function writtenSectionContent(
  facts: RequestFacts,
  node: NodeKey,
  sectionKey: string,
): { content: unknown } | undefined {
  let written: { content: unknown } | undefined;
  for (const operation of facts.request.operations) {
    if (
      operation.op === 'section.replace' &&
      nodeKey(operation.ref) === node &&
      operation.key === sectionKey
    ) {
      written = { content: operation.content };
    }
  }
  return written;
}

type ProcessMarker = 'START' | 'END';
const PROCESS_MARKERS: readonly ProcessMarker[] = ['START', 'END'];
const isProcessMarker = (role: string | undefined): role is ProcessMarker =>
  role === 'START' || role === 'END';

type ProcessMarkersScope = {
  diagrams: { diagram: NodeKey; require: ProcessMarker[] }[];
};

const MISSING_PROCESS_MARKER = {
  START: {
    code: 'missing_process_start',
    reason:
      'A Process Diagram needs at least one element with role START, naming what triggers the process.',
    suggestion:
      'Keep or add an element with role START named for the trigger that enters the process.',
  },
  END: {
    code: 'missing_process_end',
    reason:
      'A Process Diagram needs at least one element with role END, naming the outcome of a path.',
    suggestion:
      'Keep or add an element with role END named for the outcome that ends a path.',
  },
} as const;

/**
 * New PROCESS Diagrams, and Diagrams switched to PROCESS, need a START and an
 * END; no edit may remove a PROCESS Diagram's last START or last END. Edits
 * that leave an older marker-less Diagram's markers as they are never trigger
 * the rule, so stored state the request does not touch never fails it.
 */
export const diagramProcessMarkersRule: ProjectionRule<ProcessMarkersScope> = {
  id: 'diagram.processMarkers',
  appliesTo(facts) {
    const required = new Map<NodeKey, Set<ProcessMarker>>();
    const requireMarkers = (
      diagram: NodeKey,
      markers: readonly ProcessMarker[],
    ) => {
      const set = required.get(diagram) ?? new Set<ProcessMarker>();
      markers.forEach((marker) => set.add(marker));
      required.set(diagram, set);
    };
    const isDiagram = (node: NodeKey) =>
      canonicalDiagramType(facts.typeOf(node) ?? '') === 'DIAGRAM';
    const isElement = (node: NodeKey) =>
      canonicalDiagramType(facts.typeOf(node) ?? '') === 'DIAGRAM_ELEMENT';
    const created = new Set(facts.creates.map((create) => create.node));

    // A new Process Diagram.
    for (const create of facts.creates) {
      if (!isDiagram(create.node)) {
        continue;
      }
      const metadata = writtenSectionContent(
        facts,
        create.node,
        DIAGRAM_METADATA_KEY,
      );
      if (diagramKindOf(metadata?.content) === DiagramKind.Process) {
        requireMarkers(create.node, PROCESS_MARKERS);
      }
    }

    // An existing Diagram switched to Process.
    for (const write of facts.sectionWrites) {
      if (
        write.kind !== 'replace' ||
        write.key !== DIAGRAM_METADATA_KEY ||
        created.has(write.node) ||
        !isDiagram(write.node)
      ) {
        continue;
      }
      const next = writtenSectionContent(facts, write.node, write.key);
      const stored = facts.sectionContentOf(write.node, write.key);
      if (
        diagramKindOf(next?.content) === DiagramKind.Process &&
        diagramKindOf(stored) !== DiagramKind.Process
      ) {
        requireMarkers(write.node, PROCESS_MARKERS);
      }
    }

    // An existing START or END deleted, moved away, re-roled or cleared.
    const storedMarkerOf = (node: NodeKey): ProcessMarker | undefined => {
      if (created.has(node) || !isElement(node)) {
        return undefined;
      }
      const role = diagramElementRoleOf(
        facts.sectionContentOf(node, DIAGRAM_ELEMENT_METADATA_KEY),
      );
      return isProcessMarker(role) ? role : undefined;
    };
    // A Diagram the request names is already hydrated with all its sections,
    // so its projected kind is known without a load. An element-rooted edit
    // may name only the element; its Diagram's kind is then unknown here.
    const isKnownNonProcess = (diagram: NodeKey): boolean => {
      if (created.has(diagram) || facts.typeOf(diagram) === undefined) {
        return false;
      }
      const cleared = facts.sectionWrites.some(
        (write) =>
          write.node === diagram &&
          write.key === DIAGRAM_METADATA_KEY &&
          write.kind === 'clear',
      );
      if (cleared) {
        return true;
      }
      const written = writtenSectionContent(
        facts,
        diagram,
        DIAGRAM_METADATA_KEY,
      );
      const content = written
        ? written.content
        : facts.sectionContentOf(diagram, DIAGRAM_METADATA_KEY);
      return diagramKindOf(content) !== DiagramKind.Process;
    };
    const loseMarker = (node: NodeKey, from: NodeKey | null | undefined) => {
      const marker = storedMarkerOf(node);
      if (marker && from && !isKnownNonProcess(from)) {
        requireMarkers(from, [marker]);
      }
    };
    for (const deletion of facts.deletes) {
      loseMarker(deletion.node, deletion.parent);
    }
    for (const update of facts.updates) {
      if (
        update.parentChange &&
        update.parentChange.from !== update.parentChange.to
      ) {
        loseMarker(update.node, update.parentChange.from);
      }
    }
    for (const write of facts.sectionWrites) {
      if (write.key !== DIAGRAM_ELEMENT_METADATA_KEY) {
        continue;
      }
      const marker = storedMarkerOf(write.node);
      const nextRole =
        write.kind === 'replace'
          ? diagramElementRoleOf(
              writtenSectionContent(facts, write.node, write.key)?.content,
            )
          : undefined;
      if (marker && nextRole !== marker) {
        loseMarker(write.node, facts.parentOf(write.node));
      }
    }

    return required.size > 0
      ? {
          diagrams: [...required].map(([diagram, markers]) => ({
            diagram,
            require: PROCESS_MARKERS.filter((marker) => markers.has(marker)),
          })),
        }
      : null;
  },
  loads: (scope) =>
    scope.diagrams.map(({ diagram }) => ({
      kind: 'diagramGraph',
      of: diagram,
    })),
  check(state, scope, ctx) {
    for (const { diagram: diagramKey, require } of scope.diagrams) {
      const diagram = state.nodes.get(diagramKey);
      if (!diagram || diagram.deleted) {
        continue;
      }

      // Malformed metadata is reported by diagram.metadata, not again here.
      const metadata = diagram.sections.find(
        (section) => section.key === DIAGRAM_METADATA_KEY,
      );
      if (diagramKindOf(metadata?.content) !== DiagramKind.Process) {
        continue;
      }

      const present = new Set<string>();
      for (const childKey of projectedDiagramChildren(state, diagramKey, ctx)) {
        const element = state.nodes
          .get(childKey)
          ?.sections.find(
            (section) => section.key === DIAGRAM_ELEMENT_METADATA_KEY,
          );
        const role = diagramElementRoleOf(element?.content);
        if (isProcessMarker(role)) {
          present.add(role);
        }
      }

      for (const marker of require) {
        if (present.has(marker)) {
          continue;
        }
        const missing = MISSING_PROCESS_MARKER[marker];
        ctx.addIssue(
          `nodes.${diagramKey}.sections.${DIAGRAM_METADATA_KEY}`,
          missing.code,
          missing.reason,
          STRUCTURAL,
          missing.suggestion,
        );
      }
    }
  },
};

type KindScope = { diagrams: NodeKey[] };

/**
 * Diagrams whose projected kind is `kind` and whose graph the request may
 * change: the Diagrams it names, writes, reparents into or out of, and the
 * Diagrams containing the elements and relationships it touches.
 */
function touchedDiagramsOfKind(
  facts: RequestFacts,
  kind: DiagramKind,
): KindScope | null {
  const diagrams = new Set<NodeKey>();
  const isOfKind = (node: NodeKey | null | undefined) => {
    if (!node || !isDiagramType(facts.typeOf(node))) return false;
    const metadataWrite = facts.request.operations.find(
      (operation) =>
        operation.op === 'section.replace' &&
        nodeKey(operation.ref) === node &&
        operation.key === DIAGRAM_METADATA_KEY,
    );
    const metadataCleared = facts.request.operations.some(
      (operation) =>
        operation.op === 'section.clear' &&
        nodeKey(operation.ref) === node &&
        operation.key === DIAGRAM_METADATA_KEY,
    );
    if (metadataCleared) return false;
    try {
      const metadata = diagramMetadataSchema.safeParse(
        parseDiagramJson(
          metadataWrite?.op === 'section.replace'
            ? metadataWrite.content
            : facts.sectionContentOf(node, DIAGRAM_METADATA_KEY),
        ),
      );
      return metadata.success && metadata.data.kind === kind;
    } catch {
      return false;
    }
  };
  const addDiagram = (node: NodeKey | null | undefined) => {
    if (node && isOfKind(node)) diagrams.add(node);
  };
  const addContainingDiagram = (node: NodeKey | null | undefined) => {
    if (!node) return;
    const parent = facts.parentOf(node);
    if (
      parent &&
      canonicalDiagramType(
        facts.parentTypeOf(node) ?? facts.typeOf(parent) ?? '',
      ) === 'DIAGRAM'
    ) {
      diagrams.add(parent);
    }
  };

  for (const create of facts.creates) {
    addDiagram(create.node);
    addDiagram(create.parent);
    addContainingDiagram(create.node);
  }
  for (const update of facts.updates) {
    addDiagram(update.node);
    addContainingDiagram(update.node);
    addDiagram(update.parentChange?.from);
    addDiagram(update.parentChange?.to);
    addContainingDiagram(update.parentChange?.to);
  }
  for (const deletion of facts.deletes) {
    addDiagram(deletion.parent);
    addContainingDiagram(deletion.node);
  }
  for (const write of facts.sectionWrites) {
    addDiagram(write.node);
    addContainingDiagram(write.node);
  }
  for (const operation of facts.relationshipOps) {
    addDiagram(operation.source);
    addDiagram(operation.target);
    addContainingDiagram(operation.source);
    addContainingDiagram(operation.target);
  }
  addDiagram(facts.root);
  addContainingDiagram(facts.root);

  return diagrams.size > 0 ? { diagrams: [...diagrams] } : null;
}

/** The persisted id or temporary id that names a relationship in issue paths. */
const relationshipField = (relationship: ProjectedEdge): string =>
  `relationships.${relationship.identity.refType === 'existing' ? relationship.identity.id : relationship.identity.tempId}`;

const INVALID_USER_FLOW_STEP =
  'User flow steps must have valid Diagram Element metadata.';

/**
 * A user flow (stored kind UX_FLOW) is valid only when every step and
 * transition is explicit. A step is a screen when it references a Mockup, and
 * otherwise a described step or, with role DECISION, a decision. A reference,
 * when present, must be a live Mockup.
 */
export const diagramUxFlowRule: ProjectionRule<KindScope> = {
  id: 'diagram.uxFlow',
  appliesTo: (facts) => touchedDiagramsOfKind(facts, DiagramKind.UxFlow),
  loads: (scope) => scope.diagrams.map((of) => ({ kind: 'diagramGraph', of })),
  check(state, scope, ctx) {
    for (const diagramKey of scope.diagrams) {
      const diagram = state.nodes.get(diagramKey);
      if (!diagram || diagram.deleted) continue;
      const metadataSection = diagram.sections.find(
        (section) => section.key === DIAGRAM_METADATA_KEY,
      );
      if (!metadataSection) continue;

      let metadataValue: unknown;
      try {
        metadataValue = parseDiagramJson(metadataSection.content);
      } catch {
        continue;
      }
      const metadata = diagramMetadataSchema.safeParse(metadataValue);
      if (!metadata.success || metadata.data.kind !== DiagramKind.UxFlow)
        continue;

      const children = projectedDiagramChildren(state, diagramKey, ctx);
      for (const childKey of children) {
        const child = state.nodes.get(childKey);
        if (!child || child.deleted) continue;
        const field = `nodes.${childKey}.sections.${DIAGRAM_ELEMENT_METADATA_KEY}`;
        const elementSection = child.sections.find(
          (section) => section.key === DIAGRAM_ELEMENT_METADATA_KEY,
        );
        let elementValue: unknown;
        try {
          elementValue = parseDiagramJson(elementSection?.content);
        } catch {
          ctx.addIssue(
            field,
            'invalid_ux_flow_screen',
            INVALID_USER_FLOW_STEP,
            REFERENTIAL,
          );
          continue;
        }
        const parsed = diagramElementMetadataSchema.safeParse(elementValue);
        if (!parsed.success) {
          ctx.addIssue(
            field,
            'invalid_ux_flow_screen',
            INVALID_USER_FLOW_STEP,
            REFERENTIAL,
          );
          continue;
        }

        const reference = parsed.data.canonicalReference;
        if (reference) {
          const target = ctx.loaded.diagramTargets.get(reference.entityId);
          if (
            reference.entityType !== 'TASK' ||
            canonicalDiagramType(target?.type ?? '') !== 'mockup'
          ) {
            ctx.addIssue(
              field,
              'invalid_ux_flow_mockup_reference',
              'A user flow step may canonically reference only a live Mockup work item, which makes it a screen. Leave the reference off for a described or decision step and link other items with ordinary links.',
              REFERENTIAL,
            );
            continue;
          }
        }

        try {
          checkDiagramSections({
            type: child.type,
            sections: child.sections,
            definitions: ctx.registry.getSectionDefinitions(
              child.type,
              ctx.projectId,
            ),
            lookupTarget: (candidate) => {
              const resolved = ctx.loaded.diagramTargets.get(
                candidate.entityId,
              );
              return resolved?.entityType === candidate.entityType
                ? resolved
                : null;
            },
          });
        } catch (error) {
          ctx.addIssue(
            field,
            'invalid_ux_flow_screen',
            error instanceof Error
              ? error.message
              : 'User flow step metadata violates the effective Diagram Element policy.',
            REFERENTIAL,
          );
        }
      }

      for (const relationship of state.relationships.values()) {
        if (
          relationship.deleted ||
          relationship.category !== 'flow' ||
          !['STANDARD', 'CONDITIONAL', 'LOOP'].includes(relationship.edgeType)
        ) {
          continue;
        }
        const source = nodeKey(relationship.source);
        const target = nodeKey(relationship.target);
        if (!children.has(source) && !children.has(target)) continue;
        const field = `${relationshipField(relationship)}.actionLabel`;
        if (!children.has(source) || !children.has(target)) {
          ctx.addIssue(
            field,
            'invalid_ux_flow_transition_endpoint',
            'User flow transitions must connect two steps in the same Diagram.',
            REFERENTIAL,
          );
          continue;
        }
        if (!relationship.actionLabel?.trim()) {
          ctx.addIssue(
            field,
            'missing_ux_flow_action_label',
            'Every user flow transition must have a non-empty triggering-action label; from a decision, label it with the choice.',
            STRUCTURAL,
          );
        }
        if (!relationship.transitionRole) {
          ctx.addIssue(
            field.replace(/\.actionLabel$/, '.transitionRole'),
            'missing_ux_flow_transition_role',
            'Every user flow transition must declare a transition role: PRIMARY_PROGRESSION, ERROR_PATH, RECOVERY or RETURN.',
            STRUCTURAL,
          );
        }
      }
    }
  },
};

const FLOW_EDGE_TYPES = new Set(['STANDARD', 'CONDITIONAL', 'LOOP']);

/**
 * A SEQUENCE Diagram's messages are its STANDARD flow links between its own
 * participants, including self-messages. Each carries a unique positive
 * message order. CONDITIONAL and LOOP have no Sequence meaning, so they are
 * rejected. The whole projected graph is checked, so one change set may swap
 * positions. Overview-only is enforced by the Diagram metadata schema.
 */
export const diagramSequenceRule: ProjectionRule<KindScope> = {
  id: 'diagram.sequence',
  appliesTo: (facts) => touchedDiagramsOfKind(facts, DiagramKind.Sequence),
  loads: (scope) => scope.diagrams.map((of) => ({ kind: 'diagramGraph', of })),
  check(state, scope, ctx) {
    for (const diagramKey of scope.diagrams) {
      const diagram = state.nodes.get(diagramKey);
      if (!diagram || diagram.deleted) {
        continue;
      }
      const metadata = diagram.sections.find(
        (section) => section.key === DIAGRAM_METADATA_KEY,
      );
      if (diagramKindOf(metadata?.content) !== DiagramKind.Sequence) {
        continue;
      }

      const participants = projectedDiagramChildren(state, diagramKey, ctx);
      const messagesByOrder = new Map<number, ProjectedEdge[]>();

      for (const relationship of state.relationships.values()) {
        if (
          relationship.deleted ||
          !FLOW_EDGE_TYPES.has(relationship.edgeType)
        ) {
          continue;
        }
        const source = nodeKey(relationship.source);
        const target = nodeKey(relationship.target);
        if (!participants.has(source) && !participants.has(target)) {
          continue;
        }

        const field = relationshipField(relationship);
        if (relationship.edgeType !== 'STANDARD') {
          ctx.addIssue(
            `${field}.edgeType`,
            'invalid_sequence_message_variant',
            `A Sequence Diagram message must be a STANDARD link; ${relationship.edgeType} is not allowed.`,
            STRUCTURAL,
            'Change the link to STANDARD and give it a messageOrder, or remove it.',
          );
          continue;
        }
        if (!participants.has(source) || !participants.has(target)) {
          ctx.addIssue(
            field,
            'invalid_sequence_message_endpoint',
            'A Sequence Diagram message must connect two participants in the same Diagram.',
            REFERENTIAL,
          );
          continue;
        }
        const order = relationship.messageOrder;
        if (order === null || order === undefined) {
          ctx.addIssue(
            `${field}.messageOrder`,
            'missing_sequence_message_order',
            'Every Sequence Diagram message needs a messageOrder, a positive integer giving its position.',
            STRUCTURAL,
          );
          continue;
        }
        messagesByOrder.set(order, [
          ...(messagesByOrder.get(order) ?? []),
          relationship,
        ]);
      }

      for (const [order, messages] of messagesByOrder) {
        if (messages.length < 2) {
          continue;
        }
        for (const message of messages) {
          ctx.addIssue(
            `${relationshipField(message)}.messageOrder`,
            'duplicate_sequence_message_order',
            `messageOrder ${order} is used by ${messages.length} messages in this Sequence Diagram; each message needs its own position.`,
            STRUCTURAL,
          );
        }
      }
    }
  },
};

type GroupsScope = {
  root: NodeKey;
  groups: {
    node: NodeKey;
    sectionKey: string;
    replaced: boolean;
    /** Children the request creates, deletes or reparents under `node`. */
    named: NodeKey[];
  }[];
};

/** Children the request names under `parent`, before and after it applies. */
function namedChildren(facts: RequestFacts, parent: NodeKey): NodeKey[] {
  return [
    ...facts.creates.filter((c) => c.parent === parent).map((c) => c.node),
    ...facts.deletes.filter((d) => d.parent === parent).map((d) => d.node),
    ...facts.updates
      .filter(
        (u) => u.parentChange?.from === parent || u.parentChange?.to === parent,
      )
      .map((u) => u.node),
  ];
}

/**
 * Groups are graph-local: members must be the root graph's projected
 * elements. Elements deleted by the change set are pruned (the materializer
 * prunes identically), while a dangling parent group in an explicit
 * replacement is rejected because publication must match the stored
 * operation without consulting prior state. Only in-scope nodes' content is
 * canonicalized; other stored content is left as it is.
 */
export const diagramGroupsRule: ProjectionRule<GroupsScope> = {
  id: 'diagram.groups',
  appliesTo(facts, registry, projectId) {
    const groups = new Map<NodeKey, GroupsScope['groups'][number]>();
    const sectionKeyOf = (node: NodeKey | null): string | undefined => {
      const type = node ? facts.typeOf(node) : undefined;
      return type
        ? (registry.getGraphCapability(type, projectId)?.groups?.sectionKey ??
            undefined)
        : undefined;
    };
    for (const write of facts.sectionWrites) {
      const sectionKey = sectionKeyOf(write.node);
      if (write.kind === 'replace' && sectionKey === write.key)
        groups.set(write.node, {
          node: write.node,
          sectionKey,
          replaced: true,
          named: namedChildren(facts, write.node),
        });
    }
    for (const { parent } of [...facts.creates, ...facts.deletes]) {
      const sectionKey = sectionKeyOf(parent);
      if (parent && sectionKey && !groups.has(parent))
        groups.set(parent, {
          node: parent,
          sectionKey,
          replaced: false,
          named: namedChildren(facts, parent),
        });
    }
    return groups.size > 0
      ? { root: facts.root, groups: [...groups.values()] }
      : null;
  },
  loads: (scope) =>
    scope.groups
      .filter(({ replaced }) => replaced)
      .map(({ node }) => ({ kind: 'children', of: node })),
  check(state, scope, ctx) {
    for (const { node: key, sectionKey, replaced, named } of scope.groups) {
      const node = state.nodes.get(key);
      if (!node || node.deleted) continue;
      const section = node.sections.find(
        (candidate) => candidate.key === sectionKey,
      );
      if (!section || section.content === null || section.content === undefined)
        continue;
      const field = `nodes.${key}.sections.${sectionKey}`;
      const parsed = parseDiagramGroupsContent(section.content);
      if (!parsed.success) {
        ctx.addIssue(
          field,
          'invalid_diagram_groups',
          parsed.message,
          STRUCTURAL,
        );
        continue;
      }
      const live = new Set<string>();
      const removed = new Set<string>();
      const candidates = new Set([
        ...(ctx.loaded.children.get(key) ?? []),
        ...named,
      ]);
      for (const childKey of candidates) {
        const child = state.nodes.get(childKey);
        if (!child || nodeKey(child.parent) !== key) continue;
        (child.deleted ? removed : live).add(childKey);
      }
      const reconciled = reconcileDiagramGroups(parsed.value, {
        removedMemberKeys: removed,
      });
      // Only a replaced value is the change set's claim, and members are
      // graph-local to the root, so resolve them just there.
      const issues = validateDiagramGroups(
        reconciled,
        key === scope.root && replaced ? live : undefined,
      );
      for (const issue of issues) {
        ctx.addIssue(
          `${field}.${issue.path}`,
          issue.code,
          issue.message,
          issue.code === 'dangling_group_member' ? REFERENTIAL : STRUCTURAL,
          issue.code === 'unknown_parent_group'
            ? 'Set parentGroupId to a surviving ancestor or omit it.'
            : undefined,
        );
      }
      section.content = reconciled;
    }
  },
};
