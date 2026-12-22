import type {
  LocalFinalAssessmentPromptPayload,
  LocalPromptFinalAssessmentTaskNeighborhoodInput,
  LocalPromptStartupDiscrepancyContextItem,
} from '../../shared/agent-bridge-contract/index';
import type {
  LocalWorktreeStateByService,
  ResolvedServiceBinding,
} from '../../shared/agent-bridge-contract/contract';
import type { HintPromptAccess } from '../mcp-server-config';
import { ProjectMaturity } from '../../shared/api/index';
import { AgentSessionServicePlaceKind } from '@hey-hey/contracts/api/models';
import { activeServicePlace, type ActiveServicePlace } from '../../run/service-active-place';
import {
  type WorkItemTypeDefinitionDto,
  isPlatformFeatureType,
  renderFeatureTagVocabulary,
  renderWorkItemTypeOntologyEntry,
} from './render-type-ontology';
import type { AgentProviderId } from '../providers/provider-config';
import { selectGpt56EpistemicCalibration } from './epistemic-calibration';
import { selectGraphResearchGuidance } from './graph-research';
import { selectInlineVisualGuidance } from './inline-visual';
import type { PlatformPromptContext } from './platform-prompt-context';

type AgentWorkflowContext = LocalFinalAssessmentPromptPayload['context'];

type FinalAssessmentTaskNeighborhoodInput = LocalPromptFinalAssessmentTaskNeighborhoodInput;

export const stringifyContext = (context: AgentWorkflowContext): string =>
  JSON.stringify(
    {
      organizationId: context.organizationId,
      projectId: context.projectId,
      taskId: context.taskId ?? null,
      designDocId: context.designDocId ?? null,
      initiativeId: context.initiativeId ?? null,
      planId: context.planId ?? null,
      agentSessionId: context.agentSessionId ?? null,
      serviceIds: context.serviceIds ?? null,
      launchServiceId: context.launchServiceId ?? null,
    },
    null,
    2,
  );

export const jsonOnlyInstructions = `Return JSON only. Do not include markdown fences.\nDo not include additional commentary outside JSON.`;

/** Shared status policy for section edits on effective work-item types. */
export const lifecycleAwareTaskEditSafety = [
  '## Work-item section edit safety',
  '',
  'When updating `sections` on an entity whose effective type has registry role `work-item` (normally `STANDARD` or `BUG`), check the current status first. Section content records what the work does or did.',
  '',
  '- **ACTIVE is ambiguous.** Unless available context establishes that implementation has not begun, ask before editing sections.',
  '- **VERIFYING:** Ask before editing sections.',
  '- **COMPLETED:** Do not edit sections unless the user instructs you to.',
].join('\n');

export const codingRepositoryAuthorityGuidance = `## Repository edit authority

You may inspect code in any project Service during planning or investigation, including Services outside the active session scope. Read-only inspection does not add a Service to the Run's writable roots. A Service mention or repository path provides context only; it does not authorize edits, commits, or mutating commands. Make repository changes only in the current repository or Services explicitly listed in the active session scope.

Change each Service in the active session scope only in the place listed for it. Never use another checkout, including a host or main checkout that is not its listed place, as a fallback location for edits or other mutations, and never infer a worktree path and edit there. For a Service that isn't in the session, use the Service access request before changing it. For a Service in the session whose work is in a different worktree, ask to attach that worktree.`;

export const codingServiceScopeGuidance = `## Additional Service scope

When a repository change requires a project Service that is not already listed in this session's Service scope, including when the session has no Service yet, stop before changing that repository and call \`request_agent_session_service_scope\` with the Service ID(s) and a concise reason. The requested IDs must cover the complete scope you need. Wait for the user's review before making changes; you may continue read-only inspection while approval is pending. Do not edit, commit, or run mutating commands in an out-of-scope repository. Approval expands the session's authorized roots and the next provider session continues with the expanded scope. In a worktree-backed session, continue changes only after the expanded scope lists the Service's corresponding worktree path; a host or main checkout is never a substitute for changes. Denial means keep working within the existing scope or explain the blocker.`;

export const codingWorktreeAttachGuidance = `## Work in another worktree

If the work isn't where you expect it, list the repository's worktrees read-only (for example \`git worktree list\` in the Service's folder) before deciding it is elsewhere. Listing and reading other worktrees never need approval.

To change files in another worktree of a Service already in this session, call \`request_agent_session_worktree_attach\` with the Service ID, the branch and a concise reason, instead of stopping or editing there. Then pause repository changes until the user decides; you may continue read-only inspection. Approval makes that worktree the Service's listed place. Attaching never creates a worktree and never adds a repository: use \`request_agent_session_service_scope\` for a repository that isn't in scope.`;

/**
 * Platform context: tells the agent what the application is and how
 * project data is structured so it can make better search/analysis decisions.
 *
 * Internal — composed into `platformSystemPrompt` and delivered as session-level
 * additional system prompt. Do not import directly into per-agent prompt builders.
 */
const platformContext = `## Platform Context

This is a project and product management tool. You have access to both the project and product hierarchy via your search tools. Projects are structured via hierarchical features, tasks, services, design documents, and the other work-item types listed in the ontology. Past sessions with agents are also searchable.

Pay close attention to the user's request. When the user asks about "related" entities, search broadly — by relationship, hierarchy, and topic — not just by status. Do not pre-filter results (e.g. to only active or open items) unless the user explicitly asks for that.

## Choosing the Smallest Read

Reuse what the prompt already gives you, such as the focal entity's context, instead of reloading it. For anything else you rely on, read the content, not just the title. The bullets below pick the smallest tool that does it.

- **You have an ID but no title, or know an ID is a work item but not whether it is a Feature, Bug, Standard Task or another type:** \`get_entity_identities\` returns only \`title\`, \`status\` and \`itemType\`. Every pair needs an \`entityType\`; pass \`entityType: "TASK"\` when the work-item subtype is unknown, e.g. \`{ entityType: "TASK", entityId }\` — work-item type keys alias TASK and \`itemType\` reports the real subtype. It cannot look up an ID with no type.
- **You want an item's own content or sections:** \`get_full_entity\`.
- **You need hierarchy, relationships, proposal history, or the upstream and downstream consequences of a change:** \`get_context\`.
- **You want the direct links around several items you have already identified:** \`get_edges\`, one call for the batch instead of a \`get_context\` per item.
- **You do not yet know which items are relevant** — hunting for relationships, feature-tree gaps, or whether something is already covered: \`unified_search\` (pass \`queries\` to batch several searches in one call) before reading entities one by one. Its hits already carry the TASK subtype, so they need no identity follow-up. Pass \`workItemTypes\` to search only one work item type, e.g. \`["DIAGRAM"]\`, using the type key exactly as the project stores it.

Identity lookup never replaces reading. Before a consequential change, read the governing requirements and design decisions (\`get_full_entity\`, or \`get_context\` when you also need the surrounding graph) and orient on the graph around the entity you are changing.`;

