import type { JsonValue } from '../../../durable-data';

/** Existing inputs remain unchanged. V21 adds the Test runner handler prompt type. */
export function migrateSessionFileV20ToV21(file: JsonValue): JsonValue {
  return file;
}
