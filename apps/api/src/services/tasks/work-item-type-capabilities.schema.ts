import {
  monitorOperationPolicyIssues,
  monitorSetupSettingUnavailableReason,
} from '@hey-hey/contracts/monitor-kind-policy';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { AgentEdgeCategory } from '@hey-hey/contracts/api/models';
import { AgentEdgeDirection } from '@hey-hey/contracts/api/models';
import { AgentEdgeEndpointEntityType } from '@hey-hey/contracts/api/models';
import { AuthorableAgentEdgeType } from '@hey-hey/contracts/api/models';
import type { WorkItemTypeCapabilities } from '@hey-hey/contracts/api/models';
import {
  ReportType,
  WorkItemTypeMonitorItemSource,
  WorkItemTypeMonitorKindDisplay,
  WorkItemTypeMonitorNodeVerdict,
  WorkItemTypeMonitorVerdictMeaning,
} from '@hey-hey/contracts/api/models';
import type {
  WorkItemTypeMonitorKind,
  WorkItemTypeMonitorKindDonePolicy,
  WorkItemTypeMonitorKindStartPolicy,
  WorkItemTypeMonitorKindSupervisionPolicy,
  WorkItemTypeMonitorSetupSetting,
} from '@hey-hey/contracts/api/models';
import {
  TaskMonitorReviewMode,
  WorkItemTypeMonitorSetupSettingKey,
} from '@hey-hey/contracts/api/models';
import { WorkStatus } from '@hey-hey/contracts/api/models';
import { WorkItemTypeRole } from '@hey-hey/contracts/api/models';
import {
  TaskMonitorLaunchMethod,
  WorkItemTypeMonitorFixedAgentMode,
} from '@hey-hey/contracts/api/models';
import { TaskMonitorLaunchProvider } from '@hey-hey/contracts/api/models';
import { TaskMonitorReasoningEffort } from '@hey-hey/contracts/api/models';
import { WorkItemTypeGraphAction } from '@hey-hey/contracts/api/models';
import type { WorkItemTypeGraphCapability } from '@hey-hey/contracts/api/models';
import { WorkItemTypeGraphEndpointRole } from '@hey-hey/contracts/api/models';
import type { WorkItemTypeGraphReadExpansion } from '@hey-hey/contracts/api/models';
import { WorkItemTypeGraphReadExpansionHop } from '@hey-hey/contracts/api/models';

const workItemTypeGraphEndpointRuleSchema = z
  .object({
    role: z
      .nativeEnum(WorkItemTypeGraphEndpointRole)
      .describe('Endpoint role relative to the graph surface.'),
    entityTypes: z
      .array(z.nativeEnum(AgentEdgeEndpointEntityType))
      .describe('Entity types allowed for this endpoint.'),
    workItemTypeKeys: z
      .array(z.string())
      .optional()
      .describe(
        'Work-item type keys allowed when the endpoint entity type is TASK.',
      ),
  })
  .passthrough();

const workItemTypeGraphDirectionRuleSchema = z
  .object({
    required: z.boolean().optional(),
    allowedDirections: z.array(z.nativeEnum(AgentEdgeDirection)).optional(),
    predicateRequired: z.boolean().optional(),
  })
  .passthrough();

const workItemTypeGraphRelationshipDeclarationSchema = z
  .object({
    edgeType: z
      .nativeEnum(AuthorableAgentEdgeType)
      .describe('Relationship label visible to the graph reader or editor.'),
    category: z
      .nativeEnum(AgentEdgeCategory)
      .describe(
        'Whether this relationship is flow structure or meta topology.',
      ),
    sourceEndpoint: workItemTypeGraphEndpointRuleSchema,
    targetEndpoint: workItemTypeGraphEndpointRuleSchema,
    direction: workItemTypeGraphDirectionRuleSchema.optional(),
    metadataSchemaRef: z.string().nullable().optional(),
  })
  .passthrough();

const workItemTypeGraphSearchableMetaLinkTargetSchema = z
  .object({
    edgeType: z.nativeEnum(AuthorableAgentEdgeType),
    targetEntityTypes: z.array(z.nativeEnum(AgentEdgeEndpointEntityType)),
    targetWorkItemTypeKeys: z.array(z.string()).optional(),
  })
  .passthrough();

