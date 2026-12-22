import { z } from 'zod';

/** Stored payload of a `task.status_changed` outbox event, as history reads need it. */
export const taskStatusTransition = z.object({
  previousStatus: z.string(),
  newStatus: z.string(),
});
