import { randomUUID } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  Logger,
  type Provider,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  APP_GUARD,
  DiscoveryModule,
  DiscoveryService,
  MetadataScanner,
} from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  MCP_TOOL_METADATA_KEY,
  McpModule,
  McpTransportType,
} from '@rekog/mcp-nest';
import type { Request } from 'express';
import type { AddressInfo } from 'node:net';
import { ProjectAccessService } from '../../auth/services/project-access.service';
import { ProjectResourceAccessService } from '../../auth/services/project-resource-access.service';
import { PrismaService } from '../../prisma/prisma.service';
import { HintService } from '../../services/hints/hint.service';
import { AGENT_READ_TOOLS } from '../agent-tool-project-role.gate';
import { McpServerModule } from '../mcp-server.module';

const PROJECT = randomUUID();
const ORGANIZATION = randomUUID();
const ITEM = randomUUID();

type Role = 'VIEWER' | 'MEMBER';
type Tool = {
  name: string;
  call: (params: object, context: object, request: Request) => Promise<unknown>;
};

const headersFor = (role: Role) => ({
  'x-test-user': role,
  'x-project-id': PROJECT,
  'x-service-id': ITEM,
  authorization: 'Bearer test',
});

const userFor = (role: unknown) => ({
  userId: role,
  currentOrgId: ORGANIZATION,
});

class TestUserGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp().getRequest<Request>();
    Object.assign(http, { user: userFor(http.headers['x-test-user']) });
    return true;
  }
}

describe('project roles on agent tools', () => {
  const retireHint = jest.fn(async () => undefined);
  let app: INestApplication;
  let warnings: jest.SpyInstance;
  let tools: Tool[];

  beforeAll(async () => {
    const providers: Provider[] = Reflect.getMetadata(
      'providers',
      McpServerModule,
    );
    const module = await Test.createTestingModule({
      imports: [
        McpModule.forRoot({
          name: 'test',
          version: '1.0.0',
          transport: [McpTransportType.STREAMABLE_HTTP],
        }),
        DiscoveryModule,
      ],
      providers: [
        ...providers,
        ProjectAccessService,
        {
          provide: PrismaService,
          useValue: {
            db: {
              project: {
                findFirst: async ({
                  where,
                }: {
                  where: { members: { some: { userId: string } } };
                }) => ({ members: [{ role: where.members.some.userId }] }),
              },
            },
          },
        },
        {
          provide: ProjectResourceAccessService,
          useValue: { findOwningProject: async () => ({ projectId: PROJECT }) },
        },
        {
          provide: ConfigService,
          useValue: new ConfigService({ MCP_SHUTDOWN_TIMEOUT_MS: 0 }),
        },
        { provide: HintService, useValue: { retireHint } },
        { provide: APP_GUARD, useClass: TestUserGuard },
      ],
    })
      .useMocker(() => ({}))
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');

    const scanner = new MetadataScanner();
    tools = module
      .get(DiscoveryService)
      .getProviders()
      .filter(({ instance, metatype }) => metatype && instance)
      .flatMap(({ instance }) =>
        scanner.getAllMethodNames(instance).flatMap((method) => {
          const tool = Reflect.getMetadata(
            MCP_TOOL_METADATA_KEY,
            instance[method],
          );
          return tool
            ? [{ name: tool.name, call: instance[method].bind(instance) }]
            : [];
        }),
      );
  });

  beforeEach(() => {
    retireHint.mockClear();
    warnings = jest.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
    for (const level of ['log', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockReturnValue(undefined);
    }
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    // Agent sessions hold their event stream open.
    app?.getHttpServer().closeAllConnections();
    await app?.close();
  });

  /** The operations refused for the caller's role while one tool runs. */
  const denialsWhen = async (role: Role, tool: Tool): Promise<unknown[]> => {
    warnings.mockClear();
    const request = { headers: headersFor(role), user: userFor(role) };
    // Only the role check is under test, so a tool may fail on stubbed services.
    await tool
      .call({ hintId: ITEM }, {}, request as unknown as Request)
      .catch(() => undefined);
    return warnings.mock.calls
      .filter(([message]) => message === 'Project role denied')
      .map(([, details]): unknown => details);
  };

  it('refuses a VIEWER every tool that is not a read, and a MEMBER none', async () => {
    const names = tools.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining([...AGENT_READ_TOOLS]));

    const changes = tools.filter(({ name }) => !AGENT_READ_TOOLS.has(name));
    expect(changes.length).toBeGreaterThan(15);
    for (const tool of changes) {
      expect(await denialsWhen('VIEWER', tool)).toEqual([
        {
          userId: 'VIEWER',
          projectId: PROJECT,
          role: 'VIEWER',
          capability: 'changeProjectContent',
          operation: `MCP ${tool.name}`,
        },
      ]);
      expect(await denialsWhen('MEMBER', tool)).toEqual([]);
    }
  });

  it('refuses a VIEWER in a real agent session with a reason, before the tool runs', async () => {
    const deleteHintAs = async (role: Role) => {
      const { port } = app.getHttpServer().address() as AddressInfo;
      const client = new Client({ name: 'test', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${port}/mcp`),
          { requestInit: { headers: headersFor(role) } },
        ),
      );
      try {
        return await client.callTool({
          name: 'delete_hint',
          arguments: { hintId: ITEM },
        });
      } finally {
        await client.close();
      }
    };

    const refused = await deleteHintAs('VIEWER');
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain('role in the project');
    expect(retireHint).not.toHaveBeenCalled();

    const allowed = await deleteHintAs('MEMBER');
    expect(allowed.isError).toBeFalsy();
    expect(retireHint).toHaveBeenCalledTimes(1);
  });
});
