import { z } from 'zod';
import type { ServerLogger } from '../../server/logger';

import { extractOrganizationIdFromToken } from '../../auth/index';
import {
  AgentEdgeCategory,
  AgentEdgeDirection,
  AgentEdgeEndpointEntityType,
  AuthorableAgentEdgeType,
  DiagramElementRoleDefinitionNotationEnum,
  DiagramReferenceTargetRuleEntityTypeEnum,
  EntityType,
  ReportType,
  WorkItemIconKey,
  WorkItemColorKey,
  WorkItemTypeEffectiveSource,
  WorkItemTypeGraphAction,
  WorkItemTypeGraphEndpointRole,
  WorkItemTypeGraphReadExpansionDeduplicateByEnum,
  WorkItemTypeGraphReadExpansionHopDirectionEnum,
  WorkItemTypeGraphReadExpansionHopRelationshipTypeEnum,
  WorkItemTypeGraphReadExpansionProjectionKindEnum,
  WorkItemTypeGraphReadExpansionSeedEnum,
  WorkItemTypeLifecycleStatus,
  WorkItemTypeRole,
  WorkItemTypeScalarField,
  WorkItemTypeSectionDefinitionKindEnum,
  WorkStatus,
  WorkItemConfigKind,
  TaskMonitorLaunchMethod,
  TaskMonitorLaunchProvider,
  TaskMonitorReasoningEffort,
  WorkItemTypeMonitorFixedAgentMode,
  WorkItemTypeMonitorSetupSettingKey,
  WorkItemTypeMonitorItemSourceExpansionEnum,
  WorkItemTypeMonitorKindDisplayNodeContentEnum,
  WorkItemTypeMonitorNodeVerdict,
  WorkItemTypeMonitorVerdictMeaning,
} from '../../shared/api/index';
import { Configuration, WorkItemTypesApi } from '../../shared/api/index';
import { toOpenApiProjectId } from '../../shared/api/identifierAdapters';
import type {
  WorkItemTypeSessionRoleGuidance,
  WorkItemTypeCapabilities,
  DiagramElementPolicy,
  DiagramElementRoleDefinition,
  DiagramReferenceTargetRule,
  WorkItemTypeDefinitionDto,
  WorkItemTypeEdgeTarget,
  WorkItemTypeGraphCapability,
  WorkItemTypeGraphDirectionRule,
  WorkItemTypeGraphEndpointRule,
  WorkItemTypeGraphLayoutDeclaration,
  WorkItemTypeGraphLayoutPreferenceDeclaration,
  WorkItemTypeGraphReadExpansion,
  WorkItemTypeGraphReadExpansionEndpoint,
  WorkItemTypeGraphReadExpansionHop,
  WorkItemTypeGraphRelationshipDeclaration,
  WorkItemTypeGraphSearchableMetaLinkTarget,
  WorkItemTypeSectionDefinition,
  WorkItemTypeSummaryDto,
  WorkItemTypeTracking,
  WorkItemTypeWritingStandards,
  WorkItemTypeMonitorKind,
  WorkItemTypeMonitorKindDonePolicy,
  WorkItemTypeMonitorKindStartPolicy,
  WorkItemTypeMonitorKindSupervisionPolicy,
  WorkItemTypeMonitorSetupSetting,
  WorkItemTypeMonitorItemSource,
  WorkItemTypeMonitorKindDisplay,
  WorkItemTypeMonitorResultReport,
  WorkItemTypeMonitorVerdict,
} from '../../shared/api/index';

type ContractValue<T extends object, K extends keyof T> =
  T extends Required<Pick<T, K>> ? T[K] : T[K] | undefined;

// Zod 3 includes `undefined` in optional object inputs while
// `exactOptionalPropertyTypes` keeps generated DTO outputs omission-based.
// Preserve those input semantics without weakening the generated output type.
type ZodInputFor<T> = T extends readonly (infer Item)[]
  ? ZodInputFor<Item>[]
  : T extends object
    ? { [K in keyof T]?: ZodInputFor<T[K]> | undefined }
    : T;

type ZodShapeFor<T extends object> = {
  [K in keyof T]-?: z.ZodType<ContractValue<T, K>, z.ZodTypeDef, ZodInputFor<ContractValue<T, K>>>;
};

/**
 * Resolves the API base URL the same way the rotate command does: the bare
 * origin from `HEYHEY_API_URL` (default production) with the `/api/v1` suffix
 * the generated client paths are written against.
 */
