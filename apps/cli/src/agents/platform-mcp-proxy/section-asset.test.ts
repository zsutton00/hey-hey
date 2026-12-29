import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivePlatformToolCatalog } from './catalog';
import { PlatformMcpForwarder } from './forwarder';
import { PlatformMcpProxySession, type JsonRpcRequest, type JsonValue } from './session';
import {
  SECTION_ASSET_TOOL,
  SectionAssetStore,
  sectionAssetRunDirectory,
} from './section-asset-store';
import { createTestOAuthClient } from '../../auth/oauth-client.test-support';
import { RunLifecycleEvents } from '../../server/run-lifecycle-events';
import { NOOP_LOGGER } from '../../server/logger';
import { codingPlanHandler } from '../coding-plan/coding-plan.handler';
import { implementHandler } from '../implement/implement.handler';

// Real images, as the API returns them: a 2x2 PNG and a 2x2 lossy WebP.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4zwAE/xkgFAAb8gP91pbyKwAAAABJRU5ErkJggg==';
const WEBP =
  'UklGRj4AAABXRUJQVlA4IDIAAAAwAgCdASoCAAIAAgA0JaACdLoB+AADIPHOYAD++5+ul/n2n/U+q56/f/G7cYb70AAAAA==';

const imageResult = (data: string, mimeType: string, sizeBytes?: number): JsonValue => ({
  content: [
    { type: 'image', data, mimeType },
    {
      type: 'text',
      text: JSON.stringify({
        mimeType,
        sizeBytes: sizeBytes ?? Buffer.from(data, 'base64').length,
      }),
    },
  ],
});

const callRequest = (name = SECTION_ASSET_TOOL): JsonRpcRequest => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: {
    name,
    arguments: { workItemId: '00000000-0000-4000-8000-000000000010', sectionKey: 'concept_art' },
  },
});

const catalogFor = (handler: typeof implementHandler | typeof codingPlanHandler | null) =>
  handler
    ? new ActivePlatformToolCatalog({
        ...(handler.mcpToolUseCase ? { useCase: handler.mcpToolUseCase } : {}),
        additionalTools: handler.additionalAllowedTools ?? [],
      })
    : new ActivePlatformToolCatalog({ useCase: 'general' });