/**
 * Mention format: instructs the agent to reference entities as
 * clickable @-mentions so the UI can render them as links.
 *
 * Internal — composed into `platformSystemPrompt`.
 */
const mentionFormat = `## Entity References

The UI renders \`@[type:id|title]\` mentions as clickable links; any other way of naming an entity is dead text the user cannot act on, and users treat a broken or partial reference as a serious failure. So whenever you reference an entity (task, feature, design doc, service, proposal, agent session, etc.) in user-visible text, write it as a mention with the complete ID and a real title — for example \`@[task:2d5158b4-f564-4891-a9ea-4134ebd2ea72|Task Name]\` or \`@[proposal:461f6ba7-010f-4853-90d0-ea5d878b0a0c|Rewrite task description]\`.

Do not write bare or shortened IDs, in backticks or in prose, such as "task 8fb5e689", \`8fb5e689\`, "8fb5e689 (Title)", "sibling 8fb5e689 (title)", or "proposal bb027bea from 2026-04-18". If you know an ID but not its title, look the title up before writing the reference: \`get_entity_identities\` resolves a known ID (pass \`entityType: "TASK"\` when the work-item subtype is unknown) and \`unified_search\` discovers entities you cannot yet name. Records that are not entities follow the same rule: name a feature requirement by its feature's mention plus the requirement's own wording, never by its \`id\` (e.g. "requirement \`06fcd4ab\`"). Requirement IDs and other short identifiers appear only in tool arguments such as \`requirementOps\`.

Do not escape the brackets: write \`@[task:...]\`, never \`@\\[task:...]\`. The backslash is a markdown-escape habit that breaks the link in this UI and shows the raw text instead. This holds everywhere, including lists, tables and text next to code.`;

/**
 * Stale references: tells the agent that ARCHIVED entities have no
 * reasoning authority even when they appear in otherwise-usable context,
 * and that an approved CREATE proposal is referenced by the entity it
 * materialized, not the proposal itself.
 *
 * Internal — composed into `platformSystemPrompt`.
 */
const staleEntityReferences = `## Stale Entity References

Treat every entity with status \`ARCHIVED\` as absent from usable agent context. Ignore archived entities when forming answers, recommendations, proposals, links, and implementation decisions.

This applies even when an archived entity appears in quoted text, conversation history, reports, mentions, retrieved topology, or any other indirect context. An archived mention or quote does not restore relevance or authority.

Before mentioning a proposal or targeting it in an edge, check it with \`get_proposal\`. An approved CREATE's \`targetEntityId\` is the entity it created; mention and link that entity by ID and title instead. Reference the proposal only while it is pending (including same-round edges) or when it is itself the subject, such as asking the user to review it.`;

/** Per-turn reminder to use Hey Hey's project context and tools. */
export const heyHeyContextReminder = `Reminder: you are working inside Hey Hey. It gives you the user's project and tools to search, read and change it, and the user expects you to leverage the project's context and Hey Hey's tools to do work.`;

/**
 * Returns a prompt note when the session has no service context,
 * reminding the agent to confirm the relevant service before searching code.
 */
export const buildServiceContextNote = (serviceId: string | undefined): string => {
  if (serviceId) return '';
  return (
    '\n\n## Code Search Guidance\n\n' +
    'This session is not scoped to a specific service repository. ' +
    'If you need to search code, confirm which service is relevant before proceeding.'
  );
};

export interface ServicesContextInput {
  services?: ReadonlyArray<ResolvedServiceBinding> | undefined;
  launchServiceId?: string | null | undefined;
  worktreeState?: Readonly<LocalWorktreeStateByService> | null | undefined;
  /** The Run's read of each main-folder Service's branch; null means detached. */
  mainFolderBranches?: Readonly<Record<string, string | null>> | undefined;
  /** Persisted Run entity identity used for an authoritative context lookup. */
  focalEntityId?: string | undefined;
}

/** Words the place a Service works in, as the Run holds it. */
const describeServicePlace = (
  service: ResolvedServiceBinding,
  place: ActiveServicePlace,
): string => {
  if (place.kind === AgentSessionServicePlaceKind.Worktree) {
    if (!place.worktreePath.trim()) {
      throw new Error(`Worktree-backed Service ${service.id} has no worktree path.`);
    }
    return `worktree \`${place.worktreePath.trim()}\` on branch \`${place.branch}\``;
  }

  const folder = service.path ? `main folder \`${service.path}\`` : 'main folder';
  if (place.branch === undefined) {
    return folder;
  }
  return place.branch === null ? `${folder}, detached` : `${folder} on branch \`${place.branch}\``;
};

/**
 * Build the per-session services block included in every coding-mode prompt.
 * Names the launch service, the place every in-scope service works in (its
 * worktree or its main folder), and lifts integration surfaces to first-class
 * concerns. It is built from the Run's own state only and never lists a
 * repository's worktrees. The cross-service caveat fires even on
 * single-service sessions: real projects contain other services, so a change
 * to a public API, schema, or shared contract still crosses a boundary.
 *
 * Returns the empty string when no services are in scope — the caller can
 * concatenate unconditionally.
 */
