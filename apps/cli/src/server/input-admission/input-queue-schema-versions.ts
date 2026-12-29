import { inputQueueV22Schemas } from './storage-schema/v22';
import { migrateSessionFileV21ToV22 } from './storage-schema/v21-to-v22';
import { inputQueueV21Schemas } from './storage-schema/v21';
import { migrateSessionFileV20ToV21 } from './storage-schema/v20-to-v21';
import { inputQueueV20Schemas } from './storage-schema/v20';
import { migrateSessionFileV19ToV20 } from './storage-schema/v19-to-v20';
import { inputQueueV19Schemas } from './storage-schema/v19';
import { migrateSessionFileV18ToV19 } from './storage-schema/v18-to-v19';
import { inputQueueV17Schemas } from './storage-schema/v17';
import { inputQueueV18Schemas } from './storage-schema/v18';
import { migrateSessionFileV16ToV17 } from './storage-schema/v16-to-v17';
import { migrateSessionFileV17ToV18 } from './storage-schema/v17-to-v18';
import { inputQueueV16Schemas } from './storage-schema/v16';
import { migrateSessionFileV15ToV16 } from './storage-schema/v15-to-v16';
import { inputQueueV15Schemas } from './storage-schema/v15';
import { migrateSessionFileV14ToV15 } from './storage-schema/v14-to-v15';
import { inputQueueV14Schemas } from './storage-schema/v14';
import { migrateSessionFileV13ToV14 } from './storage-schema/v13-to-v14';
import { inputQueueV13Schemas } from './storage-schema/v13';
import { migrateSessionFileV12ToV13 } from './storage-schema/v12-to-v13';
import { inputQueueV12Schemas } from './storage-schema/v12';
import { migrateSessionFileV11ToV12 } from './storage-schema/v11-to-v12';
import { inputQueueV11Schemas } from './storage-schema/v11';
import { migrateSessionFileV10ToV11 } from './storage-schema/v10-to-v11';
import { inputQueueV9Schemas } from './storage-schema/v9';
import { migrateSessionFileV8ToV9 } from './storage-schema/v8-to-v9';
import { inputQueueV10Schemas } from './storage-schema/v10';
import { migrateSessionFileV9ToV10 } from './storage-schema/v9-to-v10';
import { createHash } from 'node:crypto';
import { z } from 'zod/v4';
import type { JsonValue } from '../../durable-data';
import { canonicalizeJson } from '../trigger-verification/jcs';
import { migrateSessionFileV1ToV2 } from './storage-schema/v1-to-v2';
import { inputQueueV2Schemas } from './storage-schema/v2';
import { inputQueueV3Schemas } from './storage-schema/v3';
import { inputQueueV4Schemas } from './storage-schema/v4';
import { inputQueueV5Schemas } from './storage-schema/v5';
import { inputQueueV6Schemas } from './storage-schema/v6';
import { inputQueueV8Schemas } from './storage-schema/v8';
import { migrateSessionFileV7ToV8 } from './storage-schema/v7-to-v8';
import { inputQueueV7Schemas } from './storage-schema/v7';
import { migrateSessionFileV2ToV3 } from './storage-schema/v2-to-v3';
import { migrateSessionFileV3ToV4 } from './storage-schema/v3-to-v4';
import { migrateSessionFileV4ToV5 } from './storage-schema/v4-to-v5';
import { migrateSessionFileV5ToV6 } from './storage-schema/v5-to-v6';
import { migrateSessionFileV6ToV7 } from './storage-schema/v6-to-v7';

