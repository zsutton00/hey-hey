import type { ChangesCommitRequest } from '@hey-hey/contracts/api/models';

interface ChangesCommitRequestPayload {
  request: ChangesCommitRequest;
}

/** The start payload was validated at the trigger boundary; this only narrows the Run's `unknown`. */
const isChangesCommitRequestPayload = (payload: unknown): payload is ChangesCommitRequestPayload =>
  typeof payload === 'object' && payload !== null && 'request' in payload;

/** The commit request a changes_commit Turn answers, when its payload carries one. */
export const readChangesCommitRequest = (payload: unknown): ChangesCommitRequest | undefined =>
  isChangesCommitRequestPayload(payload) ? payload.request : undefined;