describe('get_section_asset through the local tool proxy', () => {
  let baseDir: string;
  let store: SectionAssetStore;
  let lifecycle: RunLifecycleEvents;

  beforeEach(async () => {
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'section-assets-test-'));
    lifecycle = new RunLifecycleEvents();
    store = new SectionAssetStore(baseDir, NOOP_LOGGER);
    store.subscribe(lifecycle);
  });

  afterEach(async () => {
    store.dispose();
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  const sessionFor = (
    runId: string,
    upstream: JsonValue,
    handler: typeof implementHandler | typeof codingPlanHandler | null = implementHandler,
  ) => {
    const forwarder = new PlatformMcpForwarder({
      oauthClient: createTestOAuthClient(),
      logger: NOOP_LOGGER,
      fetchImpl: vi.fn<typeof fetch>(),
      endpointUrl: 'https://api.test/mcp',
    });
    const forward = vi.spyOn(forwarder, 'forward').mockImplementation(async (request) =>
      request.method === 'tools/list'
        ? {
            jsonrpc: '2.0',
            id: request.id,
            result: {
              tools: [
                { name: SECTION_ASSET_TOOL, inputSchema: { type: 'object' } },
                { name: 'get_full_entity', inputSchema: { type: 'object' } },
              ],
            },
          }
        : { jsonrpc: '2.0', id: request.id, result: upstream },
    );
    const session = new PlatformMcpProxySession(
      {
        runId,
        turnId: 'turn-1',
        context: { projectId: 'project-1' },
        catalog: catalogFor(handler),
        activeHandlerPromptType: handler?.promptType ?? 'entity_conversation',
        active: true,
        sectionAssets: store,
      },
      forwarder,
    );
    return { session, forward };
  };

  const filesIn = async (runId: string): Promise<string[]> =>
    fs.readdir(sectionAssetRunDirectory(baseDir, runId)).catch(() => []);

  // A plain JSON copy of the response the agent would receive.
  const bodyOf = (response: { body?: unknown }) => JSON.parse(JSON.stringify(response.body));

  const toolText = (body: unknown): string =>
    (body as { result: { content: Array<{ text: string }> } }).result.content[0]?.text ?? '';

  it.each([
    ['implementing', implementHandler, PNG, 'image/png', '.png'],
    ['planning', codingPlanHandler, WEBP, 'image/webp', '.webp'],
  ] as const)(
    'gives a %s session a private file holding exactly the saved image',
    async (_name, handler, data, mimeType, extension) => {
      const { session } = sessionFor('run-a', imageResult(data, mimeType), handler);

      const response = await session.handle(callRequest());

      const body = JSON.stringify(response.body);
      expect(body).not.toContain(data.slice(0, 16));
      const returned = JSON.parse(toolText(response.body)) as {
        path: string;
        mimeType: string;
        sizeBytes: number;
      };
      const saved = Buffer.from(data, 'base64');
      expect(Object.keys(returned).sort()).toEqual(['mimeType', 'path', 'sizeBytes']);
      expect(returned).toMatchObject({ mimeType, sizeBytes: saved.length });
      expect(returned.path.startsWith(sectionAssetRunDirectory(baseDir, 'run-a'))).toBe(true);
      expect(returned.path.endsWith(extension)).toBe(true);
      expect(await fs.readFile(returned.path)).toEqual(saved);
      if (process.platform !== 'win32') {
        expect((await fs.stat(returned.path)).mode & 0o777).toBe(0o600);
        expect((await fs.stat(path.dirname(returned.path))).mode & 0o777).toBe(0o700);
      }
    },
  );

  it('writes a new file for every request', async () => {
    const { session } = sessionFor('run-a', imageResult(PNG, 'image/png'));

    const first = JSON.parse(toolText((await session.handle(callRequest())).body)).path;
    const second = JSON.parse(toolText((await session.handle(callRequest())).body)).path;

    expect(first).not.toBe(second);
    expect(await filesIn('run-a')).toHaveLength(2);
  });

  it('passes a refusal from Hey Hey through and writes no file', async () => {
    const refusal = {
      isError: true,
      content: [{ type: 'text', text: 'That image section is empty.' }],
    };
    const { session } = sessionFor('run-a', refusal);

    const response = await session.handle(callRequest());

    expect(toolText(response.body)).toBe('That image section is empty.');
    expect(await filesIn('run-a')).toEqual([]);
  });

  it.each([
    ['no image', { content: [{ type: 'text', text: '{"mimeType":"image/png","sizeBytes":70}' }] }],
    ['a size that does not match the bytes', imageResult(PNG, 'image/png', 999)],
    [
      'a type the CLI does not write',
      {
        content: [
          { type: 'image', data: PNG, mimeType: 'image/gif' },
          { type: 'text', text: '{"mimeType":"image/gif","sizeBytes":70}' },
        ],
      },
    ],
  ])('turns a result with %s into a safe error and writes no file', async (_case, result) => {
    const { session } = sessionFor('run-a', result as JsonValue);

    const response = await session.handle(callRequest());

    expect(bodyOf(response).result.isError).toBe(true);
    expect(JSON.stringify(response.body)).not.toContain(PNG.slice(0, 16));
    expect(await filesIn('run-a')).toEqual([]);
  });

  it('neither lists nor accepts the tool outside a coding session', async () => {
    const { session, forward } = sessionFor('run-a', imageResult(PNG, 'image/png'), null);

    const listed = await session.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const called = await session.handle(callRequest());

    const names = bodyOf(listed).result.tools.map(({ name }: { name: string }) => name);
    expect(names).toContain('get_full_entity');
    expect(names).not.toContain(SECTION_ASSET_TOOL);
    expect(toolText(called.body)).toContain('tool-surface mismatch');
    expect(forward).toHaveBeenCalledTimes(1);
    expect(await filesIn('run-a')).toEqual([]);
  });

  it.each([
    ['goes idle', () => lifecycle.publishRunRemoved('run-a', 'idle')],
    ['finishes', () => lifecycle.publishRunFinished('run-a')],
  ])(
    "deletes only that session's copies when it %s, and a later request writes a new file",
    async (_when, end) => {
      const a = sessionFor('run-a', imageResult(PNG, 'image/png')).session;
      const b = sessionFor('run-b', imageResult(PNG, 'image/png')).session;
      const aPath = JSON.parse(toolText((await a.handle(callRequest())).body)).path;
      const bPath = JSON.parse(toolText((await b.handle(callRequest())).body)).path;

      end();

      await vi.waitFor(async () => expect(await filesIn('run-a')).toEqual([]));
      expect(await fs.readFile(bPath)).toEqual(Buffer.from(PNG, 'base64'));
      const resumed = sessionFor('run-a', imageResult(PNG, 'image/png')).session;
      const afterResume = JSON.parse(toolText((await resumed.handle(callRequest())).body)).path;
      expect(afterResume).not.toBe(aPath);
      expect(await fs.readFile(afterResume)).toEqual(Buffer.from(PNG, 'base64'));
    },
  );

  it('clears copies left behind by an earlier CLI process when it starts', async () => {
    const leftover = sectionAssetRunDirectory(baseDir, 'crashed-run');
    await fs.mkdir(leftover, { recursive: true });
    await fs.writeFile(path.join(leftover, 'old.png'), Buffer.from(PNG, 'base64'));

    const restarted = new SectionAssetStore(baseDir, NOOP_LOGGER);

    await vi.waitFor(() => expect(fs.access(leftover)).rejects.toThrow());
    restarted.dispose();
  });
});