const resolveApiBaseUrl = (): string => {
  const configured = process.env['HEYHEY_API_URL']?.trim();
  const raw = configured && configured.length > 0 ? configured : 'https://heyhey.dev';
  return raw.endsWith('/api/v1') ? raw : `${raw.replace(/\/$/u, '')}/api/v1`;
};

const htmlCssDimensionsShape = {
  width: z.number().int().min(1),
  height: z.number().int().min(1),
};
const htmlCssDimensionsSchema = z.object(htmlCssDimensionsShape).strict();

const htmlCssSizeBreakpointShape = {
  minContainerWidth: z.number().int().min(0),
  inline: htmlCssDimensionsSchema,
  page: htmlCssDimensionsSchema,
};
const htmlCssSizeBreakpointSchema = z.object(htmlCssSizeBreakpointShape).strict();

const htmlCssSizeProfileShape = {
  key: z.string().min(1),
  label: z.string().min(1),
  breakpoints: z.array(htmlCssSizeBreakpointSchema).min(1),
};
const htmlCssSizeProfileSchema = z.object(htmlCssSizeProfileShape).strict();

const diagramElementRoleDefinitionShape = {
  key: z.string(),
  label: z.string().min(1),
  notation: z.nativeEnum(DiagramElementRoleDefinitionNotationEnum),
} satisfies ZodShapeFor<DiagramElementRoleDefinition>;
const diagramElementRoleDefinitionSchema = z.object(diagramElementRoleDefinitionShape).strict();

const diagramReferenceTargetRuleShape = {
  entityType: z.nativeEnum(DiagramReferenceTargetRuleEntityTypeEnum),
  workItemTypeKeys: z.array(z.string()).optional(),
} satisfies ZodShapeFor<DiagramReferenceTargetRule>;
const diagramReferenceTargetRuleSchema = z
  .object(diagramReferenceTargetRuleShape)
  .strict()
  .transform(
    (value): DiagramReferenceTargetRule => ({
      entityType: value.entityType,
      ...(value.workItemTypeKeys !== undefined ? { workItemTypeKeys: value.workItemTypeKeys } : {}),
    }),
  );

const diagramElementPolicyShape = {
  roles: z.array(diagramElementRoleDefinitionSchema).min(1),
  referenceTargets: z.array(diagramReferenceTargetRuleSchema),
} satisfies ZodShapeFor<DiagramElementPolicy>;
const diagramElementPolicySchema = z.object(diagramElementPolicyShape).strict();

/** One content section of a work-item type, with its per-section writing standard. */
const sectionShape = {
  key: z.string(),
  label: z.string(),
  writingStandard: z.string().nullable().optional(),
  kind: z.nativeEnum(WorkItemTypeSectionDefinitionKindEnum).optional(),
  schemaRef: z.string().nullable().optional(),
  required: z.boolean().optional(),
  sizeProfiles: z.array(htmlCssSizeProfileSchema).min(1).optional(),
  defaultSizeKey: z.string().min(1).optional(),
  // Validate registry-only Diagram policy without projecting it into startup prompt content.
  diagramElementPolicy: diagramElementPolicySchema.optional(),
} satisfies ZodShapeFor<WorkItemTypeSectionDefinition>;
const sectionSchema = z
  .object(sectionShape)
  .strict()
  .transform(
    (value): WorkItemTypeSectionDefinition => ({
      key: value.key,
      label: value.label,
      ...(value.writingStandard !== undefined ? { writingStandard: value.writingStandard } : {}),
      ...(value.kind !== undefined ? { kind: value.kind } : {}),
      ...(value.schemaRef !== undefined ? { schemaRef: value.schemaRef } : {}),
      ...(value.required !== undefined ? { required: value.required } : {}),
    }),
  );

/** A typed edge an item of this type may originate, and the type keys it may target. */
const edgeTargetShape = {
  edgeType: z.nativeEnum(AuthorableAgentEdgeType),
  targetTypeKeys: z.array(z.string()),
} satisfies ZodShapeFor<WorkItemTypeEdgeTarget>;
const edgeTargetSchema = z.object(edgeTargetShape).strict();

/** Type-level authoring prose, split by create / edit authoring mode. */
const writingStandardsShape = {
  create: z.string(),
  edit: z.string(),
} satisfies ZodShapeFor<WorkItemTypeWritingStandards>;
const writingStandardsSchema = z.object(writingStandardsShape).strict();

