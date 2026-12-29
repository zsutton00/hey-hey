import { z } from "zod";
import {
  AgentSessionServicePlaceKind,
  EntityType,
  TargetEntityType,
} from "../../api";
import {
  PROJECT_COLLECTION_KINDS,
  VISUAL_PREVIEW_KINDS,
} from "../PreviewHostContext";
import { OPEN_ITEM_ENTITY_TYPES } from "../../types/openItems";

const scope = {
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
};
const discuss = z
  .object({
    type: z.literal("discuss"),
    ...scope,
    entityId: z.string().min(1),
    entityType: z.union([
      z.nativeEnum(EntityType),
      z.nativeEnum(TargetEntityType),
    ]),
    entityTitle: z.string().optional(),
    initialValue: z.string().optional(),
    /** Message sent automatically ahead of the user's own text, shown read-only. */
    contextPreview: z.string().optional(),
    /** The uncertainty card to remember the started session on. */
    uncertaintyCard: z
      .object({
        conversationId: z.string().min(1),
        suggestionId: z.string().min(1),
        sourceMessageId: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    /** The approved proposal the conversation is started from, which then links to it. */
    sourceProposalId: z.string().min(1).optional(),
  })
  .strict();
const reviewFinding = z
  .object({
    type: z.literal("reviewFinding"),
    ...scope,
    reportId: z.string().min(1),
    reportTitle: z.string().min(1),
    /** The session that saved the report. */
    agentSessionId: z.string().min(1),
    findingPosition: z.number().int().positive(),
    /** The whole finding, as shown and as sent. */
    findingMarkdown: z.string().min(1),
  })
  .strict();
const triage = z.object({ type: z.literal("triage"), ...scope }).strict();
/** The form refilled from an earlier request: same machine, place and instructions. */
const commitRetry = z
  .object({
    /** The request being retried, so each retry is its own dialog. */
    requestId: z.string().min(1),
    machineId: z.string().min(1).nullable(),
    serviceId: z.string().min(1),
    serviceName: z.string(),
    place: z
      .object({
        kind: z.nativeEnum(AgentSessionServicePlaceKind),
        branch: z.string().nullable(),
        worktreePath: z.string().optional(),
      })
      .strict(),
    instructions: z.string().optional(),
  })
  .strict();
/**
 * Commit changes: the form, one request's results (`requestId`, which wins),
 * or a retry.
 */
const commit = z
  .object({
    type: z.literal("commit"),
    ...scope,
    requestId: z.string().min(1).optional(),
    retry: commitRetry.optional(),
  })
  .strict();
const preview = z
  .object({
    type: z.literal("preview"),
    ...scope,
    target: z.union([
      z
        .object({
          entityType: z.literal("task"),
          entityId: z.string().min(1),
          presentation: z.literal("content"),
          visual: z.enum(VISUAL_PREVIEW_KINDS),
          title: z.string(),
        })
        .strict(),
      z
        .object({
          entityType: z.enum(OPEN_ITEM_ENTITY_TYPES),
          entityId: z.string().min(1),
          diagramElementIds: z.array(z.string().min(1)).optional(),
        })
        .strict(),
      z
        .object({
          kind: z.literal("project_collection"),
          collection: z.enum(PROJECT_COLLECTION_KINDS),
        })
        .strict(),
    ]),
  })
  .strict();
const schema = z.discriminatedUnion("type", [
  discuss,
  reviewFinding,
  triage,
  commit,
  preview,
]);
export type PersistentModalRequest = z.infer<typeof schema>;
export type DiscussOpeningRequest = z.infer<typeof discuss>;
export type ReviewFindingOpeningRequest = z.infer<typeof reviewFinding>;
export type CommitOpeningRequest = z.infer<typeof commit>;

/** Inspect descriptors before parsing: accessors must never execute at this boundary. */
export function isPlainOpeningData(
  value: unknown,
  ancestors = new Set<object>(),
): boolean {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "boolean"
  )
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || ancestors.has(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (
    Array.isArray(value)
      ? prototype !== Array.prototype
      : prototype !== Object.prototype && prototype !== null
  )
    return false;
  ancestors.add(value);
  const valid = Reflect.ownKeys(value).every((key) => {
    if (
      typeof key !== "string" ||
      key === "__proto__" ||
      key === "current" ||
      key === "$$typeof"
    )
      return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return (
      !!descriptor &&
      "value" in descriptor &&
      isPlainOpeningData(descriptor.value, ancestors)
    );
  });
  ancestors.delete(value);
  return valid;
}
export function copyPersistentModalRequest(
  value: unknown,
): PersistentModalRequest | null {
  if (!isPlainOpeningData(value)) return null;
  const parsed = schema.safeParse(value);
  // Zod constructs fresh objects and arrays; no caller-owned reference is retained.
  return parsed.success ? parsed.data : null;
}
export function persistentModalIdentity(
  request: PersistentModalRequest,
): string {
  const prefix = `${request.organizationId}:${request.projectId}:${request.type}`;
  switch (request.type) {
    case "discuss":
      return [
        prefix,
        request.entityType,
        request.entityId,
        ...(request.uncertaintyCard
          ? [request.uncertaintyCard.suggestionId]
          : []),
        ...(request.sourceProposalId
          ? [`proposal:${request.sourceProposalId}`]
          : []),
      ].join(":");
    case "reviewFinding":
      return `${prefix}:${request.reportId}:${request.findingPosition}`;
    case "triage":
      return prefix;
    case "commit":
      if (request.requestId) {
        return `${prefix}:request:${request.requestId}`;
      }
      return request.retry
        ? `${prefix}:retry:${request.retry.requestId}`
        : `${prefix}:form`;
    case "preview": {
      if ("kind" in request.target) {
        return `${prefix}:collection:${request.target.collection}`;
      }
      if ("presentation" in request.target) {
        return `${prefix}:content:${request.target.visual}:${request.target.entityId}`;
      }
      const { entityType, entityId, diagramElementIds } = request.target;
      const identity = `${prefix}:${entityType}:${entityId}`;
      // A different highlight is a different view of the same Diagram.
      return diagramElementIds?.length
        ? `${identity}:${[...diagramElementIds].sort().join(",")}`
        : identity;
    }
  }
}
