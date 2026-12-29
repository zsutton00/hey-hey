import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import decodeWebp from '@jsquash/webp/decode.js';
import encodeJpeg, { init as loadJpegEncoder } from '@jsquash/jpeg/encode.js';
import { ActivePlatformToolCatalog } from '../catalog';
import { PlatformMcpForwarder } from '../forwarder';
import { PlatformMcpProxySession, type JsonObject, type JsonValue } from '../session';
import { createTestOAuthClient } from '../../../auth/oauth-client.test-support';
import { RunAttachmentStore } from '../../../server/run-attachment-store';
import { NOOP_LOGGER } from '../../../server/logger';

const LIMIT = 1_000_000;
const runId = randomUUID();

/** A real RGBA PNG of random pixels, which barely compresses, with a transparent left half. */
const noisyPng = (width: number, height: number): Buffer => {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = randomBytes((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    rows[row] = 0;
    for (let x = 0; x < width; x += 1) {
      rows[row + 1 + x * 4 + 3] = x < width / 2 ? 0 : 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

/** A real JPEG whose camera metadata says to rotate it a quarter turn. */
const rotatedJpeg = async (width: number, height: number): Promise<Buffer> => {
  const wasm = createRequire(__filename).resolve('@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm');
  await loadJpegEncoder(await WebAssembly.compile(new Uint8Array(await fs.readFile(wasm))));
  const pixels = new Uint8ClampedArray(randomBytes(width * height * 4));
  const image = { data: pixels, width, height, colorSpace: 'srgb' as const };
  const jpeg = Buffer.from(await encodeJpeg(image, { quality: 100 }));
  const orientation6 = Buffer.from(
    'ffe10022457869660000' + '4d4d002a00000008' + '0001011200030000000100060000' + '00000000',
    'hex',
  );
  return Buffer.concat([jpeg.subarray(0, 2), orientation6, jpeg.subarray(2)]);
};

describe('naming an image file as section content', () => {
  let directory: string;
  let attachments: RunAttachmentStore;

  beforeAll(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-file-test-'));
    attachments = new RunAttachmentStore(directory);
  });

  afterAll(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const save = async (name: string, bytes: Buffer): Promise<string> => {
    const filePath = path.join(directory, name);
    await fs.writeFile(filePath, bytes);
    return filePath;
  };

  const call = async (toolName: string, args: JsonObject) => {
    const forwarder = new PlatformMcpForwarder({
      oauthClient: createTestOAuthClient(),
      logger: NOOP_LOGGER,
      fetchImpl: vi.fn<typeof fetch>(),
      endpointUrl: 'https://api.test/mcp',
    });
    const forward = vi.spyOn(forwarder, 'forward').mockImplementation(async (request) => ({
      jsonrpc: '2.0',
      id: request.id,
      result: { content: [{ type: 'text', text: JSON.stringify({ status: 'proposed' }) }] },
    }));
    const session = new PlatformMcpProxySession(
      {
        runId,
        turnId: 'turn-1',
        context: { projectId: 'project-1' },
        catalog: new ActivePlatformToolCatalog({ useCase: 'general' }),
        activeHandlerPromptType: 'entity_conversation',
        active: true,
        attachments,
      },
      forwarder,
    );
    const response = await session.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    });
    return {
      sent: forward.mock.calls[0]?.[0].params?.['arguments'],
      result: JSON.stringify(response.body),
      forward,
    };
  };

  const section = (imageFile: JsonObject): JsonObject => ({
    key: 'screenshot',
    content: { imageFile },
  });

  const sentImage = (sent: JsonValue | undefined) =>
    (
      sent as {
        sections: Array<{
          content: { mimeType: string; data: string; resizedFrom?: object };
        }>;
      }
    ).sections[0]!.content;

  it.each([
    ['image/png', noisyPng(8, 8)],
    ['image/jpeg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64)])],
    [
      'image/webp',
      Buffer.from(
        'UklGRj4AAABXRUJQVlA4IDIAAAAwAgCdASoCAAIAAgA0JaACdLoB+AADIPHOYAD++5+ul/n2n/U+q56/f/G7cYb70AAAAA==',
        'base64',
      ),
    ],
  ])('sends a %s file within the limit byte for byte', async (mimeType, bytes) => {
    const filePath = await save(`small-${mimeType.split('/')[1]}`, bytes);
    const { sent, result } = await call('create_work_item', {
      name: 'With image',
      sections: [section({ path: filePath })],
    });

    expect(sentImage(sent)).toEqual({ mimeType, data: bytes.toString('base64') });
    expect(result).not.toContain('imageNotices');
  });

  it('resolves references in JSON-text sections and change-set operations', async () => {
    const bytes = noisyPng(8, 8);
    const filePath = await save('text.png', bytes);
    const image = { mimeType: 'image/png', data: bytes.toString('base64') };

    const created = await call('create_work_item', {
      sections: JSON.stringify([section({ path: filePath })]),
    });
    const updated = await call('update_proposal', {
      updates: {
        operations: [{ op: 'section.replace', ...section({ path: filePath }) }],
      },
    });

    expect(created.sent).toEqual({ sections: [{ key: 'screenshot', content: image }] });
    expect(updated.sent).toEqual({
      updates: { operations: [{ op: 'section.replace', key: 'screenshot', content: image }] },
    });
  });

  it('shrinks an oversized PNG, keeps transparency and says it was resized', async () => {
    const bytes = noisyPng(900, 700);
    expect(bytes.length).toBeGreaterThan(2_000_000);
    const filePath = await save('large.png', bytes);

    const { sent, result } = await call('edit_work_item', {
      sections: [section({ path: filePath })],
    });
    const image = sentImage(sent);
    const shrunk = Buffer.from(image.data, 'base64');
    const decoded = await decodeWebp(new Uint8Array(shrunk).buffer);

    expect(image.mimeType).toBe('image/webp');
    expect(shrunk.length).toBeLessThanOrEqual(LIMIT);
    expect(image.resizedFrom).toEqual({ mimeType: 'image/png', bytes: bytes.length });
    expect(decoded.data[3]).toBe(0);
    expect(decoded.data[(decoded.width - 1) * 4 + 3]).toBe(255);
    expect(result).toContain('was resized from');
    expect(result).not.toContain(image.data.slice(0, 64));
  }, 60_000);

  it('keeps a large image byte for byte on a local install and says it is large', async () => {
    vi.stubEnv('HEYHEY_LOCAL_APPLICATION', 'true');
    const bytes = noisyPng(1300, 1200);
    expect(bytes.length).toBeGreaterThan(5_000_000);
    const filePath = await save('local-large.png', bytes);

    const { sent, result } = await call('create_work_item', {
      sections: [section({ path: filePath })],
    });

    expect(sentImage(sent)).toEqual({ mimeType: 'image/png', data: bytes.toString('base64') });
    expect(result).toContain('kept at full size');
  });

  it('keeps the camera rotation of a shrunk JPEG', async () => {
    const bytes = await rotatedJpeg(1200, 800);
    expect(bytes.length).toBeGreaterThan(LIMIT);
    const filePath = await save('rotated.jpg', bytes);

    const { sent } = await call('create_work_item', {
      sections: [section({ path: filePath })],
    });
    const decoded = await decodeWebp(
      new Uint8Array(Buffer.from(sentImage(sent).data, 'base64')).buffer,
    );

    expect(decoded.height).toBeGreaterThan(decoded.width);
  }, 60_000);

  it('tells apart two Run attachments with the same file name', async () => {
    const first = noisyPng(4, 4);
    const second = noisyPng(6, 6);
    const signal = new AbortController().signal;
    await attachments.save(runId, 'shot.png', first, signal);
    const { attachmentId } = await attachments.save(runId, 'shot.png', second, signal);

    const { sent } = await call('create_work_item', {
      sections: [section({ attachmentId })],
    });

    expect(sentImage(sent).data).toBe(second.toString('base64'));
  });

  it('rejects a bad image with its cause and forwards nothing', async () => {
    const otherRun = await attachments.save(
      randomUUID(),
      'shot.png',
      noisyPng(4, 4),
      new AbortController().signal,
    );
    const text = await save('notes.txt', Buffer.from('not an image'));
    const broken = await save(
      'broken.png',
      Buffer.concat([noisyPng(4, 4).subarray(0, 8), randomBytes(LIMIT)]),
    );
    const huge = await save('huge.png', Buffer.alloc(0));
    await fs.truncate(huge, 26 * 1024 * 1024);
    const locked = await save('locked.png', noisyPng(4, 4));
    await fs.chmod(locked, 0o000);

    const cases: Array<[JsonObject, string]> = [
      [{ path: 'relative.png' }, 'must be absolute'],
      [{ path: path.join(directory, 'absent.png') }, 'No file exists'],
      [{ path: directory }, 'not a regular file'],
      [{ path: locked }, 'could not be read'],
      [{ path: huge }, 'over the 25 MiB limit'],
      [{ path: text }, 'not a PNG, JPEG, or WebP'],
      [{ attachmentId: otherRun.attachmentId }, 'No file with that attachment ID'],
      [{ path: broken }, 'could not be shrunk'],
      [{ path: text, attachmentId: randomUUID() }, 'exactly one'],
    ];
    for (const [reference, message] of cases) {
      const { result, forward } = await call('create_work_item', {
        sections: [section(reference)],
      });
      expect(result).toContain(message);
      expect(result).toContain('screenshot');
      expect(forward).not.toHaveBeenCalled();
    }
  }, 60_000);
});
