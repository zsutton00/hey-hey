import { z } from 'zod';

/**
 * Runtime shapes shared by the FEATURE authoring and proposal-validation
 * boundaries. Keep these aligned with the generated FeatureRequirement*
 * DTOs; the OpenAPI schemas define the wire contract and these schemas enforce
 * it before a proposal is persisted.
 */
export const featureRequirementGroupSchema = z
  .string()
  .regex(
    /^[A-Za-z0-9](?:[A-Za-z0-9 -]*[A-Za-z0-9])?$/,
    'must contain only letters, digits, spaces, and hyphens, and start and end with a letter or digit',
  )
  .describe('Feature-local group label');

export const featureRequirementCiteSchema = z
  .object({
    entityType: z.string(),
    entityId: z.string().uuid(),
  })
  .strict();

const featureRequirementDesignDocCitationSchema =
  featureRequirementCiteSchema.extend({ entityType: z.literal('DESIGN_DOC') });
const featureRequirementMockupCitationSchema =
  featureRequirementCiteSchema.extend({ entityType: z.literal('MOCKUP') });
const featureRequirementDiagramCitationSchema =
  featureRequirementCiteSchema.extend({ entityType: z.literal('DIAGRAM') });
const featureRequirementDesignCitationSchema = z.discriminatedUnion(
  'entityType',
  [
    featureRequirementDesignDocCitationSchema,
    featureRequirementMockupCitationSchema,
    featureRequirementDiagramCitationSchema,
  ],
);
const featureRequirementTaskCitationSchema =
  featureRequirementCiteSchema.extend({ entityType: z.literal('TASK') });
const featureRequirementPlanCitationSchema =
  featureRequirementCiteSchema.extend({ entityType: z.literal('PLAN') });
const featureRequirementContractCitationSchema =
  featureRequirementCiteSchema.extend({ entityType: z.literal('CONTRACT') });
const featureRequirementFulfillmentCitationSchema = z.union([
  featureRequirementTaskCitationSchema,
  featureRequirementPlanCitationSchema,
]);

export const featureRequirementCitePatchSchema = z
  .object({
    add: z.array(featureRequirementCiteSchema).optional(),
    remove: z.array(featureRequirementCiteSchema).optional(),
  })
  .strict();

const citePatchSchema = <T extends z.ZodTypeAny>(citationSchema: T) =>
  z
    .object({
      add: z.array(citationSchema).optional(),
      remove: z.array(citationSchema).optional(),
    })
    .strict();

const featureRequirementDesignCitationPatchSchema = citePatchSchema(
  featureRequirementDesignCitationSchema,
);
const featureRequirementFulfillmentCitationPatchSchema = citePatchSchema(
  featureRequirementFulfillmentCitationSchema,
);
const featureRequirementContractCitationPatchSchema = citePatchSchema(
  featureRequirementContractCitationSchema,
);

const featureRequirementTestsNotWantedSchema = z
  .object({ reason: z.string().trim().min(1).max(2000).optional() })
  .strict();

export const featureRequirementInputSchema = z
  .object({
    statement: z.string().describe('Requirement statement'),
    group: featureRequirementGroupSchema.optional(),
    testsNotWanted: featureRequirementTestsNotWantedSchema
      .optional()
      .describe('Suggest that this requirement wants no Tests'),
    designedBy: z
      .array(featureRequirementDesignCitationSchema)
      .optional()
      .describe('Design cites'),
    fulfilledBy: z
      .array(featureRequirementFulfillmentCitationSchema)
      .optional()
      .describe('Fulfillment cites'),
    contracts: z
      .array(featureRequirementContractCitationSchema)
      .optional()
      .describe('Contract cites'),
  })
  .strict();

export const featureRequirementAddOperationSchema = z
  .object({
    op: z.literal('add'),
    value: featureRequirementInputSchema,
    before: z.string().optional().describe('Requirement ID to insert before'),
  })
  .strict();

export const featureRequirementUpdateOperationSchema = z
  .object({
    op: z.literal('update'),
    targetId: z.string().describe('Durable requirement ID'),
    statement: z.string().optional().describe('Replacement statement'),
    group: featureRequirementGroupSchema
      .nullable()
      .optional()
      .describe('Omit to keep; null clears'),
    testsNotWanted: featureRequirementTestsNotWantedSchema
      .nullable()
      .optional()
      .describe('Suggest no Tests. Omit to keep; null removes the choice'),
    designedBy: featureRequirementDesignCitationPatchSchema.optional(),
    fulfilledBy: featureRequirementFulfillmentCitationPatchSchema.optional(),
    contracts: featureRequirementContractCitationPatchSchema.optional(),
  })
  .strict();

export const featureRequirementDeleteOperationSchema = z
  .object({
    op: z.literal('delete'),
    targetId: z.string().describe('Durable requirement ID'),
  })
  .strict();

export const featureRequirementOperationSchema = z.discriminatedUnion('op', [
  featureRequirementAddOperationSchema,
  featureRequirementUpdateOperationSchema,
  featureRequirementDeleteOperationSchema,
]);

export interface LintWarning {
  id: string;
  message: string;
}

/** Trim, collapse internal whitespace, and strip trailing punctuation. */
export function canonicalize(statement: string): string {
  return statement
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.,;:!?]+$/, '');
}
