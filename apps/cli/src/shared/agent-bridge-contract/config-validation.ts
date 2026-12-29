import { z } from 'zod';
import { ExternalRecordType, SessionMethod } from '@hey-hey/contracts/agent-bridge/models';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isOptionalBoolean = (value: unknown): boolean =>
  value === undefined || typeof value === 'boolean';

const isProjectAssistantConfig = (value: unknown): boolean =>
  isRecord(value) &&
  isOptionalBoolean(value['enabled']) &&
  isOptionalBoolean(value['allowEdgeUpdates']) &&
  isOptionalBoolean(value['notifyDiscrepancies']) &&
  isOptionalBoolean(value['allowUpdateProposals']);

const isEffortId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const sessionMethods: ReadonlySet<string> = new Set(Object.values(SessionMethod));

const isUuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);

const isVerifyFeatureConfig = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value['concern'] === 'string' &&
  value['concern'].length > 0 &&
  isUuid(value['parentAgentSessionId']) &&
  // Sessions created before the field existed omit it (spec default: []).
  (value['impactedEntities'] === undefined ||
    (Array.isArray(value['impactedEntities']) &&
      value['impactedEntities'].every(
        (entity) =>
          isRecord(entity) &&
          typeof entity['entityType'] === 'string' &&
          entity['entityType'].length > 0 &&
          isUuid(entity['entityId']) &&
          (entity['title'] === undefined ||
            (typeof entity['title'] === 'string' && entity['title'].length > 0)),
      )));

const externalRecordConfigSchema = z
  .object({
    type: z.literal('EXTERNAL_RECORD_AGENT'),
    version: z.literal('v1'),
    model: z.string().min(1),
    effort: z.string().min(1).optional(),
    externalRecordId: z.string().uuid(),
    recordType: z.nativeEnum(ExternalRecordType),
    launchRevision: z.number().int().positive(),
  })
  .strict();

const changesCommitConfigSchema = z
  .object({
    type: z.literal('CHANGES_COMMIT'),
    version: z.literal('v1'),
    model: z.string().trim().min(1),
    effort: z.string().min(1).optional(),
    fastMode: z.boolean().optional(),
    request: z
      .object({
        requestId: z.string().uuid(),
        serviceId: z.string().uuid(),
        place: z
          .object({
            kind: z.enum(['MAIN_FOLDER', 'WORKTREE']),
            branch: z.string().min(1).nullable(),
            worktreePath: z.string().min(1).optional(),
          })
          .strict(),
        instructions: z.string().max(4000).optional(),
      })
      .strict(),
  })
  .strict();

const validationConfigSchema = z
  .object({
    type: z.literal('VALIDATION'),
    version: z.literal('v1'),
    model: z.string().trim().min(1),
    effort: z.string().min(1).optional(),
    fastMode: z.boolean().optional(),
    target: z
      .object({
        scope: z.enum(['task', 'parent_task', 'plan_stage']),
        entityId: z.string().uuid(),
      })
      .strict(),
  })
  .strict();

/** Validate the agent-session config carried by a signed start-run envelope. */
export const isAgentSessionConfig = (value: unknown): boolean => {
  if (value === null) return true;
  if (!isRecord(value)) return false;

  if (value['type'] === 'CODING_SESSION_V1') {
    return value['version'] === 'v1';
  }

  if (value['type'] === 'ENTITY_CONVERSATION') {
    return (
      value['version'] === 'v1' &&
      typeof value['model'] === 'string' &&
      value['model'].trim().length > 0 &&
      (value['effort'] === undefined || isEffortId(value['effort'])) &&
      (value['projectAssistant'] === undefined ||
        isProjectAssistantConfig(value['projectAssistant'])) &&
      isOptionalBoolean(value['disableCodexSystemPrompt']) &&
      (value['method'] === undefined ||
        (typeof value['method'] === 'string' && sessionMethods.has(value['method']))) &&
      (value['verifyFeature'] === undefined || isVerifyFeatureConfig(value['verifyFeature']))
    );
  }

  if (value['type'] === 'EXTERNAL_RECORD_AGENT') {
    return externalRecordConfigSchema.safeParse(value).success;
  }

  if (value['type'] === 'CHANGES_COMMIT') {
    return changesCommitConfigSchema.safeParse(value).success;
  }

  if (value['type'] === 'VALIDATION') {
    return validationConfigSchema.safeParse(value).success;
  }

  if (value['type'] === 'PROJECT_REPORT') {
    return (
      value['version'] === 'v1' &&
      isUuid(value['requestId']) &&
      isUuid(value['attemptId']) &&
      typeof value['model'] === 'string' &&
      value['model'].trim().length > 0 &&
      (value['effort'] === undefined || isEffortId(value['effort'])) &&
      isOptionalBoolean(value['fastMode'])
    );
  }

  return (
    value['type'] === 'CODING_SESSION' &&
    value['version'] === 'v2' &&
    typeof value['model'] === 'string' &&
    value['model'].trim().length > 0 &&
    (value['planCombinationAggressiveness'] === undefined ||
      value['planCombinationAggressiveness'] === 'low' ||
      value['planCombinationAggressiveness'] === 'medium' ||
      value['planCombinationAggressiveness'] === 'high') &&
    (value['projectAssistant'] === undefined || isProjectAssistantConfig(value['projectAssistant']))
  );
};
