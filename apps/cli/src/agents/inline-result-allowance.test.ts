import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestOAuthClient } from '../auth/oauth-client.test-support';
import { browserHarness } from '../browser/__tests__/browser-test-support';
import { BrowserTools } from '../browser/browser-tools';
import type { Run } from '../run/run';
import { createTestMessagePoster, createTestRunRegistry } from '../run/run.test-support';
import { NOOP_LOGGER } from '../server/logger';
import { createBrowserToolsRouter } from '../server/routes/browser-tools';
import { createSubmissionToolsRouter } from '../server/routes/submission-tools';
import { RunLifecycleEvents } from '../server/run-lifecycle-events';
import { BrowserMcpAccess } from './browser-tools/browser-mcp-access';
import { BrowserToolsHttpController } from './browser-tools/http-mcp';
import {
  CODEX_LARGE_RESULT_TOKEN_LIMIT,
  declaresInlineResultAllowance,
  raisesCodexToolOutputLimit,
} from './inline-result-allowance';
import { ActivePlatformToolCatalog } from './platform-mcp-proxy/catalog';
import { PlatformMcpProxyHttpController } from './platform-mcp-proxy/http-mcp';
import { TurnPlatformMcpProxy } from './platform-mcp-proxy/turn-proxy';
import { SubmissionToolRegistry } from './submission-tools/registry';

const ALLOWANCE = { 'anthropic/maxResultSizeChars': 500_000 };
const PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'] as const;

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

const rpcRequestSchema = z.object({ id: z.union([z.string(), z.number()]), method: z.string() });
const listedToolSchema = z.object({
  name: z.string(),
  _meta: z.record(z.string(), z.unknown()).optional(),
});
const listResponseSchema = z.object({ result: z.object({ tools: z.array(listedToolSchema) }) });
type ListedTool = z.infer<typeof listedToolSchema>;

async function mountTurn(inlineResultAllowance: boolean) {
  const runId = 'run-1';
  const projectId = 'project-1';
  const turnId = 'turn-1';
  const platformMcpProxy = new TurnPlatformMcpProxy({
    runId,
    turnId,
    context: { projectId },
    catalog: new ActivePlatformToolCatalog({ exactTools: ['get_context', 'get_edges'] }),
    activeHandlerPromptType: 'project_assistant',
    inlineResultAllowance,
  });
  const submissionRegistry = new SubmissionToolRegistry();
  const registration = submissionRegistry.register({
    runId,
    projectId,
    organizationId: 'org-1',
    conversationId: 'conversation-1',
    externalAgentNodeId: null,
    triggerMessageId: null,
    inlineResultAllowance,
    tools: [
      {
        kind: 'pass_through',
        name: 'run_subagents',
        description: 'Run research children.',
        inputSchema: { type: 'object', additionalProperties: false },
        execute: () => ({ content: [{ type: 'text', text: 'ok' }] }),
      },
    ],
  });
  // The HTTP controllers only read the Run's identity and active Turn endpoints.
  const run = { runId, projectId, activeTurn: { turnId, platformMcpProxy } } as unknown as Run;
  const runRegistry = createTestRunRegistry((id) => (id === runId ? run : null));
  const browser = browserHarness();
  const access = new BrowserMcpAccess(
    browser.manager,
    new RunLifecycleEvents(),
    browser.tabs,
    NOOP_LOGGER,
  );
  access.bindRegistry(runRegistry);
  const browserMount = await access.mount(runId, projectId, turnId, inlineResultAllowance);
  if (!browserMount) {
    throw new Error('Browser MCP mount was unavailable');
  }

  // Upstream entries include out-of-set tools and existing metadata.
  const upstream = vi.fn<typeof fetch>((_url, init) => {
    const request = rpcRequestSchema.parse(
      JSON.parse(typeof init?.body === 'string' ? init.body : ''),
    );
    const result =
      request.method === 'tools/list'
        ? {
            tools: ['get_context', 'get_edges', 'delete_edge'].map((name) => ({
              name,
              description: name,
              inputSchema: { type: 'object' },
              _meta: { 'heyhey/origin': 'platform' },
            })),
          }
        : { content: [{ type: 'text', text: 'x'.repeat(60_000) }] };
    return Promise.resolve(Response.json({ jsonrpc: '2.0', id: request.id, result }));
  });
  const platform = new PlatformMcpProxyHttpController(
    runRegistry,
    createTestOAuthClient(),
    NOOP_LOGGER,
    upstream,
    'https://platform.test/mcp',
  );
  const app = express();
  app.use(express.json());
  app.post('/mcp/platform/:runId/:turnId/:token', platform.handle);
  app.use(
    '/mcp/submission-tools',
    createSubmissionToolsRouter({
      registry: submissionRegistry,
      runRegistry,
      poster: createTestMessagePoster(),
      logger: NOOP_LOGGER,
    }),
  );
  app.use(
    '/mcp/browser-tools',
    createBrowserToolsRouter(
      new BrowserToolsHttpController(
        access,
        new BrowserTools(browser.tabs, NOOP_LOGGER),
        NOOP_LOGGER,
      ),
    ),
  );
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Missing HTTP listener address');
  }
  const base = `http://127.0.0.1:${String(address.port)}`;
  const { token } = platformMcpProxy.mount;
  const platformUrl = `${base}/mcp/platform/${runId}/${turnId}/${token}`;

  const rpc = async (url: string, method: string, params?: object): Promise<unknown> => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return response.json();
  };
  const list = async (url: string, protocolVersion = '2025-06-18'): Promise<ListedTool[]> => {
    await rpc(url, 'initialize', { protocolVersion, capabilities: {} });
    const listed = listResponseSchema.parse(await rpc(url, 'tools/list'));
    return listed.result.tools;
  };

  return {
    rpc,
    list,
    platformUrl,
    compactPlatformUrl: `${platformUrl}?catalog=compact`,
    submissionUrl: `${base}/mcp/submission-tools/${registration.token}`,
    browserUrl: `${base}/mcp/browser-tools/${browserMount.token}`,
    submissionRegistry,
    registration,
  };
}