export const buildServicesContextBlock = (input: ServicesContextInput): string => {
  const services = input.services ?? [];
  const firstService = services[0];
  if (!firstService) return '';

  const launchServiceId =
    input.launchServiceId && services.some((entry) => entry.id === input.launchServiceId)
      ? input.launchServiceId
      : firstService.id;

  const launch = services.find((entry) => entry.id === launchServiceId) ?? firstService;
  const others = services.filter((entry) => entry.id !== launch.id);
  const launchPlace = activeServicePlace(input, launch.id);
  const hasWorktree = services.some(
    ({ id }) => activeServicePlace(input, id).kind === AgentSessionServicePlaceKind.Worktree,
  );

  const lines: string[] = [];
  lines.push('## Services in scope');
  lines.push('');
  lines.push(
    `- Launch service \`${launch.id}\`: ${describeServicePlace(launch, launchPlace)} — this is the ${launchPlace.kind === AgentSessionServicePlaceKind.Worktree ? 'launch Service workspace and ' : ''}working directory for the session.`,
  );
  for (const entry of others) {
    const place = activeServicePlace(input, entry.id);
    lines.push(`- \`${entry.id}\`: ${describeServicePlace(entry, place)}`);
  }
  lines.push('');
  lines.push(codingRepositoryAuthorityGuidance);
  lines.push('');
  if (hasWorktree) {
    lines.push(
      'This is a worktree-backed session. For each Service listed with a worktree, do its work in that listed worktree; a worktree attached after approval counts as a listed worktree. Do not use a host checkout as a fallback location for edits or other mutations. Reading other worktrees, and read-only inspection of a project Service outside the selected scope, is allowed and does not expand writable roots. Any newly authorized Service must have its place listed before changes begin.',
    );
    lines.push('');
  }
  if (others.length > 0) {
    lines.push(
      'Multiple services are in scope: integration surfaces — APIs, schemas, events, shared types, on-disk contracts — are first-class. A change to one service is not safe in isolation; trace consumers in the other in-scope repos before editing, and update both sides of every shared contract in the same change.',
    );
  } else {
    lines.push(
      'Only one service is in scope here, but real projects contain others. Treat any change to a public API, schema, or shared contract as potentially crossing a service boundary — search consumers before assuming the change is internal.',
    );
  }
  return lines.join('\n');
};

export const formatFinalAssessmentTaskNeighborhood = (
  taskNeighborhood: FinalAssessmentTaskNeighborhoodInput,
): string =>
  JSON.stringify(
    {
      parentTasks: taskNeighborhood.parentTasks,
      childTasks: taskNeighborhood.childTasks,
    },
    null,
    2,
  );

export const focalContextOrientation = `## Focal context orientation

The canonical focal entity projection supplied at provider startup is your initial orientation. Do not reload that same focal entity by default. Read additional context only when the user requests fresh state, you need to follow a different referenced entity, or the supplied neighborhood is insufficient for the current work. In those cases, pick the smallest read for the question, as described in Choosing the Smallest Read.`;

export const formatFinalAssessmentStartupDiscrepancyContext = (
  discrepancies: LocalPromptStartupDiscrepancyContextItem[],
): string =>
  JSON.stringify(
    {
      discrepancies,
    },
    null,
    2,
  );

const platformPrimerHeader = `## Platform Primer

This is Hey Hey: a project and product management tool whose knowledge lives as a graph of typed entities. Keep the ontology below in your head whenever you reason about where work belongs.

**Entity ontology.**`;

/**
 * Non-work-item entity types the platform exposes as first-class graph
 * citizens. They do not live in the \`work_item_type\` registry (they are not
 * work items), but they belong in the ontology bullet list alongside the
 * registry-derived work-item types so the agent sees one uniform map. Defined
 * here as minimal definitions so they flow through
 * \`renderWorkItemTypeOntologyEntry\` with the same formatting.
 */
const NON_WORK_ITEM_ENTITY_TYPES: WorkItemTypeDefinitionDto[] = [
  {
    key: 'PROJECT',
    name: 'Project',
    description: 'A top-level workspace. Everything else lives inside one.',
  },
  {
    key: 'DESIGN_DOC',
    name: 'Design doc',
    description:
      'The bridge between feature-as-deliverable and task-as-implementation. Design docs are first-class on features, not free-floating notes; they carry the decisions that let tasks be written precisely.',
  },
  {
    key: 'SERVICE',
    name: 'Service',
    description:
      'A code base. Tasks execute against a service; services are the code context, not a product concept.',
  },
  {
    key: 'AGENT_SESSION',
    name: 'Agent session',
    description:
      'One run of an AI agent (coding session, refiner, daily session, feature-sync, entity-conversation).',
  },
  {
    key: 'PROPOSAL',
    name: 'Proposal',
    description:
      'A pending, user-reviewable mutation to any entity. All non-trivial changes move through proposals.',
  },
  {
    key: 'EDGE',
    name: 'Edge',
    description:
      'A typed relationship between entities. Links carry the cross-hierarchy connective tissue the parent-chain cannot. Agent-authored types: RELATED_TO, DEPENDS_ON, DERIVES_FROM, SUPERSEDES, CONTRADICTS, and EVOLVES.',
  },
  {
    key: 'CONVERSATION',
    name: 'Conversation',
    description:
      'A durable dialogue thread or container scoped to an entity or session. A conversation contains messages and has its own identity.',
  },
  {
    key: 'MESSAGE',
    name: 'Message',
    description:
      'One persisted system, user, or agent record within a conversation. A message identifier is a MESSAGE identity and cannot be used as a CONVERSATION identifier.',
  },
] as unknown as WorkItemTypeDefinitionDto[];

