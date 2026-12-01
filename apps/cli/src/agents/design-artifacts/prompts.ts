/**
 * Prompt wording shared by every agent that finds or drafts Mockups and
 * Diagrams: Feature Sync, the plan-time visual designer and the Design agent.
 * Each constant is composed verbatim into those prompts, so the rules cannot
 * drift between them. Type-specific rules (Diagram levels, element roles,
 * Mockup authoring) come from type guidance at run time, never from here.
 */

/** Reads type-owned maintenance advice for the artifact types already found. */
export const maintenanceGuidanceRead = `call \`get_work_item_type_guidance_batch\` with \`purpose: "maintenance"\` and \`typeKeys: [key]\` for one encountered artifact type or a deduplicated array of 1–10 relevant encountered keys for several types. Read advice once per encountered type; group only requests sharing the same purpose, and consume results in request order. Do not load the whole type catalog.`;

/** Finds the Mockups and Diagrams that govern the focal item and the Features visited. */
export const governingVisualDiscovery = `For the focal task and each visited Feature, inspect relatedEntities for Mockups, Diagrams, and Diagram Elements; run one bounded unified_search on each visited Feature's name to find owned Mockups and Diagrams, identified by taskType metadata. Offer a review choice when planned work changes a screen, state, flow, element, or responsibility an artifact depicts; proof of staleness is not required. Keep changes behind selected choices and approved proposals, preserving artifact and Diagram Element identities, canonical references, task traceability, and historical or exploratory intent.`;

export const visualTerminology = `Use strict visual terminology: a graph-shaped visual is a persistent Diagram
proposal with type DIAGRAM; use Diagram elements and relationships for its
content, using canonical type DIAGRAM_ELEMENT for each element. Diagram
references describe knowledge and never imply runtime execution.`;

/** Identity-preserving updates and element locality; follows a sentence on reuse. */
export const visualIdentityRules = `When an existing persistent artifact or element needs
to change, propose an UPDATE that targets its existing identity. This is
distinct from refining a pending proposal under the lifecycle below. Create a
new visual only when reuse or an identity-preserving update is not suitable.
Diagram Elements remain local placements within their Diagram; local role,
label, position, and presentation do not create a shared element identity, and
an optional canonical reference identifies only the represented entity.`;

export const visualTypeGuidanceAndLinks = `Choose Diagram kind, level, element roles, canonical references, and element
links as the DIAGRAM type guidance from \`get_tool_guidance\` teaches. Mockups
and Diagrams proposed earlier in this round are link candidates: link the
Diagram Element they explain to their proposal ID instead of waiting for
approval or using a proposal group. When a refinement revises one of those
visuals through a new proposal, link to the new proposal ID; links to the
previous proposal are not carried forward.`;

export const followTheUsersWords = `- Follow the user's words. They may dislike one visual, want none of them, or
  want to go a different way, including for visuals they already approved.
  Redraw, drop, replace, reorder or add any visual when what they said calls
  for it, and change only what it calls for: "change this one" changes only
  the visual under review. No visual is mandatory, so the set may end empty.
  Never propose a visual the user declined again.`;

/** How to redraw a visual by its proposal status; callers finish the sentence. */
export const visualRedrawRule = `- To redraw a visual that is still DRAFT, update its proposal in place. To
  redraw one that was REJECTED, or to change an APPROVED one, create a new
  proposal (an UPDATE of the existing Mockup or Diagram when it was approved)`;

/** Platform tools an agent needs to draft and revise Mockup and Diagram proposals. */
export const VISUAL_DRAFTING_ALLOWED_TOOLS: readonly string[] = [
  'get_authoring_guidance',
  'create_work_item',
  'edit_work_item',
  'get_proposal',
  'update_proposal',
  'delete_proposal',
  'get_future_revision',
];