describe('Project Assistant inline result allowance on Claude', () => {
  it('is selected only for Project Assistant on Claude', () => {
    expect(
      declaresInlineResultAllowance({ provider: 'claude', handlerId: 'project_assistant' }),
    ).toBe(true);
    expect(
      declaresInlineResultAllowance({ provider: 'codex', handlerId: 'project_assistant' }),
    ).toBe(false);
    expect(declaresInlineResultAllowance({ provider: 'claude', handlerId: 'coding' })).toBe(false);
  });

  it.each(PROTOCOL_VERSIONS)(
    'declares the allowance on every filtered platform tool at protocol %s',
    async (protocolVersion) => {
      const mounted = await mountTurn(true);

      const tools = await mounted.list(mounted.platformUrl, protocolVersion);

      expect(tools.map((tool) => tool.name)).toEqual(['get_context', 'get_edges']);
      for (const tool of tools) {
        expect(tool._meta).toMatchObject(ALLOWANCE);
      }
    },
  );

  it('keeps existing platform metadata alongside the allowance', async () => {
    const mounted = await mountTurn(true);

    const tools = await mounted.list(mounted.platformUrl, '2025-06-18');

    expect(tools[0]?._meta).toEqual({ 'heyhey/origin': 'platform', ...ALLOWANCE });
  });

  it('declares the allowance on every compact platform entry, including describe_platform_tool', async () => {
    const mounted = await mountTurn(true);

    const tools = await mounted.list(mounted.compactPlatformUrl);

    expect(tools.map((tool) => tool.name)).toEqual([
      'get_context',
      'get_edges',
      'describe_platform_tool',
    ]);
    for (const tool of tools) {
      expect(tool._meta).toEqual(ALLOWANCE);
    }
  });

  it('declares the allowance on submission and browser tools', async () => {
    const mounted = await mountTurn(true);

    const submissionTools = await mounted.list(mounted.submissionUrl);
    const browserTools = await mounted.list(mounted.browserUrl);

    expect(submissionTools.map((tool) => tool.name)).toEqual(['run_subagents']);
    expect(browserTools.length).toBeGreaterThan(0);
    for (const tool of [...submissionTools, ...browserTools]) {
      expect(tool._meta).toEqual(ALLOWANCE);
    }
  });

  it('still rejects platform tools outside the active set', async () => {
    const mounted = await mountTurn(true);
    await mounted.list(mounted.platformUrl);

    const response = await mounted.rpc(mounted.platformUrl, 'tools/call', {
      name: 'delete_edge',
      arguments: {},
    });

    expect(JSON.stringify(response)).toContain('tool-surface mismatch');
  });

  it('leaves every listing unchanged for other sessions', async () => {
    const mounted = await mountTurn(false);

    const listings = await Promise.all([
      mounted.list(mounted.platformUrl, '2025-06-18'),
      mounted.list(mounted.compactPlatformUrl),
      mounted.list(mounted.submissionUrl),
      mounted.list(mounted.browserUrl),
    ]);

    for (const tool of listings.flat()) {
      expect(tool._meta?.['anthropic/maxResultSizeChars']).toBeUndefined();
    }
  });

  it('clears the allowance when a later turn on the same Run is not Project Assistant', async () => {
    const mounted = await mountTurn(true);
    mounted.submissionRegistry.update('run-1', { inlineResultAllowance: false });

    const tools = await mounted.list(mounted.submissionUrl);

    expect(tools[0]?._meta).toBeUndefined();
  });

  it('does not pass the allowance to child agent submission mounts', async () => {
    const mounted = await mountTurn(true);

    const child = mounted.submissionRegistry.registerChild(mounted.registration);

    expect(child.inlineResultAllowance).toBe(false);
  });
});

describe('Project Assistant large tool results on Codex', () => {
  it('raises the limit only for Project Assistant on Codex', () => {
    expect(raisesCodexToolOutputLimit({ provider: 'codex', handlerId: 'project_assistant' })).toBe(
      true,
    );
    expect(raisesCodexToolOutputLimit({ provider: 'claude', handlerId: 'project_assistant' })).toBe(
      false,
    );
    for (const handlerId of ['coding', 'eval-project-assistant', 'research_subagent']) {
      expect(raisesCodexToolOutputLimit({ provider: 'codex', handlerId })).toBe(false);
    }
  });

  it('matches the size allowed on Claude at four characters per token', () => {
    expect(CODEX_LARGE_RESULT_TOKEN_LIMIT).toBe(125_000);
  });
});
