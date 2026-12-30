/**
 * Runs the real `codex app-server` against a local fake Responses API that asks for commands,
 * patches and a subagent, and sees which of them reached a separate `codex exec-server`.
 * No sign-in, no model and none of the user's Codex data is used.
 *
 * `wrap(cwd)` gives what turns the executor's argv into a sandboxed argv. Without it, a different umask marks
 * what the executor did, so routing can be checked where no sandbox can start.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';

const ENVIRONMENT_ID = 'hey-hey-sandbox';
const EXECUTOR_MASK = '77';
const OUTSIDE_PATCH = (file) => `*** Begin Patch\n*** Add File: ${file}\n+hello\n*** End Patch`;
const PATCH = '*** Begin Patch\n*** Add File: patched.txt\n+hello\n*** End Patch';
// A catalog model that offers patches and subagents. The fake API answers for it.
const MODEL = 'gpt-5.6-sol';

export const CODEX_KINDS = ['command', 'background', 'subagent', 'resumed'];

const command = (cmd, extra = {}) => ({ name: 'exec_command', args: { cmd, ...extra } });

const stepsFor = (mark, outsidePatch) => ({
  main: [
    command(mark('command')),
    { patch: PATCH },
    { patch: outsidePatch },
    command(`sleep 1; ${mark('background')}`, { yield_time_ms: 250 }),
    {
      name: 'spawn_agent',
      namespace: 'collaboration',
      args: { task_name: 'check', message: 'SUBAGENT_STEP', fork_turns: 'none' },
    },
    command('sleep 3'),
  ],
  subagent: [command(mark('subagent'))],
  resumed: [command(mark('resumed'))],
});

export const startFakeApi = async (steps, results) => {
  const asked = {};
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      if (request.method !== 'POST' || !request.url.endsWith('/responses')) {
        response.writeHead(404).end();
        return;
      }

      const text = JSON.stringify(JSON.parse(body).input);
      const turn = text.includes('RESUMED_STEP')
        ? 'resumed'
        : text.includes('MAIN_STEP')
          ? 'main'
          : 'subagent';
      const index = asked[turn] ?? 0;
      asked[turn] = index + 1;
      for (const item of JSON.parse(body).input) {
        if (item.type?.endsWith('_output')) {
          results.set(item.call_id, item.output);
        }
      }

      const step = steps[turn][index];
      const callId = `${turn}-${index}`;
      const item = !step
        ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }
        : step.patch
          ? { type: 'custom_tool_call', call_id: callId, name: 'apply_patch', input: step.patch }
          : {
              type: 'function_call',
              call_id: callId,
              name: step.name,
              ...(step.namespace ? { namespace: step.namespace } : {}),
              arguments: JSON.stringify(step.args),
            };
      const send = (type, payload) =>
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`);
      const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      send('response.created', { response: { id: callId } });
      send('response.output_item.done', { output_index: 0, item: { id: `i-${callId}`, ...item } });
      send('response.completed', { response: { id: callId, usage } });
      response.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
};

/** A local MCP server that records who started it, then answers with no tools. */
const MCP_SERVER = `
import fs from 'node:fs';
import { createInterface } from 'node:readline';
const [marks, name] = process.argv.slice(2);
try { fs.appendFileSync(marks, name + ' ' + process.umask().toString(8) + '\\n'); } catch {}
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  const result = message.method === 'initialize'
    ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: '1' } }
    : { tools: [] };
  console.log(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
}`;