/** `migrations.get(n)` turns a version-n session file body into a version n+1 body. */
export const INPUT_QUEUE_MIGRATIONS: ReadonlyMap<number, (body: JsonValue) => JsonValue> = new Map([
  [1, migrateSessionFileV1ToV2],
  [2, migrateSessionFileV2ToV3],
  [3, migrateSessionFileV3ToV4],
  [4, migrateSessionFileV4ToV5],
  [5, migrateSessionFileV5ToV6],
  [6, migrateSessionFileV6ToV7],
  [7, migrateSessionFileV7ToV8],
  [8, migrateSessionFileV8ToV9],
  [9, migrateSessionFileV9ToV10],
  [10, migrateSessionFileV10ToV11],
  [11, migrateSessionFileV11ToV12],
  [12, migrateSessionFileV12ToV13],
  [13, migrateSessionFileV13ToV14],
  [14, migrateSessionFileV14ToV15],
  [15, migrateSessionFileV15ToV16],
  [16, migrateSessionFileV16ToV17],
  [17, migrateSessionFileV17ToV18],
  [18, migrateSessionFileV18ToV19],
  [19, migrateSessionFileV19ToV20],
  [20, migrateSessionFileV20ToV21],
  [21, migrateSessionFileV21ToV22],
]);

/** SHA-256 of the canonical JSON Schema of every schema that reads one stored version. */
export const inputQueueSchemaFingerprint = (schemas: Record<string, z.ZodType>): string =>
  createHash('sha256')
    .update(
      canonicalizeJson(z.toJSONSchema(z.object(schemas), { unrepresentable: 'any', io: 'input' })),
    )
    .digest('hex');

export interface ShippedInputQueueVersion {
  readonly schemaVersion: number;
  /** Session files exactly as this version wrote them; required once a newer version ships. */
  readonly fixture: string | null;
  /** Keys in `fixture` with no defined migration, which must load quarantined. */
  readonly expectedQuarantinedKeys: readonly string[];
  /** The frozen schemas that read this version, or null for a version that predates them. */
  readonly schemas: Record<string, z.ZodType> | null;
  readonly fingerprint: string | null;
}

/**
 * Every input queue storage version a CLI release has written, oldest first. The last entry
 * is the version this build writes. Shipping a new version means appending it here with its
 * frozen schemas and fingerprint, registering the migration from the previous version, and
 * committing a fixture the previous version wrote.
 */