/** Inbound TRACKS authorization owned by the target work-item type. */
const trackingShape = {
  allowedSourceEntityTypes: z.array(z.nativeEnum(EntityType)),
  allowedSourceTaskTypes: z.array(z.string()),
} satisfies ZodShapeFor<WorkItemTypeTracking>;
const trackingSchema = z.object(trackingShape).strict();

const graphLayoutShape = {
  sectionKey: z.string(),
  schemaRef: z.string(),
} satisfies ZodShapeFor<WorkItemTypeGraphLayoutDeclaration>;
const graphLayoutSchema = z.object(graphLayoutShape).strict();

const graphLayoutPreferenceShape = {
  sectionKey: z.string(),
  schemaRef: z.string(),
} satisfies ZodShapeFor<WorkItemTypeGraphLayoutPreferenceDeclaration>;
const graphLayoutPreferenceSchema = z.object(graphLayoutPreferenceShape).strict();

const graphEndpointShape = {
  role: z.nativeEnum(WorkItemTypeGraphEndpointRole),
  entityTypes: z.array(z.nativeEnum(AgentEdgeEndpointEntityType)),
  workItemTypeKeys: z.array(z.string()).optional(),
} satisfies ZodShapeFor<WorkItemTypeGraphEndpointRule>;
const graphEndpointSchema = z
  .object(graphEndpointShape)
  .strict()
  .transform(
    (value): WorkItemTypeGraphEndpointRule => ({
      role: value.role,
      entityTypes: value.entityTypes,
      ...(value.workItemTypeKeys !== undefined ? { workItemTypeKeys: value.workItemTypeKeys } : {}),
    }),
  );

const graphDirectionShape = {
  required: z.boolean().optional(),
  allowedDirections: z.array(z.nativeEnum(AgentEdgeDirection)).optional(),
  predicateRequired: z.boolean().optional(),
} satisfies ZodShapeFor<WorkItemTypeGraphDirectionRule>;
const graphDirectionSchema = z
  .object(graphDirectionShape)
  .strict()
  .transform(
    (value): WorkItemTypeGraphDirectionRule => ({
      ...(value.required !== undefined ? { required: value.required } : {}),
      ...(value.allowedDirections !== undefined
        ? { allowedDirections: value.allowedDirections }
        : {}),
      ...(value.predicateRequired !== undefined
        ? { predicateRequired: value.predicateRequired }
        : {}),
    }),
  );

const graphRelationshipShape = {
  edgeType: z.nativeEnum(AuthorableAgentEdgeType),
  category: z.nativeEnum(AgentEdgeCategory),
  sourceEndpoint: graphEndpointSchema,
  targetEndpoint: graphEndpointSchema,
  direction: graphDirectionSchema.optional(),
  metadataSchemaRef: z.string().nullable().optional(),
} satisfies ZodShapeFor<WorkItemTypeGraphRelationshipDeclaration>;
const graphRelationshipSchema = z
  .object(graphRelationshipShape)
  .strict()
  .transform(
    (value): WorkItemTypeGraphRelationshipDeclaration => ({
      edgeType: value.edgeType,
      category: value.category,
      sourceEndpoint: value.sourceEndpoint,
      targetEndpoint: value.targetEndpoint,
      ...(value.direction !== undefined ? { direction: value.direction } : {}),
      ...(value.metadataSchemaRef !== undefined
        ? { metadataSchemaRef: value.metadataSchemaRef }
        : {}),
    }),
  );

const graphReadExpansionEndpointShape = {
  entityTypes: z.array(z.nativeEnum(AgentEdgeEndpointEntityType)).min(1),
  workItemTypeKeys: z.array(z.string()).optional(),
} satisfies ZodShapeFor<WorkItemTypeGraphReadExpansionEndpoint>;
const graphReadExpansionEndpointSchema = z
  .object(graphReadExpansionEndpointShape)
  .strict()
  .transform(
    (value): WorkItemTypeGraphReadExpansionEndpoint => ({
      entityTypes: value.entityTypes,
      ...(value.workItemTypeKeys !== undefined ? { workItemTypeKeys: value.workItemTypeKeys } : {}),
    }),
  );

const graphReadExpansionHopShape = {
  relationshipType: z.nativeEnum(WorkItemTypeGraphReadExpansionHopRelationshipTypeEnum),
  direction: z.nativeEnum(WorkItemTypeGraphReadExpansionHopDirectionEnum),
  target: graphReadExpansionEndpointSchema,
} satisfies ZodShapeFor<WorkItemTypeGraphReadExpansionHop>;
const graphReadExpansionHopSchema = z
  .object(graphReadExpansionHopShape)
  .strict()
  .transform(
    (value): WorkItemTypeGraphReadExpansionHop => ({
      relationshipType: value.relationshipType,
      direction: value.direction,
      target: value.target,
    }),
  );

