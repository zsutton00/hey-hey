import { z } from 'zod';
import {
  AgentSessionConfigValidationV1,
  ValidationLaunchContext,
} from '@hey-hey/contracts/api/models';

/** What a validation session was asked to validate, and the model it runs on. */
export const validationSessionConfigSchema = z
  .object({
    type: z.literal(AgentSessionConfigValidationV1.TypeEnum.Validation),
    version: z.literal(AgentSessionConfigValidationV1.VersionEnum.V1),
    model: z.string().trim().min(1),
    effort: z.string().min(1).optional(),
    fastMode: z.boolean().optional(),
    target: z
      .object({
        scope: z.nativeEnum(ValidationLaunchContext.ScopeEnum),
        entityId: z.string().uuid(),
      })
      .strict(),
  })
  .strict() satisfies z.ZodType<AgentSessionConfigValidationV1>;