const workItemTypeGraphReadExpansionSchema: z.ZodType<WorkItemTypeGraphReadExpansion> =
  z
    .object({
      key: z.string().min(1),
      seed: z.enum(['graphRoot', 'graphNodes']),
      path: z
        .array(
          z
            .object({
              relationshipType: z.nativeEnum(
                WorkItemTypeGraphReadExpansionHop.RelationshipTypeEnum,
              ),
              direction: z.enum(['OUTGOING', 'INCOMING']),
              target: z
                .object({
                  entityTypes: z
                    .array(z.nativeEnum(AgentEdgeEndpointEntityType))
                    .min(1),
                  workItemTypeKeys: z.array(z.string()).optional(),
                })
                .strict(),
            })
            .strict(),
        )
        .min(1)
        .max(5),
      projectionKind: z.literal('workItemReference'),
      deduplicateBy: z.literal('entityId'),
      excludeRoot: z.boolean().optional(),
      limit: z.number().int().min(1).max(500),
    })
    .strict();

const workItemTypeGraphCapabilityShape = {
  nodeChildType: z
    .string()
    .describe('Child work-item type key eligible to act as a graph node.'),
  layout: z
    .object({
      sectionKey: z.string(),
      schemaRef: z.string(),
    })
    .passthrough()
    .describe('Type-owned JSON section that stores authored logical layout.'),
  layoutPreference: z
    .object({
      sectionKey: z.string(),
      schemaRef: z.string(),
    })
    .strict()
    .optional()
    .describe('Type-owned JSON section that stores the preferred graph shape.'),
  groups: z
    .object({
      sectionKey: z.string(),
      schemaRef: z.string(),
    })
    .strict()
    .optional()
    .describe(
      'Optional type-owned JSON section that stores named groups and nested boundaries.',
    ),
  readableRelationships: z.array(
    workItemTypeGraphRelationshipDeclarationSchema,
  ),
  editableRelationships: z.array(
    workItemTypeGraphRelationshipDeclarationSchema,
  ),
  searchableMetaLinkTargets: z
    .array(workItemTypeGraphSearchableMetaLinkTargetSchema)
    .optional(),
  rendererKey: z.string(),
  editorKey: z.string(),
  supportedActions: z.array(z.nativeEnum(WorkItemTypeGraphAction)),
  readExpansions: z
    .array(workItemTypeGraphReadExpansionSchema)
    .optional()
    .describe(
      'Bounded relationship lookups that add derived references to graph reads.',
    ),
} satisfies {
  [K in keyof WorkItemTypeGraphCapability]-?: z.ZodType<
    WorkItemTypeGraphCapability[K]
  >;
};

export const workItemTypeGraphCapabilitySchema: z.ZodType<WorkItemTypeGraphCapability> =
  z.object(workItemTypeGraphCapabilityShape).passthrough();

type BooleanCapabilityKey = Exclude<
  keyof WorkItemTypeCapabilities,
  'graph' | 'monitorKinds'
>;
type BooleanCapabilityShape = {
  [K in BooleanCapabilityKey]-?: z.ZodOptional<z.ZodBoolean>;
};

const booleanCapabilityShape = {
  requiresParent: z.boolean().optional(),
  planEligible: z.boolean().optional(),
  supportsSupersession: z.boolean().optional(),
  rendersInline: z.boolean().optional(),
  showsInExplorerSidebar: z.boolean().optional(),
} satisfies BooleanCapabilityShape;

type PersistedWorkItemTypeCapabilities = Omit<
  WorkItemTypeCapabilities,
  'graph'
>;

const monitorKindStartPolicySchema: z.ZodType<WorkItemTypeMonitorKindStartPolicy> =
  z.discriminatedUnion('type', [
    z
      .object({
        type: z.literal('STATUS_TRANSITION'),
        status: z.nativeEnum(WorkStatus),
      })
      .strict(),
    z.object({ type: z.literal('NO_STATUS_CHANGE') }).strict(),
  ]);