const graphReadExpansionShape = {
  key: z.string().min(1),
  seed: z.nativeEnum(WorkItemTypeGraphReadExpansionSeedEnum),
  path: z.array(graphReadExpansionHopSchema).min(1).max(5),
  projectionKind: z.nativeEnum(WorkItemTypeGraphReadExpansionProjectionKindEnum),
  deduplicateBy: z.nativeEnum(WorkItemTypeGraphReadExpansionDeduplicateByEnum),
  excludeRoot: z.boolean().optional(),
  limit: z.number().int().min(1).max(500),
} satisfies ZodShapeFor<WorkItemTypeGraphReadExpansion>;
const graphReadExpansionSchema = z
  .object(graphReadExpansionShape)
  .strict()
  .transform(
    (value): WorkItemTypeGraphReadExpansion => ({
      key: value.key,
      seed: value.seed,
      path: value.path,
      projectionKind: value.projectionKind,
      deduplicateBy: value.deduplicateBy,
      ...(value.excludeRoot !== undefined ? { excludeRoot: value.excludeRoot } : {}),
      limit: value.limit,
    }),
  );

const graphSearchableMetaLinkTargetShape = {
  edgeType: z.nativeEnum(AuthorableAgentEdgeType),
  targetEntityTypes: z.array(z.nativeEnum(AgentEdgeEndpointEntityType)),
  targetWorkItemTypeKeys: z.array(z.string()).optional(),
} satisfies ZodShapeFor<WorkItemTypeGraphSearchableMetaLinkTarget>;
const graphSearchableMetaLinkTargetSchema = z
  .object(graphSearchableMetaLinkTargetShape)
  .strict()
  .transform(
    (value): WorkItemTypeGraphSearchableMetaLinkTarget => ({
      edgeType: value.edgeType,
      targetEntityTypes: value.targetEntityTypes,
      ...(value.targetWorkItemTypeKeys !== undefined
        ? { targetWorkItemTypeKeys: value.targetWorkItemTypeKeys }
        : {}),
    }),
  );

const graphCapabilityShape = {
  nodeChildType: z.string(),
  layout: graphLayoutSchema,
  layoutPreference: graphLayoutPreferenceSchema.optional(),
  // Same {sectionKey, schemaRef} declaration shape as layoutPreference.
  groups: graphLayoutPreferenceSchema.optional(),
  readableRelationships: z.array(graphRelationshipSchema),
  editableRelationships: z.array(graphRelationshipSchema),
  searchableMetaLinkTargets: z.array(graphSearchableMetaLinkTargetSchema).optional(),
  rendererKey: z.string(),
  editorKey: z.string(),
  supportedActions: z.array(z.nativeEnum(WorkItemTypeGraphAction)),
  readExpansions: z.array(graphReadExpansionSchema).optional(),
} satisfies ZodShapeFor<WorkItemTypeGraphCapability>;
const graphCapabilitySchema = z
  .object(graphCapabilityShape)
  .strict()
  .transform(
    (value): WorkItemTypeGraphCapability => ({
      nodeChildType: value.nodeChildType,
      layout: value.layout,
      ...(value.layoutPreference !== undefined ? { layoutPreference: value.layoutPreference } : {}),
      ...(value.groups !== undefined ? { groups: value.groups } : {}),
      readableRelationships: value.readableRelationships,
      editableRelationships: value.editableRelationships,
      ...(value.searchableMetaLinkTargets !== undefined
        ? { searchableMetaLinkTargets: value.searchableMetaLinkTargets }
        : {}),
      rendererKey: value.rendererKey,
      editorKey: value.editorKey,
      supportedActions: value.supportedActions,
      ...(value.readExpansions !== undefined ? { readExpansions: value.readExpansions } : {}),
    }),
  );

const monitorKindStartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('STATUS_TRANSITION'), status: z.nativeEnum(WorkStatus) }).strict(),
  z.object({ type: z.literal('NO_STATUS_CHANGE') }).strict(),
]) satisfies z.ZodType<WorkItemTypeMonitorKindStartPolicy>;
const monitorKindDoneSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ITEM_STATUS'), status: z.nativeEnum(WorkStatus) }).strict(),
  z.object({ type: z.literal('NORMALIZED_RESULT') }).strict(),
]) satisfies z.ZodType<WorkItemTypeMonitorKindDonePolicy>;
const monitorKindSupervisionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('COORDINATOR_REVIEW') }).strict(),
  z.object({ type: z.literal('DIRECT_ACCEPTANCE') }).strict(),
]) satisfies z.ZodType<WorkItemTypeMonitorKindSupervisionPolicy>;

