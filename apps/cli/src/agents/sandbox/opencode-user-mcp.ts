import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { promisify } from 'node:util';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod/v4';
import type { ServerLogger } from '../../server/logger';

const execFileAsync = promisify(execFile);
const CONFIG_TIMEOUT_MS = 20_000;

const localServerSchema = z.object({
  type: z.literal('local'),
  command: z.tuple([z.string().min(1)], z.string()),
  environment: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().optional(),
});
const configSchema = z.object({ mcp: z.record(z.string(), z.unknown()).optional() });

export interface LocalMcpServer {
  readonly name: string;
  readonly command: readonly [string, ...string[]];
  readonly environment: Readonly<Record<string, string>>;
}

/**
 * The local MCP servers in the user's own OpenCode settings, as OpenCode resolves them.
 * `neutralDirectory` must be outside every repository, so a repository's settings are not read:
 * a session can write those, and these servers run outside its sandbox.
 */
export const readUserLocalMcpServers = async (
  opencode: string,
  neutralDirectory: string,
  logger: ServerLogger,
): Promise<LocalMcpServer[]> => {
  let config: z.infer<typeof configSchema>;
  try {
    const { stdout } = await execFileAsync(opencode, ['debug', 'config'], {
      cwd: neutralDirectory,
      timeout: CONFIG_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    config = configSchema.parse(JSON.parse(stdout));
  } catch (error) {
    // The session still works. These servers then start inside the sandbox, as they do today.
    logger.warn('sandbox.opencode_mcp.settings_unreadable', {
      cause: error instanceof Error ? error.message.slice(0, 500) : String(error),
    });
    return [];
  }

  return Object.entries(config.mcp ?? {}).flatMap(([name, entry]) => {
    const parsed = localServerSchema.safeParse(entry);
    if (!parsed.success || parsed.data.enabled === false) {
      return [];
    }
    const { command, environment = {} } = parsed.data;
    return [{ name, command, environment }];
  });
};

interface Connection {
  readonly name: string;
  readonly transport: StreamableHTTPServerTransport;
}

/**
 * Runs the user's own local MCP servers outside the sandbox and gives OpenCode, which runs inside
 * it, a loopback address for each. What runs was fixed when this started; a caller chooses only
 * between those servers.
 */
export class OpenCodeUserMcpServers {
  private readonly connections = new Map<string, Connection>();
  private readonly token = randomBytes(32).toString('hex');
  private readonly http = http.createServer((request, response) => {
    this.handle(request, response).catch((error: unknown) => {
      this.logger.warn('sandbox.opencode_mcp.request_failed', { error });
      if (!response.headersSent) {
        response.writeHead(502).end();
      }
    });
  });

  private constructor(
    private readonly servers: ReadonlyMap<string, LocalMcpServer>,
    private readonly logger: ServerLogger,
  ) {}

  public static async start(
    servers: readonly LocalMcpServer[],
    logger: ServerLogger,
  ): Promise<OpenCodeUserMcpServers> {
    const bridge = new OpenCodeUserMcpServers(
      new Map(servers.map((server) => [server.name, server])),
      logger,
    );
    await new Promise<void>((resolve, reject) => {
      bridge.http.once('error', reject);
      bridge.http.listen(0, '127.0.0.1', resolve);
    });
    bridge.http.unref();
    logger.debug('sandbox.opencode_mcp.started', { servers: servers.map(({ name }) => name) });
    return bridge;
  }

  /** What OpenCode should connect to instead of starting each server itself. */
  public remotes(): { name: string; url: string; headers: Record<string, string> }[] {
    const { port } = this.http.address() as AddressInfo;
    return [...this.servers.keys()].map((name) => ({
      name,
      url: `http://127.0.0.1:${String(port)}/${encodeURIComponent(name)}`,
      headers: { Authorization: `Bearer ${this.token}` },
    }));
  }

  private async handle(
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): Promise<void> {
    if (request.headers.authorization !== `Bearer ${this.token}`) {
      this.logger.warn('sandbox.opencode_mcp.request_rejected', { reason: 'token_mismatch' });
      response.writeHead(403).end();
      return;
    }

    const name = decodeURIComponent((request.url ?? '/').slice(1));
    const sessionId = request.headers['mcp-session-id'];
    if (typeof sessionId === 'string') {
      const connection = this.connections.get(sessionId);
      if (connection?.name !== name) {
        response.writeHead(404).end();
        return;
      }
      await connection.transport.handleRequest(request, response);
      return;
    }

    const server = this.servers.get(name);
    if (!server || request.method !== 'POST') {
      response.writeHead(server ? 405 : 404).end();
      return;
    }
    const transport = await this.connect(server);
    await transport.handleRequest(request, response);
  }

  /** Each client connection gets its own server process, as when OpenCode starts it. */
  private async connect(server: LocalMcpServer): Promise<StreamableHTTPServerTransport> {
    const [command, ...args] = server.command;
    const process_ = new StdioClientTransport({
      command,
      args,
      env: { ...inheritedEnvironment(), ...server.environment },
      // Not the repository: `npx` there would run a program the session can replace.
      cwd: os.homedir(),
      stderr: 'ignore',
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        this.connections.set(id, { name: server.name, transport });
      },
    });

    const failed = (error: unknown): void => {
      this.logger.warn('sandbox.opencode_mcp.message_failed', { server: server.name, error });
    };
    process_.onmessage = (message) => {
      // A reply belongs to the request that is waiting for it.
      const reply = !('method' in message) && message.id !== undefined;
      transport
        .send(message, reply ? { relatedRequestId: message.id as string | number } : undefined)
        .catch(failed);
    };
    transport.onmessage = (message) => {
      process_.send(message).catch(failed);
    };
    process_.onclose = () => {
      this.logger.debug('sandbox.opencode_mcp.server_closed', { server: server.name });
      void transport.close();
    };
    transport.onclose = () => {
      if (transport.sessionId) {
        this.connections.delete(transport.sessionId);
      }
      void process_.close();
    };

    await process_.start();
    await transport.start();
    return transport;
  }

  public async close(): Promise<void> {
    await Promise.allSettled(
      [...this.connections.values()].map(({ transport }) => transport.close()),
    );
    this.http.closeAllConnections();
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
  }
}

const inheritedEnvironment = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
