import type { WorkflowProposalLinkInput } from '@hey-hey/contracts/api/models';
import { z } from 'zod';

export const WORKFLOW_EDGE_PREDICATE_MAX_LENGTH = 200;
export const WORKFLOW_EDGE_ACTION_LABEL_MAX_LENGTH = 200;

export const WORKFLOW_EDGE_PREDICATE_PATTERN = /^.*\S.*$/;

const sourceStepTempIdSchema = z
  .string()
  .min(1)
  .describe('tempId of the proposed workflow_step that originates the link');

const targetStepTempIdSchema = z
  .string()
  .min(1)
  .describe('tempId of the proposed workflow_step target');

const directionSchema = z
  .enum(['forward', 'backward'])
  .describe('Direction of a STANDARD or CONDITIONAL workflow flow link');

const descriptionSchema = z
  .string()
  .optional()
  .describe('Human-readable explanation of the workflow link');

export const workflowEdgePredicateSchema = z
  .string()
  .min(1)
  .max(WORKFLOW_EDGE_PREDICATE_MAX_LENGTH)
  .regex(WORKFLOW_EDGE_PREDICATE_PATTERN, {
    message:
      'Branch label must be a single line of text and must not be blank.',
  })
  .describe(
    'CONDITIONAL or LOOP branch label: one non-blank line of plain text, punctuation included',
  );

export const workflowEdgeActionLabelSchema = z
  .string()
  .min(1)
  .max(WORKFLOW_EDGE_ACTION_LABEL_MAX_LENGTH)
  .refine((value) => value.trim().length > 0, {
    message: 'Action label must contain a non-whitespace character.',
  })
  .describe('Optional plain-language action that triggers a flow transition');

export const WORKFLOW_TRANSITION_ROLES = [
  'PRIMARY_PROGRESSION',
  'ERROR_PATH',
  'RECOVERY',
  'RETURN',
] as const;

export const workflowTransitionRoleSchema = z
  .enum(WORKFLOW_TRANSITION_ROLES)
  .describe(
    'Optional explicit meaning of a flow transition: PRIMARY_PROGRESSION, ERROR_PATH, RECOVERY or RETURN. Omit when unclassified.',
  );

/** Largest message order every store can hold (the Graph service keeps it as a 32-bit integer). */
export const MAX_WORKFLOW_MESSAGE_ORDER = 2_147_483_647;

export const workflowMessageOrderSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_WORKFLOW_MESSAGE_ORDER)
  .describe(
    'Optional position of a message in a SEQUENCE Diagram, starting at 1; other kinds ignore it',
  );

const standardLinkSchema = z
  .object({
    sourceStepTempId: sourceStepTempIdSchema,
    type: z.literal('STANDARD'),
    targetStepTempId: targetStepTempIdSchema,
    direction: directionSchema,
    actionLabel: workflowEdgeActionLabelSchema.optional(),
    transitionRole: workflowTransitionRoleSchema.optional(),
    messageOrder: workflowMessageOrderSchema.optional(),
    description: descriptionSchema,
  })
  .strict();

const conditionalLinkSchema = z
  .object({
    sourceStepTempId: sourceStepTempIdSchema,
    type: z.literal('CONDITIONAL'),
    targetStepTempId: targetStepTempIdSchema,
    direction: directionSchema,
    predicate: workflowEdgePredicateSchema,
    actionLabel: workflowEdgeActionLabelSchema.optional(),
    transitionRole: workflowTransitionRoleSchema.optional(),
    messageOrder: workflowMessageOrderSchema.optional(),
    description: descriptionSchema,
  })
  .strict();

const loopLinkSchema = z
  .object({
    sourceStepTempId: sourceStepTempIdSchema,
    type: z.literal('LOOP'),
    targetStepTempId: targetStepTempIdSchema.optional(),
    predicate: workflowEdgePredicateSchema.optional(),
    actionLabel: workflowEdgeActionLabelSchema.optional(),
    transitionRole: workflowTransitionRoleSchema.optional(),
    messageOrder: workflowMessageOrderSchema.optional(),
    description: descriptionSchema,
  })
  .strict();

const fulfilledByLinkSchema = z
  .object({
    sourceStepTempId: sourceStepTempIdSchema,
    type: z.literal('FULFILLED_BY'),
    targetTaskId: z
      .string()
      .uuid()
      .describe('Existing work-item task that fulfills the workflow step'),
    description: descriptionSchema,
  })
  .strict();

export const workflowProposalLinkInputSchema = z.discriminatedUnion('type', [
  standardLinkSchema,
  conditionalLinkSchema,
  loopLinkSchema,
  fulfilledByLinkSchema,
]) satisfies z.ZodType<WorkflowProposalLinkInput>;

export type WorkflowProposalLinkSchemaInput = z.infer<
  typeof workflowProposalLinkInputSchema
>;