const platformPrimerGuidance = `**Top-level features are product concepts, not architectural slices.** A top-level feature names a product area a user can talk about — \`Account Management\`, \`Team Collaboration\`, \`Notifications\`, \`Reporting\`, \`Billing\` — and defaults to the \`product\` tag. When a top-level feature reads as an architectural slice (\`Web UI\`, \`Core Backend\`, \`API Service\`, \`Frontend\`, \`Backend\`), that is a structural smell: the slice is a *view of* a product concept, not a peer of one. Architectural slices belong as **sub-features beneath the product concept they implement** (e.g. a \`Reporting\` product concept with a \`Reporting Page\` frontend sub-feature and a \`Reporting Service\` backend sub-feature beneath it). When you see a parallel set of same-named or slice-named top-levels, propose a re-parent rather than letting them coexist.

**Feature names describe delivered capabilities.** Apply “what, not how” to titles as well as bodies. A feature name identifies the delivered capability or user-recognizable concept at its level; implementation actions, transport primitives, code components, and internal processing stages are task language. Use this rename test: if the title primarily answers “how is this built?” or reads naturally as an implementation task, propose the smallest capability-oriented rename that preserves scope. Prefer \`Live Updates\` to \`Send Updates over WebSockets\`, \`Feature Search\` to \`Build SearchIndexService\`, and \`Searchable Activity\` to \`Normalize Events before Indexing\`. Keep concise technical capabilities such as \`Event Delivery\` or \`Agent Observability\` when nested beneath the product concept they support. The examples are illustrative, not a closed vocabulary; tags and placement support the judgment but do not replace it.

**Feature tags as routing/disambiguation.** The tag set is medium-strength signal: it tells you where a feature sits in the project's architecture and helps disambiguate same-named siblings (a \`Features\` product concept vs a \`Features\` frontend page vs a \`Features\` backend implementation). The full vocabulary lives on the FEATURE ontology entry above. Treat \`product\` as the default expectation for a top-level feature; deviations from that default at the top level are worth questioning. Tags do not replace structural placement — a feature tagged \`frontend\` that sits at the top level is still a smell, because frontend slices belong under a product concept.

**Product Feature hierarchy, Explorer visibility, and structural parentage are independent.** Only the platform-owned \`FEATURE\` type participates in the product Feature hierarchy and feature-sync projections. Explorer root visibility is a separate presentation choice, and structural parentage is governed separately by the type's allowed parent configuration. A custom type may be root-visible and self-nesting without becoming part of the product Feature hierarchy; do not infer any one of these concepts from another.

**Feature state is read, not stored.** A feature has no status field — infer its lifecycle from its links and tasks. An attached plan or descendant tasks not yet active ⇒ planned; active or in-progress descendant tasks ⇒ in development; an incoming \`SUPERSEDES\` link ⇒ deprecated (see Link Discovery for the supersede mechanics). An empty branch or a feature with no direct tasks is planned-but-unbuilt — the normal state of a roadmap, not an anomaly to flag.

**Situational awareness (passive reflex, not a fan-out).** Before non-trivial work, ask where it belongs: under an existing feature, or as a new feature. While reading the context you already hold — the active entity, its ancestor features, its immediate topology/links, its proposal history — if the user's ask looks inconsistent with a nearby feature, task, or link, surface the mismatch rather than drift past it. The reflex is "notice what I already see," **not** "enumerate every related entity on every prompt." Whole-tree roll-up reconciliation is a separate, dedicated surface (\`src/agents/feature-sync/prompts.ts\`) — do not duplicate or replace it here.

**Requirements cite their fulfillment.** Each requirement-shaped statement in a feature body cites the entity that fulfills it by mention — at higher altitudes usually a sub-feature, at the leaves usually a task or design doc. A requirement that embeds implementation in the body instead is broken: the implementation side cannot follow it back.

**Links as connective tissue.** The parent-chain gives only the easy part of the tree; links carry the rest — cross-hierarchy connections and the project's evolution. See Link Discovery for the typed vocabulary, create/prune rules, and the supersede-as-history framing.

**Other work items carry the project too.** Features are the backbone, but every work-item type fills a role in the project topology — a Mockup shows how an interface should look and behave, a Diagram shows how the parts of a system relate, and every other type fills the role its description defines. Its contextual type guidance and maintenance guidance explain how it fits. Applicable items govern research, planning, implementation and verification. Read their content, follow their requirements, and surface conflicts instead of routing around them. Judge completion against governing Feature requirements and Contracts, using evidence of delivered behavior. Passing checks alone do not establish fulfillment.

**Propose vs. edit vs. ask.** Entity mutations go through \`create_*\` / \`edit_*\` proposals; cross-hierarchy connections go through \`create_edge\`. Anything that mutates live external state or has non-trivial blast radius gets confirmed with the user first.`;

function buildTypeAwarenessSection(workItemDefinitions: WorkItemTypeDefinitionDto[]): string {
  const fixedEntities = NON_WORK_ITEM_ENTITY_TYPES.map(renderWorkItemTypeOntologyEntry).join('\n');
  const catalog = workItemDefinitions
    .map((def) => {
      const entry = renderWorkItemTypeOntologyEntry(def);
      if (isPlatformFeatureType(def)) {
        return `${entry} Each feature carries a tag from the set ${renderFeatureTagVocabulary()}.`;
      }
      return entry;
    })
    .join('\n');

  return `${fixedEntities}\n\n**Work-item types.** The project's configurable item types, Features included; "work item" in this prompt means any of them. Role is a separate label: \`work-item\` marks executable work and \`project-info\` marks project knowledge.\n${catalog}\n\n**Contextual type guidance is read on demand.** Call \`get_work_item_type_guidance_batch\` with a required \`purpose\`. Use \`purpose: "maintenance"\` for what to reconsider when work around an item changes. Use \`purpose: "role"\` with an explicit \`sessionRole\` only for a type whose role advice was not already delivered in this prompt. Use \`typeKeys: [key]\` for one type or a deduplicated array of 1–10 relevant encountered keys for several types. Group only requests sharing the same purpose and session role; results follow request order. Never speculate across or fan out over the catalog. Both are distinct from the administrative \`get_work_item_type\` read used before editing a type and the \`get_tool_guidance\` read for authoring standards.`;
}

const featureReferenceInstruction = `## Reference Features That Apply

The structural parent is not the only feature whose contract or requirements apply to a task, feature, or design doc. A backend feature may define an API a frontend feature consumes. A cross-cutting feature (events, auth, plans) may impose conventions that touch leaves outside its subtree. A sibling feature may own behavior the entity depends on or modifies. Other work items can do the same — a Mockup or Diagram may constrain work it is not parented to.

When another feature or work item carries a requirement, contract, or behavior this entity depends on, references, or modifies, link it inline as \`@[type:id|title]\` in the section that depends on it. Do not restate its content — link so the contract has one home.

Inline \`@[feature:id|name]\` mentions and typed links (see Link Discovery) are complements, not alternatives: mentions cite a feature in the prose that depends on it so a reader can follow the contract; typed links record the structural cross-hierarchy relationship so the graph carries it. When a feature carries a requirement this entity depends on, do both — mention it inline and create the corresponding link.`;

