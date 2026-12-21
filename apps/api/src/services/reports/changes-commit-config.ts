import { z } from 'zod';
import {
  AgentSessionConfigChangesCommitV1,
  AgentSessionServicePlaceKind,
  CommitLeftUncommittedItemKindEnum,
} from '@hey-hey/contracts/api/models';

const placeSchema = z
  .object({
    kind: z.nativeEnum(AgentSessionServicePlaceKind),
    branch: z.string().min(1).nullable(),
    worktreePath: z.string().min(1).optional(),
  })
  .strict();

/** The commit request a Changes page commit session was launched with. */
export const changesCommitConfigSchema = z
  .object({
    type: z.literal(AgentSessionConfigChangesCommitV1.TypeEnum.ChangesCommit),
    version: z.literal(AgentSessionConfigChangesCommitV1.VersionEnum.V1),
    model: z.string().min(1),
    effort: z.string().min(1).optional(),
    fastMode: z.boolean().optional(),
    request: z
      .object({
        requestId: z.string().uuid(),
        serviceId: z.string().uuid(),
        place: placeSchema,
        instructions: z.string().max(4000).optional(),
      })
      .strict(),
  })
  .strict() satisfies z.ZodType<AgentSessionConfigChangesCommitV1>;

/** What the commit agent said it left uncommitted, as stored on its finish notice. */
export const leftUncommittedSchema = z.array(
  z.object({
    kind: z.nativeEnum(CommitLeftUncommittedItemKindEnum),
    implementReportId: z.string().uuid().optional(),
    path: z.string().min(1).optional(),
    reason: z.string().min(1).max(500),
  }),
);

/** What the machine refused the commit agent, as stored on a result notice. */
export const refusedCommandsSchema = z.array(
  z.object({ command: z.string(), reason: z.string() }),
);
