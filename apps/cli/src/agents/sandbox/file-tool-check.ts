import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { z } from 'zod/v4';
import type { ServerLogger } from '../../server/logger';
import { quoteShell } from '../providers/execution-recorder/hook-command';

/** Claude's own tools that change files, and the input field that names the file. */
export const CLAUDE_WRITE_PATH_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Write: ['file_path'],
  Edit: ['file_path'],
  MultiEdit: ['file_path'],
  NotebookEdit: ['notebook_path'],
};

const CHECK_TIMEOUT_MS = 10_000;

const hookInputSchema = z.object({
  tool_name: z.string(),
  tool_input: z.record(z.string(), z.unknown()),
});

/** Exit code 2 is the only one that blocks the tool, so every failure ends with it. */
const relaySource = (url: string, token: string): string => `
const url = ${JSON.stringify(url)};
const token = ${JSON.stringify(token)};
const block = reason => { process.stderr.write(reason + '\\n'); process.exitCode = 2; };
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', async () => {
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { authorization: token }, body: input,
      signal: AbortSignal.timeout(${CHECK_TIMEOUT_MS}),
    });
    if (response.status !== 204) block(await response.text() || 'The write check refused this file.');
  } catch (error) {
    block('Hey Hey could not check where this file is, so it was not written: ' + error.message);
  }
});
`;

export type WriteTargetCheck = (requestedPath: string) => Promise<unknown>;

/**
 * Checks where Claude's file tools write before any permission rule applies. Claude asks for
 * permission only when no saved rule has already allowed the tool, so asking alone is not enough.
 */
export class FileToolCheck {
  private constructor(
    private readonly server: http.Server,
    /** Launch hooks for Claude's settings. */
    public readonly hook: {
      readonly matcher: string;
      readonly hooks: readonly {
        readonly type: 'command';
        readonly command: string;
        readonly timeout: number;
      }[];
    },
  ) {}

  /** `controlDirectory` must be a folder no command can write. */
  public static async start(
    check: WriteTargetCheck,
    controlDirectory: string,
    logger?: ServerLogger,
  ): Promise<FileToolCheck> {
    const token = randomBytes(32).toString('hex');
    const server = http.createServer((request, response) => {
      if (request.method !== 'POST' || request.headers.authorization !== token) {
        logger?.warn('sandbox.file_tool_check.request_rejected', { method: request.method });
        response.writeHead(403).end();
        return;
      }
      void readBody(request)
        .then(async (body) => {
          const { tool_name: tool, tool_input: input } = hookInputSchema.parse(JSON.parse(body));
          for (const field of CLAUDE_WRITE_PATH_FIELDS[tool] ?? []) {
            await check(z.string().min(1).parse(input[field]));
          }
          response.writeHead(204).end();
        })
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          logger?.warn('sandbox.file_tool_check.refused', { reason });
          response.writeHead(422, { 'content-type': 'text/plain; charset=utf-8' }).end(reason);
        });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    server.unref();

    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    // Claude shows the hook's command to the agent when it refuses, so it is kept short.
    const relayFile = path.join(
      controlDirectory,
      `file-check-${randomBytes(4).toString('hex')}.cjs`,
    );
    await fs.writeFile(relayFile, relaySource(url, token), { mode: 0o600 });
    const relay = [process.execPath, relayFile].map(quoteShell).join(' ');
    return new FileToolCheck(server, {
      matcher: `^(${Object.keys(CLAUDE_WRITE_PATH_FIELDS).join('|')})$`,
      hooks: [{ type: 'command', command: `${relay} || exit 2`, timeout: 60 }],
    });
  }

  public async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

const readBody = async (request: http.IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
};