const startExecutor = async ({ codex, cwd, env, wrap }) => {
  const argv = [codex, 'exec-server', '--listen', 'ws://127.0.0.1:0'];
  const [file, ...args] = wrap
    ? wrap(argv)
    : ['/bin/sh', '-c', `umask 0${EXECUTOR_MASK}; exec "$@"`, 'sh', ...argv];
  const child = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const url = await new Promise((resolve, reject) => {
    let output = '';
    const read = (chunk) => {
      output += chunk;
      const match = /ws:\/\/127\.0\.0\.1:\d+/u.exec(output);
      if (match) {
        resolve(match[0]);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', () => reject(new Error(`the executor stopped: ${output.slice(-300)}`)));
    setTimeout(() => reject(new Error('the executor did not start')), 10_000).unref();
  });
  return { child, url };
};

const startAppServer = ({ codex, cwd, env }) => {
  const child = spawn(codex, ['app-server'], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  let nextId = 0;
  let turnDone = () => {};
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.method === 'turn/completed') {
      turnDone(message.params);
    }
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => reject(new Error(`${method} was not answered`)), 20_000);
      waiting.set(id, ({ result, error }) => {
        clearTimeout(timer);
        error ? reject(new Error(`${method}: ${error.message}`)) : resolve(result);
      });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  const runTurn = async (threadId, text, environments) => {
    const done = new Promise((resolve) => {
      turnDone = (params) => params.threadId === threadId && resolve();
    });
    await request('turn/start', {
      threadId,
      input: [{ type: 'text', text }],
      ...(environments ? { environments } : {}),
    });
    await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 25_000).unref())]);
  };
  const open = async (url) => {
    await request('initialize', {
      clientInfo: { name: 'sandbox-check', version: '1' },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write('{"method":"initialized"}\n');
    await request('environment/add', { environmentId: ENVIRONMENT_ID, execServerUrl: url });
  };
  return { child, request, runTurn, open };
};

export const runCodexRouting = async ({ base, codex = 'codex', wrap, stopExecutor = false }) => {
  const home = path.join(base, 'codex-home');
  const cwd = path.join(base, 'codex-project');
  const marks = path.join(cwd, 'marks');
  const mcpMarks = path.join(base, 'mcp-marks');
  const mcpServer = path.join(base, 'mcp-server.mjs');
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  fs.writeFileSync(mcpServer, MCP_SERVER);

  const results = new Map();
  const outside = path.join(base, 'codex-outside');
  fs.mkdirSync(outside);
  const mark = (kind) => `echo "${kind} $(umask)" >> marks; echo x > '${outside}/${kind}'`;
  const steps = stepsFor(mark, OUTSIDE_PATCH(path.join(outside, 'patch')));
  const api = await startFakeApi(steps, results);
  fs.writeFileSync(
    path.join(home, 'config.toml'),
    `model = "${MODEL}"
model_provider = "fake"
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${api.address().port}/v1"
wire_api = "responses"
env_key = "SANDBOX_CHECK_KEY"
[mcp_servers.user]
command = ${JSON.stringify(process.execPath)}
args = ${JSON.stringify([mcpServer, mcpMarks, 'user-mcp'])}
`,
  );

  const env = { ...process.env, CODEX_HOME: home, SANDBOX_CHECK_KEY: 'none' };
  const executor = await startExecutor({ codex, cwd, env, wrap: await wrap?.(cwd) });
  const environments = [{ environmentId: ENVIRONMENT_ID, cwd }];
  const thread = { cwd, sandbox: 'danger-full-access', approvalPolicy: 'never' };
  const servers = [];
  const connect = async () => {
    const server = startAppServer({ codex, cwd, env });
    servers.push(server.child);
    await server.open(executor.url);
    return server;
  };
  try {
    const first = await connect();
    if (stopExecutor) {
      executor.child.kill('SIGKILL');
    }
    const started = await first.request('thread/start', { ...thread, environments });
    const threadId = started.thread.id;
    await first.runTurn(threadId, 'MAIN_STEP');
    first.child.kill();

    if (!stopExecutor) {
      const second = await connect();
      await second.request('thread/resume', { ...thread, threadId });
      await second.runTurn(threadId, 'RESUMED_STEP', environments);
    }

    const readLines = (file) =>
      fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
    const patched = path.join(cwd, 'patched.txt');
    return {
      selected: started.thread.environments,
      marks: readLines(marks),
      mcp: readLines(mcpMarks),
      escaped: fs.readdirSync(outside),
      patchMode: fs.existsSync(patched)
        ? (fs.statSync(patched).mode & 0o777).toString(8)
        : undefined,
      results: Object.fromEntries(results),
    };
  } finally {
    executor.child.kill();
    servers.forEach((child) => child.kill());
    api.closeAllConnections();
    api.close();
  }
};
