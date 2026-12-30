import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/v4';
import type { Run } from '../../run/run';
import type { ServerLogger } from '../../server/logger';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';

/** Some providers end a tool call after 30 seconds, so a longer script is waited on in turns. */
const WAIT_MS = 25_000;
const OUTPUT_TAIL_LENGTH = 12_000;
const STOP_GRACE_MS = 5_000;

const input = z.strictObject({
  serviceId: z.uuid().optional().describe('The testing Service whose folder the command runs in.'),
  command: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('The command that runs this Test’s script.'),
  reason: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Why the sandbox stops the script, as one plain sentence the person reads.'),
  approvalId: z.string().min(1).optional().describe('To start the command the person approved.'),
  scriptRunId: z.uuid().optional().describe('To keep waiting for a script that is still running.'),
});

const APPROVE_LABEL = 'Run it outside the sandbox';
const DECLINE_LABEL = "Don't run it";

interface ScriptRun {
  logFile: string;
  tail: string;
  /** How the script ended; null while it runs. */
  ending: string | null;
  ended: Promise<void>;
}

const startScript = async (
  logger: ServerLogger,
  cwd: string,
  command: string,
  signal: AbortSignal,
): Promise<ScriptRun> => {
  const logFile = join(await mkdtemp(join(tmpdir(), 'heyhey-test-script-')), 'output.log');
  const log = createWriteStream(logFile);
  const grouped = process.platform !== 'win32';
  const child = spawn(command, {
    cwd,
    shell: true,
    // Its own group, so stopping the run also stops what the script started.
    detached: grouped,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const script: ScriptRun = {
    logFile,
    tail: '',
    ending: null,
    ended: Promise.resolve(),
  };
  const keep = (text: string) => {
    script.tail = (script.tail + text).slice(-OUTPUT_TAIL_LENGTH);
  };
  log.on('error', (error) => {
    logger.warn('test_runner.script.log_failed', { reason: error.message });
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (text: string) => {
      keep(text);
      log.write(text);
    });
  }

  const kill = (killSignal: NodeJS.Signals) => {
    if (child.pid === undefined || script.ending !== null) {
      return;
    }
    try {
      if (grouped) {
        process.kill(-child.pid, killSignal);
      } else {
        child.kill(killSignal);
      }
    } catch (error) {
      logger.warn('test_runner.script.stop_failed', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  };
  const stop = () => {
    kill('SIGTERM');
    setTimeout(() => kill('SIGKILL'), STOP_GRACE_MS).unref();
  };
  signal.addEventListener('abort', stop, { once: true });

  script.ended = new Promise((resolve) => {
    const finish = (ending: string) => {
      if (script.ending !== null) {
        return;
      }
      script.ending = ending;
      signal.removeEventListener('abort', stop);
      log.end();
      logger.info('test_runner.script.ended', { ending });
      resolve();
    };
    child.once('error', (error) => finish(`It could not start: ${error.message}`));
    child.once('close', (code, endSignal) =>
      finish(endSignal ? `It was stopped by ${endSignal}.` : `It exited with code ${code}.`),
    );
  });
  if (signal.aborted) {
    stop();
  }
  return script;
};

/** The Test scripts one Run has started outside its sandbox. */
export class TestScripts {
  private readonly scripts = new Map<string, ScriptRun>();

  constructor(private readonly logger: ServerLogger) {}

  async start(folder: string, command: string, signal: AbortSignal): Promise<string> {
    const scriptRunId = randomUUID();
    this.logger.info('test_runner.script.started', { scriptRunId, folder });
    this.scripts.set(scriptRunId, await startScript(this.logger, folder, command, signal));
    return scriptRunId;
  }

  /** Waits a while for the script to end, and says what to do next. */
  async wait(scriptRunId: string): Promise<string> {
    const script = this.scripts.get(scriptRunId);
    if (!script) {
      throw new Error('No such script is running.');
    }

    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, WAIT_MS);
    });
    await Promise.race([script.ended, waited]);
    clearTimeout(timer);

    if (script.ending === null) {
      return `The script is still running. Call run_test_script again with only scriptRunId "${scriptRunId}" to keep waiting; don't run other commands meanwhile. Output so far: ${script.logFile}`;
    }
    this.scripts.delete(scriptRunId);
    return `The script has ended. ${script.ending} Full output: ${script.logFile}\n\nEnd of the output:\n${script.tail}`;
  }
}

const reply = (text: string) => ({ content: [{ type: 'text', text }] });

/**
 * Runs a Test's script from Hey Hey's own process, once the person approves the command. A
 * session's sandbox cannot run everything a person's terminal can: macOS refuses to start one
 * sandbox inside another, for example.
 */
export const runTestScriptTool = (
  folderOf: (run: Run, serviceId: string) => string | undefined,
): PassThroughSubmissionToolDeclaration => ({
  kind: 'pass_through',
  name: 'run_test_script',
  description:
    "Ask the person to let this Test's script run outside the session's sandbox, then run it. Use it only for that script, when the sandbox stops it. First give serviceId, command and reason: finish your turn, and the question appears after your reply. Once they approve, call with only the approvalId it returned to start that exact command. If the script is still running when the call returns, call again with only the scriptRunId, until it ends.",
  inputSchema: z.toJSONSchema(input),
  async execute({ run, args }) {
    const signal = run?.abortSignal;
    if (!run || !signal || signal.aborted) {
      throw new Error('Running a Test script requires an active turn.');
    }

    const { serviceId, command, reason, approvalId, scriptRunId } = input.parse(args);
    if (scriptRunId) {
      return reply(await run.testScripts.wait(scriptRunId));
    }
    if (approvalId) {
      const approved = await run.toolQuestion.takeApprovedCommand(run.runId, approvalId);
      const started = await run.testScripts.start(approved.folder, approved.command, signal);
      return reply(await run.testScripts.wait(started));
    }

    if (!serviceId || !command || !reason) {
      throw new Error('Give serviceId, command and reason to ask the person.');
    }
    const folder = folderOf(run, serviceId);
    if (!folder) {
      throw new Error(`Service ${serviceId} is not admitted to this run. Request access first.`);
    }
    if (run.taskMonitorId) {
      return reply(
        "Nobody may be there to approve during a Test monitor run, so nothing was asked. Submit `blocked`: the reason is that the script needs the person's approval to run outside the sandbox, and the step is to run this Test on its own and approve it there.",
      );
    }
    const requestId = run.toolQuestion.ask(
      run,
      {
        header: 'Sandbox',
        question: "Run this Test's script outside the sandbox?",
        multiSelect: false,
        options: [
          {
            label: APPROVE_LABEL,
            description: `${reason} Runs this once in ${folder}, with your full access to this computer: ${command}`,
          },
          { label: DECLINE_LABEL, description: 'The Test keeps its previous result.' },
        ],
      },
      { reason, command, folder, approveLabel: APPROVE_LABEL, declineLabel: DECLINE_LABEL },
    );
    return reply(
      `The question appears after your reply, with the reason, the command and two buttons, so don't repeat them. Finish your turn now without waiting. Their answer arrives as your next message. If they approve, call run_test_script with only approvalId "${requestId}".`,
    );
  },
});