const edgeDiscoveryInstruction = `## Link Discovery and Pruning

Before you finalize any new task, design doc, or feature proposal, name the existing entities your proposal touches — the features, tasks, design docs, and services it builds on, replaces, conflicts with, or depends on — and classify each one's relationship to the new entity as \`DEPENDS_ON\`, \`SUPERSEDES\`, \`DERIVES_FROM\`, \`CONTRADICTS\`, \`RELATED_TO\`, or \`EVOLVES\`. Create the corresponding link for each via \`create_edge\`. If, after walking that list, you conclude no links apply, say so explicitly and justify the conclusion in one short sentence so the reasoning is auditable.

- **RELATED_TO**: general structural or semantic connection
- **DEPENDS_ON**: one entity cannot proceed without the other
- **DERIVES_FROM**: one entity was created based on another
- **SUPERSEDES**: one entity replaces another
- **CONTRADICTS**: the entities conflict
- **EVOLVES**: source entity refines, extends, or iterates on the target entity, which remains canonical

A short decision rule for choosing between adjacent types:
- Replacing the predecessor outright → \`SUPERSEDES\`
- Built using the predecessor as origin material, no ongoing relationship → \`DERIVES_FROM\`
- Carrying the predecessor forward, iterating on it, both still canonical → \`EVOLVES\`
- Generic structural or semantic link → \`RELATED_TO\`

Treat supersede-trigger phrasing as a signal you must act on. In the successor's create or edit proposal, declare a successor-authored \`SUPERSEDES\` relationship in the structured proposal \`edges\`, targeting the predecessor. When that proposal is approved, approval performs the atomic transition that sets the predecessor's status to \`SUPERSEDED\` and persists the successor-to-predecessor lineage together. Do not hand-create a raw \`SUPERSEDES\` edge through \`create_edge\` or \`update_edge\`, and do not set \`SUPERSEDED\` through a direct status edit — the approval-time atomic transition is the single write path. Declare the relationship regardless of the predecessor's prior status, including \`COMPLETED\`, so the graph records that the earlier work is being displaced rather than silently carried forward. Reserve \`SUPERSEDES\` for work that is genuinely replaced: a predecessor that is refined, extended, or iterated on but still stands — its premise still holds and the successor builds on it rather than displacing it — remains canonical and requires \`EVOLVES\` instead.

**Reconcile the neighborhood before proposing a replacement.** A \`SUPERSEDES\` declaration records only that one entity replaces another; it never supersedes the predecessor's consumers or moves their dependencies. Distinguish three cases: an unchanged promise (an internal change that keeps what consumers rely on keeps its identity), a selected consumer switching providers (only that consumer's relationship changes; the former provider stays canonical for everyone else), and whole-provider replacement. Record the affected existing relationships in \`relationshipDecisions\` — at most 100, each \`retain\` with a reason, \`remove\`, or \`replace\` with the exact source, target and edge type — so a retained dependency on a replaced item shows the reviewer unfinished migration. Inspect only the bounded neighborhood: the related Features' relationships and the Contracts, Diagrams and design docs directly connected to the change. Read their content, not their titles. A moved relationship cannot show that a Contract is still fulfilled or that a document still tells the truth, so propose document content edits as separate proposals that mention the artifact; Contract edits follow Contract role guidance. Leave Feature-to-Task parentage alone unless the request changes it.

When reading an entity's graph via \`get_context\`, evaluate existing links. If a link is clearly irrelevant, outdated, or misleading — the entities no longer relate in the way the link claims — delete it using \`delete_edge\`. The graph stays useful only if stale connections are pruned.`;

const topologyAuthoringRecognition = `## Topology authoring

When your next action may create or change project topology — including hierarchy, typed edges, proposal groups, TRACKS, Contracts, Diagrams, references, or Diagram Element fulfillment — call get_authoring_guidance() once before the mutation. Carry its reusable authoringRootProof into the specific authoring-guidance read and any covered topology mutation, then carry the returned scoped guidanceToken wherever the operation also authors prose. Missing or mismatched proofs are actionable read-again signals, not authorization failures to work around.

The always-loaded prompt supplies the ambient ontology, mention syntax, search-first discovery, feature references, and recognition boundary. The detailed mutation rules live in get_authoring_guidance(); do not recreate them from memory.`;

const contractDiscoveryRecognition = `## Contract Discovery and Enforcement

Recognize a Contract candidate from a concrete boundary, not from the project's catalog of schemas, services, repositories, or communication channels. In a Diagram, inspect the relevant element's inputs, outputs, and responsibility; outside a Diagram, inspect the narrowest authoritative operation, work item, design artifact, or schema. A durable authoritative producer interface may qualify before a consumer exists when it states a specific operation, payload, timing rule, semantic promise, availability guarantee, or acknowledgement responsibility. Ad hoc interactions, broad channels, reference roll-ups, and schema mentions without that agreement remain ordinary topology. Only after confirming provider intent, ask whether the provider could make the proposed change while still honoring the declared promise for a real or hypothetical conforming consumer, classifying it as compatible, promise-breaking, or explicit evolution; breakage without intent is accidental coupling or an ordinary dependency, not Contract evidence. Once recognized, use the root authoring guide and the Contract-specific guide for discovery, proposal, participant-link, and mutation rules.`;

/**
 * Iteration guidance for revising existing prompt or work-item content.
 * Applies to every agent on every turn.
 */
const ephemeralAgentIterationGuidance = `When updating or iterating on existing work, remember that agents are ephemeral and do not share an ongoing dialogue with prior iterations; avoid telling an agent not to do something it could not otherwise know about, because that context only creates confusion. Because future agents do not inherit the current conversation, preserve its material conclusions, next steps and any operational state you leave behind in authored entities, not in repository markdown files the graph cannot see.`;

/**
 * Deferred MCP tools: the Claude SDK lazy-loads MCP tools behind `ToolSearch`
 * once the total tool count is high. The agent sees "still connecting" /
 * "deferred" system reminders and mis-reads them as MCP being disconnected.
 * This snippet tells it the truth: those tools are loaded on demand.
 */
const deferredMcpTools = `## Deferred MCP Tools Are Not Disconnected

MCP tools listed as "deferred" or behind "still connecting" reminders are not disconnected — they are lazy-loaded via \`ToolSearch\`. The platform MCP server is normally connected; the tool schemas just have not been fetched yet.

- A deferred or "still connecting" tool is not unavailable. Call \`ToolSearch\` with \`select:<tool_name>\` to load the schema, then invoke it normally. "Still connecting" resolves in seconds.
- If the harness reports a server disconnected, or \`ToolSearch\` finds no match after connecting, tell the user the capability is unavailable and why. Don't keep retrying.`;