const monitorKindDonePolicySchema: z.ZodType<WorkItemTypeMonitorKindDonePolicy> =
  z.discriminatedUnion('type', [
    z
      .object({
        type: z.literal('ITEM_STATUS'),
        status: z.nativeEnum(WorkStatus),
      })
      .strict(),
    z.object({ type: z.literal('NORMALIZED_RESULT') }).strict(),
  ]);

const monitorKindSupervisionPolicySchema: z.ZodType<WorkItemTypeMonitorKindSupervisionPolicy> =
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('COORDINATOR_REVIEW') }).strict(),
    z.object({ type: z.literal('DIRECT_ACCEPTANCE') }).strict(),
  ]);

const monitorItemSourceSchema: z.ZodType<WorkItemTypeMonitorItemSource> = z
  .object({
    expansion: z.nativeEnum(WorkItemTypeMonitorItemSource.ExpansionEnum),
  })
  .strict();

const REQUIRED_MONITOR_VERDICTS = [
  WorkItemTypeMonitorNodeVerdict.Accepted,
  WorkItemTypeMonitorNodeVerdict.Failed,
  WorkItemTypeMonitorNodeVerdict.Blocked,
];

const monitorKindDisplaySchema: z.ZodType<WorkItemTypeMonitorKindDisplay> = z
  .object({
    itemName: z.string().min(1),
    itemPluralName: z.string().min(1),
    nodeContent: z.nativeEnum(WorkItemTypeMonitorKindDisplay.NodeContentEnum),
    verdicts: z.array(
      z
        .object({
          verdict: z.nativeEnum(WorkItemTypeMonitorNodeVerdict),
          label: z.string().min(1),
          meaning: z.nativeEnum(WorkItemTypeMonitorVerdictMeaning),
          reportOutcome: z.string().min(1).optional(),
        })
        .strict(),
    ),
    resultReport: z
      .object({
        reportType: z.nativeEnum(ReportType),
        label: z.string().min(1),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine(({ verdicts }, context) => {
    // SETUP_NEEDED is optional: only a kind whose nodes can report it declares it, so kinds
    // stored before it existed stay valid.
    const declared = verdicts.map(({ verdict }) => verdict);
    const missing = REQUIRED_MONITOR_VERDICTS.filter(
      (verdict) => !declared.includes(verdict),
    );
    if (missing.length > 0 || new Set(declared).size !== declared.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['verdicts'],
        message: `verdicts must declare ${REQUIRED_MONITOR_VERDICTS.join(', ')} exactly once, may declare ${WorkItemTypeMonitorNodeVerdict.SetupNeeded} once, and must not declare any verdict twice`,
      });
    }

    const outcomes = verdicts.flatMap(({ reportOutcome }) =>
      reportOutcome === undefined ? [] : [reportOutcome],
    );
    if (new Set(outcomes).size !== outcomes.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['verdicts'],
        message: 'two verdicts declare the same reportOutcome',
      });
    }
  });

/**
 * A declared policy is optional: the registry resolves an omitted one from the
 * canonical TASK_MONITOR definition. Explicit null, unknown policy types and
 * unknown fields are rejected, and a kind that declares both done and
 * supervision must declare a supported pairing.
 */
const monitorKindShapeSchema = z
  .object({
    key: z.string().min(1),
    allowedNodeTypes: z.array(z.string()).min(1),
    allowedNodeRoles: z.array(z.nativeEnum(WorkItemTypeRole)).min(1).optional(),
    allowedLaunchMethods: z.array(z.nativeEnum(TaskMonitorLaunchMethod)),
    fixedAgentMode: z.nativeEnum(WorkItemTypeMonitorFixedAgentMode).optional(),
    allowedRuntimeProviders: z
      .array(z.nativeEnum(TaskMonitorLaunchProvider))
      .min(1),
    allowedReasoningEfforts: z
      .array(z.nativeEnum(TaskMonitorReasoningEffort))
      .min(1),
    start: monitorKindStartPolicySchema.optional(),
    done: monitorKindDonePolicySchema.optional(),
    supervision: monitorKindSupervisionPolicySchema.optional(),
    acceptance: z
      .object({ type: z.enum(['COMPLETE_ITEM', 'NO_STATUS_CHANGE']) })
      .strict()
      .optional(),
    allowAddingAfterStart: z.boolean().optional(),
    setupSettings: z.unknown().optional(),
    itemSource: monitorItemSourceSchema.optional(),
    display: monitorKindDisplaySchema.optional(),
  })
  .strict()
  .superRefine(({ setupSettings: _setupSettings, ...kind }, context) => {
    for (const message of monitorOperationPolicyIssues(kind)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['done', 'type'],
        message,
      });
    }
  });

