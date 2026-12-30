import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import type { ServerLogger } from '../../server/logger';
import { SandboxUnavailableError } from './sandbox-failure';

const START_TIMEOUT_MS = 15_000;
const OUTPUT_TAIL_CHARS = 2000;

/** Where Codex sends its commands and file edits. */
export interface CodexExecutorConnection {
  readonly url: string;
  readonly token: string;
}

/**
 * Codex's own command executor, running inside the shared sandbox. Codex itself stays outside,
 * so it keeps its history and settings in `~/.codex`, where its commands cannot write. If the
 * executor stops, Codex refuses to run commands; it never runs them itself.
 */
export class CodexExecutor {
  private constructor(
    private readonly child: ChildProcess,
    public readonly connection: CodexExecutorConnection,
  ) {}

  public get running(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  public static async start(input: {
    sandboxArgv: readonly [string, ...string[]];
    cwd: string;
    env: NodeJS.ProcessEnv;
    logger?: ServerLogger | undefined;
  }): Promise<CodexExecutor> {
    // A web page can reach a loopback port, so the executor accepts only this token.
    const token = randomBytes(32).toString('hex');
    const digest = createHash('sha256').update(token).digest('hex');
    const [program, ...args] = input.sandboxArgv;
    const child = spawn(
      program,
      [
        ...args,
        ...['codex', 'exec-server', '--listen', 'ws://127.0.0.1:0'],
        ...['--ws-auth', 'capability-token', '--ws-token-sha256', digest],
      ],
      { cwd: input.cwd, env: input.env, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let output = '';
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('it did not report its address in time')),
          START_TIMEOUT_MS,
        );
        const settle = (finish: () => void): void => {
          clearTimeout(timer);
          finish();
        };
        const read = (chunk: Buffer): void => {
          output = (output + chunk.toString('utf8')).slice(-OUTPUT_TAIL_CHARS);
          const address = /ws:\/\/127\.0\.0\.1:\d+/u.exec(output)?.[0];
          if (address) {
            settle(() => resolve(address));
          }
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.once('error', (error) => settle(() => reject(error)));
        child.once('exit', (code, signal) =>
          settle(() => reject(new Error(`it stopped (${String(code ?? signal)}): ${output}`))),
        );
      });
      child.once('exit', (code, signal) => {
        input.logger?.warn('sandbox.codex_executor.stopped', { code, signal, output });
      });
      input.logger?.debug('sandbox.codex_executor.started', { pid: child.pid });
      return new CodexExecutor(child, { url, token });
    } catch (error) {
      child.kill('SIGKILL');
      const reason = error instanceof Error ? error.message : String(error);
      throw new SandboxUnavailableError(`Codex's command executor failed: ${reason}`, error);
    }
  }

  public stop(): void {
    this.child.removeAllListeners('exit');
    this.child.kill();
  }
}