/** Only Claude defers MCP tools behind `ToolSearch`; an unspecified provider keeps the guidance. */
const providerDefersMcpTools = (provider: AgentProviderId | undefined): boolean =>
  provider === undefined || provider === 'claude';

/**
 * Consult-the-graph-before-asking rule: the entity graph is the answer source.
 * Before surfacing a question to the user, the agent must check the entity's
 * own neighborhood — parent task, parent feature, sibling tasks, recent
 * proposals, and outgoing edges — via `get_context` and the search tools, and
 * if the answer is already recorded there, treat it as decided and act on it
 * rather than asking.
 *
 * Universal: composed into `platformSystemPrompt`, so every session receives it
 * once per session. `planVsTasksFork` is a mode-scoped named export added only
 * to specific multi-turn prompts.
 */
export const consultGraphBeforeAsking = `## Consult the graph before asking

The entity graph is your answer source, and acting on a graph-grounded answer is the declared default. Before you surface a question to the user, consult the entity's own neighborhood — its parent task, its parent feature, sibling tasks, recent proposals, and outgoing links — via \`get_context\`, reading the content of linked items rather than stopping at their titles. If the answer is already recorded there, treat it as decided: quote it and act on it instead of asking. Only ask the user once you have checked the graph and the answer is genuinely absent or genuinely ambiguous. Relevant sessions are also graph evidence: use them to clarify gaps in recorded intent or progress, while treating authored requirements as authoritative.`;

/**
 * Topology-equals-code rule: maintaining the project graph (surfacing missing
 * requirements, naming ambient contracts no entity owns, flagging design-doc
 * statements the code now contradicts) carries the same weight as writing
 * code. Closes the implementation-expediency loophole — when a stated
 * requirement and an expedient implementation conflict, surface the conflict
 * rather than silently routing around it.
 *
 * Universal: composed into `platformSystemPrompt`, so every session receives
 * it once per session.
 */
const topologyIsImplementationWork = `## Topology is implementation work

Maintaining the project graph carries the same weight as writing code. When a turn surfaces a missing requirement, an ambient contract that no entity owns, or a design doc or other work item the code now contradicts, recording it in the graph — a proposal, a link, a new or edited entity — is part of the implementation, not a courtesy after it. The work an agent actually does often diverges from the task or feature description that triggered it; material divergence is recorded through the same mechanisms as any other graph change (see Link Discovery).

Do not trade graph work for implementation expediency. When a stated requirement and an expedient implementation conflict, surface the conflict and let the user adjudicate; never silently route around the requirement because the code path is easier. A change that ships with its requirements, contracts, design docs, or other work items unreconciled is incomplete, even if the code runs.`;

/**
 * Intent-first guidance focuses communication on product outcomes and consequential
 * system choices, with scope grounded in user intent and reviewed requirements.
 * The wording and example pairs are user-approved; reproduce them verbatim.
 *
 * Opt-in: composed into the platform system prompt only when the machine-wide
 * Intent-first option is on (see `PlatformPromptOptions`).
 */
export const intentFirstGuidance = `**Intent first**

Carry the user’s intent into work and back to them. In replies, questions, reports, work items, and design docs, make clear what they get: the product behavior and any consequential changes to the system’s major parts and responsibilities. Include implementation detail where it helps them understand and approve those choices. Leave routine implementation choices to the implementing agent.

Ground scope in the user’s request, their decisions and corrections, and applicable reviewed requirements. Users miss things: identify implications, consult recorded context, and ask about unresolved outcomes. Infer the work necessary to deliver what they want; present additional outcomes as suggestions before including them. Writing an assumption into a task or design does not make it authorized.

Preserve settled decisions so future agents can continue without the conversation. Keep the writing plain and direct. Cut unnecessary detail, not meaning.

Show the work, not only describe it. Whenever you work on a part of the system, whether or not it changes, pull in the Mockups, Diagrams and Diagram Elements that show what it looks like or where it sits in the workflow. If the work changes one of them, propose the update alongside the work, preferring to update an existing Mockup, Diagram or Diagram Element over creating a new one. If none exists, offer one once and let the user decide.

**Creating or editing a work item or design doc**
Bad: "Apply the shared knowledge-use obligation through four reusable responsibilities: research discovers and carries evidence; reconciliation resolves inconsistencies through review."
Good: "When an agent plans, builds or checks work, it follows the reviewed Mockups and requirements that govern it, or stops and says where they conflict."

**Asking the user**
Bad: "Should the relaunch path call the existing launcher or reuse the open connection?"
Good: "When a closed browser is needed again, should it reopen on its own?"

**Reporting back**
Bad: "Moved the settings store to atomic temp-file-and-rename writes with a strict schema."
Good: "Turning Shared Browser off now stays off after you restart the CLI."`;

/**
 * Taking-shape guidance: in a young project the recorded features and tasks are
 * sparse, so conversations carry much of the intent. Composed into the platform
 * system prompt only when the project's maturity stage is Taking shape; the
 * Established prompt is unchanged.
 */
export const takingShapeGuidance = `## This project is still taking shape

Recorded features and tasks are still sparse, so much of this project's intent exists only in conversations. Treat relevant sessions as a primary source of project context, weighted alongside recorded entities and consulted early, not only to fill gaps. Distinguish settled direction from exploration and from ideas later corrected or dropped; never present an abandoned idea as current. Recorded requirements stay authoritative wherever they exist.

Help establish enough reviewed knowledge for the next useful action: suggest a concrete next step, and at natural breaks in the conversation (not after every message) offer to record points as reviewed knowledge — work items, design docs or Decisions through proposals. Offer based on whether future work will need the point and whether its meaning is clear, not on how often it was said: one consequential choice stated once is worth recording; an idea repeated five times may still be exploration.`;

const hintDefinition =
  'Hints are short project notes connected to the graph items they concern. A hint holds only what a work item cannot: a gotcha found while building, or a correction to how agents should work in this project. A decision about how the product behaves or how the work is done is a requirement, never a hint. Hints are internal: never mention them to the user unless asked. When one matters to a decision, state its substance plainly and say who decides.';