export const SHIPPED_INPUT_QUEUE_VERSIONS: readonly ShippedInputQueueVersion[] = [
  {
    schemaVersion: 1,
    fixture: '__fixtures__/input-queue-v1.json',
    // The open plan-shaping feature-sync iterate input that never carried discrepancies or
    // decisions; there is no safe value to invent for either. Its finished siblings load.
    expectedQuarantinedKeys: ['00000000-0000-4000-8000-000000000197'],
    schemas: null,
    fingerprint: null,
  },
  {
    schemaVersion: 2,
    fixture: '__fixtures__/input-queue-v2.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV2Schemas,
    fingerprint: '4ec13d6f5b06272a851f3d70d4309dfb1be6ba7cd92ccae0e221ab6ebe52518d',
  },
  {
    schemaVersion: 3,
    fixture: '__fixtures__/input-queue-v3.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV3Schemas,
    fingerprint: '81689f5026022fb71aaaf92ed3f24f3b7db13f7911d3912daf2f5da40f12cc0a',
  },
  {
    schemaVersion: 4,
    fixture: '__fixtures__/input-queue-v4.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV4Schemas,
    fingerprint: '818100d5ccd95018538c53bf8872d84e0f8303046ddb286ac0a398a124bf151c',
  },
  {
    schemaVersion: 5,
    fixture: '__fixtures__/input-queue-v5.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV5Schemas,
    fingerprint: 'a9d2ef1e0a7ebd4b5d9218c91a5e7fd51cab8ba296e13a15d5ef130e25ca5288',
  },
  {
    schemaVersion: 6,
    fixture: '__fixtures__/input-queue-v6.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV6Schemas,
    fingerprint: 'ffeb142007674ee9689f914cbe37ddcb2b8c5aebae84e6a4cfd562a24b775831',
  },
  {
    schemaVersion: 7,
    fixture: '__fixtures__/input-queue-v7.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV7Schemas,
    fingerprint: '44d03469d3827091cb9be6d43e6de3b2ab9eabb4134bb1571a659f8c63bb99d0',
  },
  {
    schemaVersion: 8,
    fixture: '__fixtures__/input-queue-v8.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV8Schemas,
    fingerprint: 'c712944bcb46840fc0d937eabf25ec1e9d7618d466a30b67a887b1f4129222a0',
  },
  {
    schemaVersion: 9,
    fixture: '__fixtures__/input-queue-v9.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV9Schemas,
    fingerprint: 'b011c919e4c486ea8c7ed6b7d69aaec0ac98effe510ea2cf807c80cef3c7bed6',
  },
  {
    schemaVersion: 10,
    fixture: '__fixtures__/input-queue-v10.json',
    expectedQuarantinedKeys: ['00000000-0000-4000-8000-000000000020'],
    schemas: inputQueueV10Schemas,
    fingerprint: 'b011c919e4c486ea8c7ed6b7d69aaec0ac98effe510ea2cf807c80cef3c7bed6',
  },
  {
    schemaVersion: 11,
    fixture: '__fixtures__/input-queue-v11.json',
    expectedQuarantinedKeys: ['00000000-0000-4000-8000-000000000020'],
    schemas: inputQueueV11Schemas,
    fingerprint: 'fa36d3c9126218e7827b974c5a849fde811edbc4e970520e98152b2c898c0f4c',
  },
  {
    schemaVersion: 12,
    fixture: '__fixtures__/input-queue-v12.json',
    expectedQuarantinedKeys: ['00000000-0000-4000-8000-000000000020'],
    schemas: inputQueueV12Schemas,
    fingerprint: '6206c12811b9d6c199769b3c6a402c8752abecebb868bb74d95383e44ff68f65',
  },
  {
    schemaVersion: 13,
    fixture: '__fixtures__/input-queue-v13.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV13Schemas,
    fingerprint: 'da6dfa47cb6105a8ea01b6405bc821ba4a203082c4a73092b7203e54259451b4',
  },
  {
    schemaVersion: 14,
    fixture: '__fixtures__/input-queue-v14.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV14Schemas,
    fingerprint: 'a1f108ec57da2448d4a04e95944aa040c0e7d1799cf149762cdd7657631cdcfa',
  },
  {
    schemaVersion: 15,
    fixture: '__fixtures__/input-queue-v15.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV15Schemas,
    fingerprint: 'd3fd04d1009ad0ae7e3f4b4f83e3efc08e185bdebb41c7a4e530daf1509bc115',
  },
  {
    schemaVersion: 16,
    fixture: '__fixtures__/input-queue-v16.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV16Schemas,
    fingerprint: 'f3b384352358c5c15270727c8d3a10cbaf503cc74425dfdfdf1281c20a7f8232',
  },
  {
    schemaVersion: 17,
    fixture: '__fixtures__/input-queue-v17.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV17Schemas,
    fingerprint: 'fa61456e19cddcb98ed288bb55957e5d129e8effa788bbaa059c24bd3107f4c3',
  },
  {
    schemaVersion: 18,
    fixture: '__fixtures__/input-queue-v18.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV18Schemas,
    fingerprint: '4b18a6536fb37aeaa4d79abc06c4b471ef2fd66f74a0bdcf8e7c5c7e1b00b591',
  },
  {
    schemaVersion: 19,
    fixture: '__fixtures__/input-queue-v19.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV19Schemas,
    fingerprint: 'b95034e9ec4d019a223bae57b51dfda38fd6e0c9a1978ad96b8fea30f73f1697',
  },
  {
    schemaVersion: 20,
    fixture: '__fixtures__/input-queue-v20.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV20Schemas,
    fingerprint: '8346af6bf0b25893210c56dfd8c7b78b12b1e40f112e15e87bc2143e4ea5223f',
  },
  {
    schemaVersion: 21,
    fixture: '__fixtures__/input-queue-v21.json',
    expectedQuarantinedKeys: [],
    schemas: inputQueueV21Schemas,
    fingerprint: 'e761da00ae2fbfe896b39aa99e4dfff263b9c6630f9e2f56fd4acdcc4fdfe6f6',
  },
  {
    schemaVersion: 22,
    fixture: null,
    expectedQuarantinedKeys: [],
    schemas: inputQueueV22Schemas,
    fingerprint: '077ba4abc33d332917cd461acc5b9ff10ee5394b812f50e7107943fea8d3e138',
  },
];
