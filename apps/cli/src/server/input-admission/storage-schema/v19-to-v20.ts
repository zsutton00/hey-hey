import type { JsonValue } from '../../../durable-data';

/** Existing inputs remain unchanged. V20 adds the External Record handler prompt type. */
export function migrateSessionFileV19ToV20(file: JsonValue): JsonValue {
  return file;
}