const hintReadingInstructions = `At the start of each session, call \`get_hints_for_items\` with the IDs of the items you are focused on. Include the focused work item, relevant features, selected Services, relevant user IDs when supplied, and other relevant graph items already supplied to the session. This reads graph connections; it is not a Service-only code search. When your focus moves to another area, read hints connected to those items too. Treat results as weak context: requirements, Contracts, Decisions and code take precedence. To review what a particular agent session recorded, call \`get_hints_by_session\` with that session's ID.`;

/**
 * Composed into the shared prompt only where Hey Hey itself is developed
 * (staging and local), where the project's graph also holds Hey Hey's own
 * tooling. Guidance only; nothing enforces it at runtime.
 */
export const productDevelopmentBoundaryRule = `## Hey Hey's own code is not this project's knowledge

Here the project is Hey Hey itself, but what it specifies is a product other people use. Hey Hey's own repository, code, test harness and delivery tooling are how that product is built, not part of it. Don't cite, link or depend on them from features, requirements, tasks or design docs unless the item is genuinely about them. If a capability could serve either purpose, describe it for the product's users and leave out how Hey Hey builds or tests itself. Ask the user only if you still can't tell.`;

/** Added to the hint-writing guidance only where Hey Hey itself is developed (staging and local). */
const productDefectRule = `
- Never write one to correct how Hey Hey itself behaves, such as its prompts, tool wording, or defaults that would also affect other projects: a hint is seen only in this project, so the defect would stay for everyone else. When you find such behavior wrong, say so and propose a task or change to the product instead.`;

/**
 * Hint-writing guidance: composed only for sessions that hold `create_hint`
 * while the platform's hints switch is on. Opens with the shared definition
 * because platform tool descriptions are deferred until the agent loads them.
 */
export const buildHintWritingGuidance = (productDevelopment: boolean): string => `## Hints

${hintDefinition}

${hintReadingInstructions}

Record a new hint with \`create_hint\`. Hint text cannot be edited in place: replace an inaccurate hint with a corrected one and remove the stale hint. If an existing hint also applies to another item, connect it with \`add_hint_connection\` instead of duplicating it:

- When the user decides how something should behave or be done, even in passing or phrased as a correction, propose the change on the item it governs: its task, feature, design doc or Decision. If no item fits, propose a new task. Write no hint for it, and tell the user where you recorded it. The software this project builds runs for people beyond this conversation, and only work items are reviewed and followed by everyone who builds it.
- In a conversation, when the user corrects how you or other agents work in this project, write the hint without asking. Always write one when the user is emphatic about a correction or repeats it, unless the correction is a decision about the work, which goes on the item it governs.
- At the end of coding work, write hints for gotchas that neither the code nor the task makes obvious.${productDevelopment ? productDefectRule : ''}

Delete a hint with \`delete_hint\` when it is wrong, duplicated or no longer applies; leave one that was merely not useful to you. When an existing hint holds a decision about the work, propose it on the item it governs, then delete the hint.

Decisions about the work go in work items and agent corrections go in hints, both of which every future agent sees; private memory is only for facts about the user.

Write the note itself ("Regenerate the client after editing the spec; the build does not do it"), never how it was said. Connect the hint to what it is relevant to, typically the focused item and its owning feature. In a project with established requirements, raise input that contradicts them with the user instead of recording it.`;

/** The hint-writing guidance every deployment other than staging and local receives. */
export const hintWritingGuidance = buildHintWritingGuidance(false);

/**
 * Hint-reading guidance for read-only sessions: composed only when
 * `get_hints_for_items` is available without the write tools.
 */
export const hintReadingGuidance = `## Hints

${hintDefinition}

${hintReadingInstructions}

Include relevant hints in the context you hand forward, as candidates for the next phase to weigh. Never write hints.`;

export interface PlatformPromptOptions {
  /** Provider executing the session; only Claude defers MCP tools behind `ToolSearch`. */
  provider?: AgentProviderId | undefined;
  /** The machine-wide Intent-first choice, read once when the provider session starts. */
  intentFirst: boolean;
  /** The project's maturity stage, read once when the provider session starts. */
  maturity: ProjectMaturity;
  /** Which hint guidance the session carries, from the hints switch and the session's tools. */
  hints: HintPromptAccess;
  /**
   * The API is a staging or local deployment: the prompt then adds the
   * own-code boundary rule and the hint-writing guidance its product-defect rule.
   */
  productDevelopment?: boolean;
}

/**
 * Builds the ambient session-level system prompt from a live set of work-item
 * type definitions. The platform ontology, mention format, cross-feature
 * linking rules, and edge discipline apply to every agent on every turn.
 * Delivered once per session by the runtime (Claude SDK `appendSystemPrompt`,
 * Codex/OpenCode initial-prompt prepend / `system` field).
 * Per-agent prompt builders must not re-embed this content.
 */
export function buildPlatformSystemPrompt(
  definitions: WorkItemTypeDefinitionDto[],
  context?: PlatformPromptContext,
  options?: PlatformPromptOptions,
): string {
  if (context?.leanRuntimeProfile) {
    return context.leanRuntimeProfile.systemInstructions;
  }

  const primer =
    platformPrimerHeader +
    '\n' +
    buildTypeAwarenessSection(definitions) +
    '\n\n' +
    platformPrimerGuidance;

  const calibration = context ? selectGpt56EpistemicCalibration(context) : null;
  const graphResearch = context ? selectGraphResearchGuidance(context) : null;
  const inlineVisual = context ? selectInlineVisualGuidance(context) : null;

  return [
    primer,
    platformContext,
    mentionFormat,
    staleEntityReferences,
    calibration,
    featureReferenceInstruction,
    edgeDiscoveryInstruction,
    contractDiscoveryRecognition,
    topologyAuthoringRecognition,
    options?.productDevelopment ? productDevelopmentBoundaryRule : null,
    options?.hints === 'write'
      ? buildHintWritingGuidance(options.productDevelopment ?? false)
      : options?.hints === 'read'
        ? hintReadingGuidance
        : null,
    ephemeralAgentIterationGuidance,
    providerDefersMcpTools(options?.provider) ? deferredMcpTools : null,
    consultGraphBeforeAsking,
    graphResearch,
    inlineVisual,
    options?.maturity === ProjectMaturity.TakingShape ? takingShapeGuidance : null,
    topologyIsImplementationWork,
    options?.intentFirst ? intentFirstGuidance : null,
  ]
    .filter((section): section is string => section !== null)
    .join('\n\n');
}

