import { createHash } from 'node:crypto';

/** Opaque revision of a section's stored content, used to refuse stale writes. */
export function workItemSectionContentRevision(
  storedContent: string | null | undefined,
): string {
  return createHash('sha256')
    .update(storedContent ?? '')
    .digest('hex');
}