const logger = new Logger('WorkItemTypeMonitorSetup');
const Setting = WorkItemTypeMonitorSetupSettingKey;
const fastModeValues = ['false', 'true'];

const setupSettingSchema: z.ZodType<WorkItemTypeMonitorSetupSetting> = z
  .object({
    setting: z.nativeEnum(Setting),
    required: z.boolean(),
    default: z.string().min(1).optional(),
    allowedValues: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();

const setupSettingIdentity = z.object({ setting: z.string() });
const setupSettingsList = z.array(z.unknown());

function parseMonitorSetup(
  kind: z.infer<typeof monitorKindShapeSchema>,
  reject: (message: string, path: Array<string | number>) => void,
): WorkItemTypeMonitorKind | undefined {
  const { setupSettings, ...definition } = kind;
  if (setupSettings === undefined) {
    return definition;
  }

  const fail = (setting: string, cause: string, index?: number) => {
    const message = `Monitor kind "${kind.key}" setup setting "${setting}": ${cause}`;
    logger.warn(message);
    reject(message, index === undefined ? [] : [index]);
  };
  const list = setupSettingsList.safeParse(setupSettings);
  if (!list.success) {
    fail('setupSettings', 'expected a settings list');
    return undefined;
  }

  const domains: Partial<
    Record<WorkItemTypeMonitorSetupSettingKey, readonly string[]>
  > = {
    [Setting.CoordinatorProvider]: Object.values(TaskMonitorLaunchProvider),
    [Setting.CoordinatorEffort]: Object.values(TaskMonitorReasoningEffort),
    [Setting.CoordinatorFastMode]: fastModeValues,
    [Setting.Review]: Object.values(TaskMonitorReviewMode),
    [Setting.ReviewerProvider]: Object.values(TaskMonitorLaunchProvider),
    [Setting.ReviewerEffort]: Object.values(TaskMonitorReasoningEffort),
    [Setting.ReviewerFastMode]: fastModeValues,
    [Setting.NodeMethod]: kind.allowedLaunchMethods,
    [Setting.RunMethod]: kind.allowedLaunchMethods,
    [Setting.NodeProvider]: kind.allowedRuntimeProviders,
    [Setting.RunProvider]: kind.allowedRuntimeProviders,
    [Setting.NodeEffort]: kind.allowedReasoningEfforts,
    [Setting.RunEffort]: kind.allowedReasoningEfforts,
    [Setting.NodeFastMode]: fastModeValues,
    [Setting.RunFastMode]: fastModeValues,
  };
  const seen = new Set<WorkItemTypeMonitorSetupSettingKey>();
  const settings = list.data.flatMap((entry, index) => {
    const parsed = setupSettingSchema.safeParse(entry);
    if (!parsed.success) {
      const identity = setupSettingIdentity.safeParse(entry);
      const cause = parsed.error.issues
        .map((issue) =>
          issue.path[0] === 'setting'
            ? 'unknown catalog setting'
            : `${issue.path.join('.') || 'entry'}: ${issue.message}`,
        )
        .join(', ');
      fail(
        identity.success ? identity.data.setting : `entry ${index + 1}`,
        cause,
        index,
      );
      return [];
    }

    const { setting, default: initialValue, allowedValues } = parsed.data;
    const domain = domains[setting];
    const effectiveAllowedValues = allowedValues ?? domain;
    let cause = monitorSetupSettingUnavailableReason(kind, setting);
    if (seen.has(setting)) {
      cause = 'declared more than once';
    } else if (
      allowedValues &&
      new Set(allowedValues).size !== allowedValues.length
    ) {
      cause = 'allowed values contain duplicates';
    } else if (
      allowedValues?.some((value) => domain && !domain.includes(value))
    ) {
      cause = 'allowed values include a value this kind cannot use';
    } else if (
      initialValue !== undefined &&
      effectiveAllowedValues?.includes(initialValue) === false
    ) {
      cause = 'default is outside the allowed values';
    }
    seen.add(setting);
    if (cause) {
      fail(setting, cause, index);
      return [];
    }
    return [parsed.data];
  });

  return settings.length === list.data.length
    ? { ...definition, setupSettings: settings }
    : undefined;
}

/**
 * The kinds a monitor type declares. Each monitor selects one by key, so a key
 * may be declared only once.
 */
const monitorKindsShapeSchema = z
  .array(monitorKindShapeSchema)
  .min(1)
  .superRefine((kinds, context) => {
    const seen = new Set<string>();
    kinds.forEach((kind, index) => {
      if (seen.has(kind.key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'key'],
          message: `monitor kind key "${kind.key}" is declared more than once`,
        });
      }
      seen.add(kind.key);
    });
  });

