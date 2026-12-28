import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterEach, expect, it } from 'vitest';
import { StructuredServerLogger } from '../logger';
import { RunAttachmentStore } from '../run-attachment-store';
import { createRunMediaRouter } from './run-media';

const runId = '44444444-4444-4444-8444-444444444444';
const otherRunId = '55555555-5555-4555-8555-555555555555';
const origin = 'https://allowed.test';
const video = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('x'.repeat(996))]);

const servers: Server[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await Promise.all(directories.splice(0).map((dir) => fs.rm(dir, { recursive: true })));
});

const start = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'run-media-'));
  directories.push(root);
  // The real store sits in a dot folder, which static file helpers refuse by default.
  const baseDir = path.join(root, '.heyhey');
  const store = new RunAttachmentStore(baseDir);
  const keep = async (fileName: string, bytes: Buffer) => {
    const source = path.join(root, fileName);
    await fs.writeFile(source, bytes);
    return store.copyIn(runId, source);
  };
  const logs: string[] = [];
  const app = express();
  app.use(
    '/api/local/runs',
    createRunMediaRouter({
      allowedOrigins: [origin],
      keyPairStore: { loadCurrentMachineId: async () => 'machine' },
      attachmentStore: store,
      logger: new StructuredServerLogger({
        minLevel: 'debug',
        writeLine: (line) => logs.push(line),
      }),
    }),
  );
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Missing address');
  }
  const read = (
    mediaId: string,
    { run = runId, machineId = 'machine', headers = { origin } as Record<string, string> } = {},
  ) =>
    fetch(
      `http://127.0.0.1:${address.port}/api/local/runs/${run}/media/${mediaId}?machineId=${machineId}`,
      { headers },
    );
  return { baseDir, keep, read, logs };
};

it('serves a kept video whole and by byte range, so it can seek', async () => {
  const cli = await start();
  const mediaId = await cli.keep('checkout (failed).webm', video);

  const whole = await cli.read(mediaId);
  expect(whole.status).toBe(200);
  expect(whole.headers.get('content-type')).toBe('video/webm');
  expect(whole.headers.get('access-control-allow-origin')).toBe(origin);
  expect(Buffer.from(await whole.arrayBuffer())).toEqual(video);

  const part = await cli.read(mediaId, { headers: { origin, range: 'bytes=500-509' } });
  expect(part.status).toBe(206);
  expect(part.headers.get('content-range')).toBe('bytes 500-509/1000');
  expect((await part.arrayBuffer()).byteLength).toBe(10);

  const outside = await cli.read(mediaId, { headers: { origin, range: 'bytes=5000-' } });
  expect(outside.status).toBe(416);
});

it('refuses a page it does not trust, a missing origin and another computer', async () => {
  const cli = await start();
  const mediaId = await cli.keep('checkout.webm', video);

  const refusals = [
    {
      response: await cli.read(mediaId, { headers: { origin: 'https://evil.test' } }),
      status: 403,
    },
    { response: await cli.read(mediaId, { headers: {} }), status: 403 },
    { response: await cli.read(mediaId, { machineId: 'other' }), status: 409 },
    { response: await cli.read('not-an-id'), status: 400 },
  ];
  for (const { response, status } of refusals) {
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ operation: 'run.media.read', status: 'error' });
  }
});

it('says a file is not available when it was deleted, belongs to another Run or is not media', async () => {
  const cli = await start();
  const deleted = await cli.keep('gone.webm', video);
  await fs.rm(path.join(cli.baseDir, 'run-attachments', runId, deleted), { recursive: true });
  const kept = await cli.keep('kept.webm', video);
  const page = await cli.keep('page.png', Buffer.from('<script>alert(1)</script>'));

  for (const response of [
    await cli.read(deleted),
    await cli.read(kept, { run: otherRunId }),
    await cli.read(page),
  ]) {
    expect(response.status).toBe(404);
    const body = await response.text();
    expect(JSON.parse(body).error.code).toBe('MEDIA_NOT_FOUND');
    expect(body).not.toContain(cli.baseDir);
  }
  expect(cli.logs.join('')).toContain('not_stored');
  expect(cli.logs.join('')).toContain('not_media');
});