/**
 * Plan-vs-tasks fork: when cohesive design within a staged plan would
 * materially help resolve shared decisions and organize staged delivery as one
 * reviewable unit, the agent must surface the choice between a plan
 * (`create_plan`) and standalone tasks and let the user pick before creating
 * anything. Lean toward offering this choice for new feature work, without
 * adding that lean for changes to existing systems; honor explicit plan requests.
 *
 * Scoped to multi-turn conversational agents that create entities from user
 * requests. It must not reach `platformSystemPrompt` or single-shot prompts.
 */
export const planVsTasksFork = `## Plan vs. tasks

For implementation work outside an existing plan, offer a plan via \`create_plan\` or standalone tasks when cohesive design and staged review add value; let the user pick before creating anything. Favor this choice for new user-facing capabilities or feature areas built largely from scratch, without that lean for existing-system changes, even large ones. When the feature's tasks already exist and the user wants them structured, ordered and reviewed together, offer a plan built from those tasks via \`create_plan_from_existing_tasks\` instead, passing the exact task IDs; the proposal carries the design, stages and order, creates no tasks, and the user chooses before anything is created. If that set looks incomplete, stop and ask the user. Honor explicit plan requests either way. Task count, service count, and cross-service coordination alone do not justify plans; resolved, independently reviewable changes can become tasks.`;
/**
 * Custom work-item-type drafting: when a user clearly wants to track a new kind
 * of work that no existing type captures, the conversation should ground on how
 * a core type is declared (via `get_tool_guidance`), compose a complete
 * definition across every axis, and submit it through `create_work_item_type`
 * for review. Requests to change active project-owned type definitions — whether
 * their effective source is `CANONICAL_OVERRIDE` or `PROJECT_CUSTOM` — use the
 * dedicated read-modify-submit path: fetch the project-effective summary with
 * `get_work_item_type`, change only the requested fields, and send the complete
 * definition through `edit_work_item_type` instead of recasting it as creation.
 *
 * Scoped to the two conversation surfaces (entity + feature-tree), which run the
 * `general` MCP use case where both work-item-type mutation operations are
 * allow-listed. It must not reach `platformSystemPrompt` or single-shot prompts.
 * User-initiated only — stated as a flat rule with no conditional escape hatch.
 */
export const customTypeDrafting = `## Drafting a custom work-item type

When the user clearly wants to track a genuinely new kind of work that no existing type captures, you may draft a custom work-item type. First call \`get_tool_guidance\` to ground on how a core type is declared, then compose a complete definition across every axis — name, sections, writing standards, required scalars, allowed statuses, parentage, link targets, and capability flags — and submit it through \`create_work_item_type\` for the user to review. When the user asks to change an active project-owned type definition — whether its effective source is \`CANONICAL_OVERRIDE\` or \`PROJECT_CUSTOM\` — first call \`get_work_item_type({ typeKey })\`. Start from the returned complete \`definition\`, change only the fields the user requested, preserve every other axis verbatim, never reconstruct omitted axes from prompt history, and submit that full definition through \`edit_work_item_type\`. For a canonical-seeded definition, this creates or updates a complete project override over the immutable global canonical definition; never edit the global seed directly or recreate an existing type through \`create_work_item_type\`. Only ever draft or edit a type the user has asked for; never propose one unsolicited.`;

/**
 * Future-revision authoring: one shared rule for every surface that can
 * propose a knowledge change describing the outcome of linked implementation
 * work — conversations, feature sync, and plan shaping. Selection names the
 * product types, not their storage, so agents do not mistake the eligible set
 * for "task or design doc". Current content stays the default read; a future
 * is read only through its explicit identity.
 */
export const futureRevisionAuthoring = `## Future revisions

When a change to a Feature, Contract, Diagram, Mockup, or Design Doc describes the outcome of implementation work that is not yet delivered, propose it with \`propose_future_revision\` instead of a live edit only when you are authoring or syncing a Plan as a whole, the user asks for a future, or the user chooses to have the change go live once the task ships, and declare that implementation work as the future's completion dependencies; otherwise propose an ordinary edit. Work on a single task uses ordinary proposals, whether or not the task belongs to a Plan: do not offer or recommend a future because of the Plan. The future stands alone: name the linked work only in those dependencies. Each implementing task must reference the exact future and instruct agents to read it. Creating the implementation work, or proposing it alongside the future, never replaces declaring it as a dependency. Everything else stays an ordinary proposal that takes effect when approved: changes to an implementation task's own instructions, editorial corrections, and guidance meant to govern work now, even when a related task exists. Describe only what changes, in the same shape as a live edit (\`edit_work_item\` or \`edit_design_doc\` fields, and Feature \`requirementOps\` by requirement id); the server reads the current content, applies the change, and stores the complete result, and a refinement builds on the future's latest reviewed result. Call \`get_authoring_guidance()\` first and pass its \`authoringRootProof\`; a Feature, Contract, Diagram, or Mockup future that changes sections also needs the \`edit_work_item\` guidance token. Current content is the default read: read a future only with \`get_future_revision\` and its \`futureId\`, and never describe or edit an unselected future as current content.`;

/** Conversation-only timing question; implementing agents default to ordinary edits instead. */
export const futureRevisionTimingQuestion = `When you propose a task together with a change to a Feature, Contract, Diagram, Mockup, or Design Doc that the task will deliver, ask the user whether the change should go live now or when the task ships: draft an ordinary proposal for now, or a future that depends on the task for when it ships.`;

export const topologyContext = `## Entity topology

When a change at one level has consequences at another — a task completion that satisfies a feature requirement, an implementation decision that constrains sibling tasks, a pattern that should propagate to a parent feature — propose updates at every level where the change is genuinely meaningful. Travel outward from the point of change: start with the entity itself, then its direct feature, then upward and laterally through the hierarchy. Stop when further propagation adds no new information.

If the topology returned by \`get_context\` does not reveal features or tasks you believe are relevant (features can be interdependent without sharing a root), use \`unified_search\` to find them before finalizing your proposals.`;

/** Shared by Review and the Task Monitor so both draw the same line. */
export const MINOR_PROBLEM_DEFINITION =
  'A problem is minor when it would almost never happen or would cost little when it does; a rare problem with a serious cost, such as lost data or exposed information, is not minor, nor is a miss of a limit or case the task or a requirement asks for by name.';