const workItemTypeMonitorKindsSchema = monitorKindsShapeSchema.transform(
  (kinds, context): WorkItemTypeMonitorKind[] =>
    kinds.flatMap((kind, index) => {
      const parsed = parseMonitorSetup(kind, (message, path) =>
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'setupSettings', ...path],
          message,
        }),
      );
      return parsed ? [parsed] : [];
    }),
);

const workItemTypeCapabilityShape = {
  ...booleanCapabilityShape,
  graph: workItemTypeGraphCapabilitySchema.optional(),
  monitorKinds: workItemTypeMonitorKindsSchema.optional(),
} satisfies {
  [K in keyof WorkItemTypeCapabilities]-?: z.ZodType<
    WorkItemTypeCapabilities[K],
    z.ZodTypeDef,
    unknown
  >;
};

const persistedWorkItemTypeCapabilitiesSchema: z.ZodType<
  PersistedWorkItemTypeCapabilities,
  z.ZodTypeDef,
  unknown
> = z
  .object({
    ...booleanCapabilityShape,
    // A malformed stored declaration must not hide the other kinds or the type.
    monitorKinds: monitorKindsShapeSchema
      .transform((kinds) => {
        const validKinds = kinds.flatMap((kind) => {
          const parsed = parseMonitorSetup(kind, () => undefined);
          return parsed ? [parsed] : [];
        });
        return validKinds.length > 0 ? validKinds : undefined;
      })
      .optional(),
  })
  .strict();

export const WORK_ITEM_TYPE_CAPABILITY_AXES = Object.freeze(
  Object.keys(workItemTypeCapabilityShape),
);

/**
 * Strict runtime representation of the generated capability contract. The
 * mapped shape makes a generated key addition/removal a compile-time change,
 * while `.strict()` rejects persisted or proposed aliases at runtime.
 */
export const workItemTypeCapabilitiesSchema = z
  .object(workItemTypeCapabilityShape)
  .strict();

export function splitWorkItemTypeCapabilities(value: unknown): {
  capabilities: PersistedWorkItemTypeCapabilities;
  graphConfiguration: WorkItemTypeGraphCapability | null;
} {
  const { graph, ...capabilities } = workItemTypeCapabilitiesSchema.parse(
    value ?? {},
  );
  return { capabilities, graphConfiguration: graph ?? null };
}

export function materializeWorkItemTypeCapabilities(
  capabilitiesValue: unknown,
  graphConfigurationValue: unknown,
): WorkItemTypeCapabilities {
  const capabilities = persistedWorkItemTypeCapabilitiesSchema.parse(
    capabilitiesValue ?? {},
  );
  if (
    graphConfigurationValue === null ||
    graphConfigurationValue === undefined
  ) {
    return capabilities;
  }
  return {
    ...capabilities,
    graph: workItemTypeGraphCapabilitySchema.parse(graphConfigurationValue),
  };
}