const monitorSetupSettingShape = {
  setting: z.nativeEnum(WorkItemTypeMonitorSetupSettingKey),
  required: z.boolean(),
  default: z.string().min(1).optional(),
  allowedValues: z.array(z.string().min(1)).min(1).optional(),
} satisfies ZodShapeFor<WorkItemTypeMonitorSetupSetting>;
const monitorSetupSettingSchema = z
  .object(monitorSetupSettingShape)
  .strict()
  .transform(
    (value): WorkItemTypeMonitorSetupSetting => ({
      setting: value.setting,
      required: value.required,
      ...(value.default !== undefined ? { default: value.default } : {}),
      ...(value.allowedValues !== undefined ? { allowedValues: value.allowedValues } : {}),
    }),
  );

const monitorItemSourceShape = {
  expansion: z.nativeEnum(WorkItemTypeMonitorItemSourceExpansionEnum),
} satisfies ZodShapeFor<WorkItemTypeMonitorItemSource>;
const monitorItemSourceSchema = z.object(monitorItemSourceShape).strict();

const monitorVerdictShape = {
  verdict: z.nativeEnum(WorkItemTypeMonitorNodeVerdict),
  label: z.string().min(1),
  meaning: z.nativeEnum(WorkItemTypeMonitorVerdictMeaning),
  reportOutcome: z.string().min(1).optional(),
} satisfies ZodShapeFor<WorkItemTypeMonitorVerdict>;
const knownMonitorVerdicts: ReadonlySet<unknown> = new Set(
  Object.values(WorkItemTypeMonitorNodeVerdict),
);

/**
 * Drops monitor verdicts this CLI does not know, so a verdict a newer platform adds never makes
 * the whole type list unreadable. Each dropped entry is logged with its type, kind and value.
 */
function dropUnknownMonitorVerdicts(definition: unknown, logger?: Pick<ServerLogger, 'warn'>) {
  const parsed = unknownVerdictCarrier.safeParse(definition);
  const capabilities = parsed.success ? parsed.data.capabilities : undefined;
  if (!parsed.success || !capabilities?.monitorKinds) {
    return definition;
  }

  const typeKey = parsed.data.key;
  const monitorKinds = capabilities.monitorKinds.map((kind) => {
    if (!kind.display) {
      return kind;
    }
    const verdicts = kind.display.verdicts.filter((entry) => {
      const declared = z.object({ verdict: z.unknown() }).safeParse(entry);
      const verdict = declared.success ? declared.data.verdict : undefined;
      // An entry with no readable verdict is left for the strict parse to reject.
      if (!declared.success || knownMonitorVerdicts.has(verdict)) {
        return true;
      }
      logger?.warn('work_item_types.monitor_verdict.unknown_skipped', {
        typeKey,
        kindKey: kind.key,
        verdict: String(verdict),
      });
      return false;
    });
    return { ...kind, display: { ...kind.display, verdicts } };
  });
  return { ...parsed.data, capabilities: { ...capabilities, monitorKinds } };
}

