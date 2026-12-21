import type { JsonValue } from '../../../durable-data';

/** Existing inputs remain unchanged. V22 stores any reasoning effort id the provider's catalog reported. */
export function migrateSessionFileV21ToV22(file: JsonValue): JsonValue {
  return file;
}