/** Just enough shape to reach declared verdicts; everything else passes through unchanged. */
const unknownVerdictCarrier = z
  .object({
    key: z.unknown(),
    capabilities: z
      .object({
        monitorKinds: z
          .array(
            z
              .object({
                key: z.unknown(),
                display: z
                  .object({ verdicts: z.array(z.unknown()) })
                  .passthrough()
                  .optional(),
              })
              .passthrough(),
          )
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const monitorVerdictSchema = z
  .object(monitorVerdictShape)
  .strict()
  .transform(
    (value): WorkItemTypeMonitorVerdict => ({
      verdict: value.verdict,
      label: value.label,
      meaning: value.meaning,
      ...(value.reportOutcome !== undefined ? { reportOutcome: value.reportOutcome } : {}),
    }),
  );

const monitorResultReportShape = {
  reportType: z.nativeEnum(ReportType),
  label: z.string().min(1),
} satisfies ZodShapeFor<WorkItemTypeMonitorResultReport>;
const monitorResultReportSchema = z.object(monitorResultReportShape).strict();

const monitorKindDisplayShape = {
  itemName: z.string().min(1),
  itemPluralName: z.string().min(1),
  nodeContent: z.nativeEnum(WorkItemTypeMonitorKindDisplayNodeContentEnum),
  verdicts: z.array(monitorVerdictSchema),
  resultReport: monitorResultReportSchema.optional(),
} satisfies ZodShapeFor<WorkItemTypeMonitorKindDisplay>;
const monitorKindDisplaySchema = z
  .object(monitorKindDisplayShape)
  .strict()
  .transform(
    (value): WorkItemTypeMonitorKindDisplay => ({
      itemName: value.itemName,
      itemPluralName: value.itemPluralName,
      nodeContent: value.nodeContent,
      verdicts: value.verdicts,
      ...(value.resultReport !== undefined ? { resultReport: value.resultReport } : {}),
    }),
  );

const monitorKindShape = {
  key: z.string().min(1),
  allowedNodeTypes: z.array(z.string()).min(1),
  allowedNodeRoles: z.array(z.nativeEnum(WorkItemTypeRole)).min(1).optional(),
  allowedLaunchMethods: z.array(z.nativeEnum(TaskMonitorLaunchMethod)),
  fixedAgentMode: z.nativeEnum(WorkItemTypeMonitorFixedAgentMode).optional(),
  allowedRuntimeProviders: z.array(z.nativeEnum(TaskMonitorLaunchProvider)).min(1),
  allowedReasoningEfforts: z.array(z.nativeEnum(TaskMonitorReasoningEffort)).min(1),
  start: monitorKindStartSchema.optional(),
  done: monitorKindDoneSchema.optional(),
  supervision: monitorKindSupervisionSchema.optional(),
  allowAddingAfterStart: z.boolean().optional(),
  setupSettings: z.array(monitorSetupSettingSchema).optional(),
  itemSource: monitorItemSourceSchema.optional(),
  display: monitorKindDisplaySchema.optional(),
  acceptance: z
    .object({ type: z.enum(['COMPLETE_ITEM', 'NO_STATUS_CHANGE']) })
    .strict()
    .optional(),
} satisfies ZodShapeFor<WorkItemTypeMonitorKind>;
const monitorKindSchema = z
  .object(monitorKindShape)
  .strict()
  .transform(
    (value): WorkItemTypeMonitorKind => ({
      key: value.key,
      allowedNodeTypes: value.allowedNodeTypes,
      ...(value.allowedNodeRoles !== undefined ? { allowedNodeRoles: value.allowedNodeRoles } : {}),
      allowedLaunchMethods: value.allowedLaunchMethods,
      ...(value.fixedAgentMode === undefined ? {} : { fixedAgentMode: value.fixedAgentMode }),
      allowedRuntimeProviders: value.allowedRuntimeProviders,
      allowedReasoningEfforts: value.allowedReasoningEfforts,
      ...(value.acceptance !== undefined ? { acceptance: value.acceptance } : {}),
      ...(value.start !== undefined ? { start: value.start } : {}),
      ...(value.done !== undefined ? { done: value.done } : {}),
      ...(value.supervision !== undefined ? { supervision: value.supervision } : {}),
      ...(value.allowAddingAfterStart !== undefined
        ? { allowAddingAfterStart: value.allowAddingAfterStart }
        : {}),
      ...(value.setupSettings !== undefined ? { setupSettings: value.setupSettings } : {}),
      ...(value.itemSource !== undefined ? { itemSource: value.itemSource } : {}),
      ...(value.display !== undefined ? { display: value.display } : {}),
    }),
  );

const capabilitiesShape = {
  requiresParent: z.boolean().optional(),
  planEligible: z.boolean().optional(),
  supportsSupersession: z.boolean().optional(),
  rendersInline: z.boolean().optional(),
  showsInExplorerSidebar: z.boolean().optional(),
  graph: graphCapabilitySchema.optional(),
  monitorKinds: z.array(monitorKindSchema).min(1).optional(),
} satisfies ZodShapeFor<WorkItemTypeCapabilities>;
const capabilitiesSchema = z
  .object(capabilitiesShape)
  .strict()
  .transform(
    (value): WorkItemTypeCapabilities => ({
      ...(value.requiresParent !== undefined ? { requiresParent: value.requiresParent } : {}),
      ...(value.planEligible !== undefined ? { planEligible: value.planEligible } : {}),
      ...(value.supportsSupersession !== undefined
        ? { supportsSupersession: value.supportsSupersession }
        : {}),
      ...(value.rendersInline !== undefined ? { rendersInline: value.rendersInline } : {}),
      ...(value.showsInExplorerSidebar !== undefined
        ? { showsInExplorerSidebar: value.showsInExplorerSidebar }
        : {}),
      ...(value.graph !== undefined ? { graph: value.graph } : {}),
      ...(value.monitorKinds !== undefined ? { monitorKinds: value.monitorKinds } : {}),
    }),
  );

/**
 * The full type definition. Required fields mirror the generated
 * {@link WorkItemTypeDefinitionDto} contract; closed enum arrays are validated
 * from their generated runtime values rather than duplicated locally.
 */
// Representation only: session guidance selection/application belongs to CLI integration.
const sessionRoleGuidanceShape = {
  implementation: z.string().optional(),
  research: z.string().optional(),
  planning: z.string().optional(),
  review: z.string().optional(),
  sync: z.string().optional(),
} satisfies ZodShapeFor<WorkItemTypeSessionRoleGuidance>;
const sessionRoleGuidanceSchema = z
  .object(sessionRoleGuidanceShape)
  .strict()
  .transform(
    (value): WorkItemTypeSessionRoleGuidance => ({
      ...(value.implementation !== undefined ? { implementation: value.implementation } : {}),
      ...(value.research !== undefined ? { research: value.research } : {}),
      ...(value.planning !== undefined ? { planning: value.planning } : {}),
      ...(value.review !== undefined ? { review: value.review } : {}),
      ...(value.sync !== undefined ? { sync: value.sync } : {}),
    }),
  );

const definitionShape = {
  key: z.string(),
  name: z.string(),
  maintenanceGuidance: z.string().optional(),
  sessionRoleGuidance: sessionRoleGuidanceSchema.optional(),
  role: z.nativeEnum(WorkItemTypeRole),
  acceptedConfigKinds: z.array(z.nativeEnum(WorkItemConfigKind)).optional(),
  iconKey: z.nativeEnum(WorkItemIconKey).optional(),
  colorKey: z.nativeEnum(WorkItemColorKey).optional(),
  description: z.string().nullable().optional(),
  sections: z.array(sectionSchema),
  requiredScalars: z.array(z.nativeEnum(WorkItemTypeScalarField)).optional(),
  forbiddenScalars: z.array(z.nativeEnum(WorkItemTypeScalarField)).optional(),
  statuses: z
    .array(
      z
        .object({
          name: z.string().min(1),
          meaning: z.discriminatedUnion('kind', [
            z.object({ kind: z.enum(['COMPLETED', 'CANCELLED', 'IN_PROGRESS']) }).strict(),
            z
              .object({
                kind: z.literal('CUSTOM'),
                text: z
                  .string()
                  .min(1)
                  .refine((text) => Array.from(text).length <= 50),
              })
              .strict(),
          ]),
        })
        .strict(),
    )
    .min(1),
  allowedParentTypes: z.array(z.string()).optional(),
  edgeTargets: z.array(edgeTargetSchema).optional(),
  allowedParentEntityTypes: z.array(z.nativeEnum(EntityType)).optional(),
  tracking: trackingSchema.optional(),
  agentSettableStatuses: z.array(z.string()).optional(),
  anchorableReportTypes: z.array(z.nativeEnum(ReportType)).optional(),
  writingStandards: writingStandardsSchema.nullable().optional(),
  capabilities: capabilitiesSchema.optional(),
} satisfies ZodShapeFor<WorkItemTypeDefinitionDto>;
const definitionSchema = z
  .object(definitionShape)
  .strict()
  .transform(
    (value): WorkItemTypeDefinitionDto => ({
      key: value.key,
      name: value.name,
      ...(value.sessionRoleGuidance !== undefined
        ? { sessionRoleGuidance: value.sessionRoleGuidance }
        : {}),
      ...(value.maintenanceGuidance !== undefined
        ? { maintenanceGuidance: value.maintenanceGuidance }
        : {}),
      role: value.role,
      ...(value.acceptedConfigKinds !== undefined
        ? { acceptedConfigKinds: value.acceptedConfigKinds }
        : {}),
      ...(value.iconKey !== undefined ? { iconKey: value.iconKey } : {}),
      ...(value.colorKey !== undefined ? { colorKey: value.colorKey } : {}),
      ...(value.description !== undefined ? { description: value.description } : {}),
      sections: value.sections,
      ...(value.requiredScalars !== undefined ? { requiredScalars: value.requiredScalars } : {}),
      ...(value.forbiddenScalars !== undefined ? { forbiddenScalars: value.forbiddenScalars } : {}),
      statuses: value.statuses,
      ...(value.allowedParentTypes !== undefined
        ? { allowedParentTypes: value.allowedParentTypes }
        : {}),
      ...(value.edgeTargets !== undefined ? { edgeTargets: value.edgeTargets } : {}),
      ...(value.allowedParentEntityTypes !== undefined
        ? { allowedParentEntityTypes: value.allowedParentEntityTypes }
        : {}),
      ...(value.tracking !== undefined ? { tracking: value.tracking } : {}),
      ...(value.agentSettableStatuses !== undefined
        ? { agentSettableStatuses: value.agentSettableStatuses }
        : {}),
      ...(value.anchorableReportTypes !== undefined
        ? { anchorableReportTypes: value.anchorableReportTypes }
        : {}),
      ...(value.writingStandards !== undefined ? { writingStandards: value.writingStandards } : {}),
      ...(value.capabilities !== undefined ? { capabilities: value.capabilities } : {}),
    }),
  );

/** The list entry: the full definition plus the registry metadata that frames it. */
const summaryShape = {
  id: z.string(),
  definition: definitionSchema,
  status: z.nativeEnum(WorkItemTypeLifecycleStatus),
  projectId: z.string().transform(toOpenApiProjectId),
  effectiveSource: z.nativeEnum(WorkItemTypeEffectiveSource),
} satisfies ZodShapeFor<WorkItemTypeSummaryDto>;
const summarySchema = z.object(summaryShape).strict();

const summariesSchema = z.array(summarySchema);

/**
 * Reads the active work-item types registered for a project and returns their
 * type definitions. The caller supplies an OAuth access token (resolved from
 * `oauthClient.getAccessToken`) and the session's project id; the organization
 * id is decoded from the token.
 *
 * The list payload is validated at the boundary before it is trusted — the
 * envelope's `data` array is optional on the wire, so an absent or malformed
 * payload throws rather than degrading to an empty or partial list. A failed
 * read likewise surfaces as a throw; callers never receive a stand-in result
 * that masks the failure.
 */
export const readActiveWorkItemTypeDefinitions = async (
  accessToken: string,
  projectId: string,
  logger?: Pick<ServerLogger, 'warn'>,
): Promise<WorkItemTypeDefinitionDto[]> => {
  const organizationId = extractOrganizationIdFromToken(accessToken);
  if (!organizationId) {
    throw new Error('Cannot read work-item types: no organization id in the access token.');
  }
  if (!projectId) {
    throw new Error('Cannot read work-item types: no project id for the session.');
  }

  const api = new WorkItemTypesApi(
    new Configuration({ accessToken, basePath: resolveApiBaseUrl() }),
  );

  const response = await api.organizationsOrganizationIdProjectsProjectIdWorkItemTypesGet({
    organizationId,
    projectId,
    status: WorkItemTypeLifecycleStatus.Active,
  });

  const entries = Array.isArray(response.data.data)
    ? response.data.data.map((summary: unknown) => withKnownVerdicts(summary, logger))
    : response.data.data;
  const summaries = summariesSchema.parse(entries);

  return summaries.map((summary) => summary.definition);
};

const summaryEnvelopeSchema = z.object({ data: summarySchema }).passthrough();

/**
 * Validates a single-type read (`GET .../work-item-types/{typeKey}`) at the
 * boundary and returns its project-effective definition. The API has already
 * resolved canonical inheritance, any complete project override and legacy
 * omissions, so callers use the result as-is and never merge it locally.
 */
export const parseEffectiveWorkItemTypeDefinition = (
  payload: unknown,
  logger?: Pick<ServerLogger, 'warn'>,
): WorkItemTypeDefinitionDto => {
  const envelope = z.object({ data: z.unknown() }).passthrough().safeParse(payload);
  const tolerant = envelope.success
    ? { ...envelope.data, data: withKnownVerdicts(envelope.data.data, logger) }
    : payload;
  return summaryEnvelopeSchema.parse(tolerant).data.definition;
};

/** Applies {@link dropUnknownMonitorVerdicts} to one type summary's definition. */
function withKnownVerdicts(summary: unknown, logger?: Pick<ServerLogger, 'warn'>): unknown {
  const parsed = z.object({ definition: z.unknown() }).passthrough().safeParse(summary);
  if (!parsed.success) {
    return summary;
  }
  return { ...parsed.data, definition: dropUnknownMonitorVerdicts(parsed.data.definition, logger) };
}
