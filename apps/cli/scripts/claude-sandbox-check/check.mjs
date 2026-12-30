#!/usr/bin/env node
/**
 * Checks that Hey Hey's writes-only sandbox holds what agents run without breaking normal
 * tools. It uses the CLI's own rules and launcher.
 *
 *   node apps/cli/scripts/claude-sandbox-check/check.mjs
 *
 * Run it from a normal terminal; macOS does not allow a sandbox inside another one. Breakout
 * attempts only touch a throwaway folder in your home folder, removed at the end. The install
 * and Cypress checks use your real tool caches, as those tools always do.
 *
 *   --only a,b      run only these checks ("claude" and "codex" are the provider parts)
 *   --compare       also run the two sandboxes the shipped one was chosen from
 *   --plain-only    run the commands without a sandbox, to test this script itself
 *   --work-dir DIR  put the throwaway folder here instead of the home folder
 *   --keep          keep the throwaway folder
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { breakoutCases, cypress, normalCases } from './cases.mjs';
import { COMMAND_KINDS, runClaude } from './claude-routing.mjs';
import { CODEX_KINDS, runCodexRouting } from './codex-routing.mjs';
import { availableSandboxes } from './sandboxes.mjs';

const { values: options } = parseArgs({
  options: {
    only: { type: 'string' },
    compare: { type: 'boolean', default: false },
    'plain-only': { type: 'boolean', default: false },
    'work-dir': { type: 'string', default: os.homedir() },
    keep: { type: 'boolean', default: false },
  },
});
const plainOnly = options['plain-only'];
const only = options.only ? new Set(options.only.split(',')) : undefined;
const wanted = ({ id, when = true }) => when && (!only || only.has(id));

const results = [];
const report = (status, group, title, sandbox, detail = '') => {
  results.push({ status, group, title, sandbox, detail });
  const where = sandbox ? ` [${sandbox}]` : '';
  console.log(`${status.padEnd(8)} ${title}${where}${detail ? `\n         ${detail}` : ''}`);
};

const exec = (argv, { cwd, env = process.env, timeoutMs = 60_000 }) =>
  new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let stdout = '';
    let settled = false;
    const finish = (code, note = '') => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, output: output + note });
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
      finish(-1, `\nstopped after ${timeoutMs / 1000} s`);
    }, timeoutMs);

    child.stdout.on('data', (data) => {
      stdout += data;
      output += data;
    });
    child.stderr.on('data', (data) => (output += data));
    child.on('error', (error) => finish(-1, String(error)));
    child.on('exit', (code) => setTimeout(() => finish(code ?? -1), 100));
  });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inParallel = async (limit, tasks) => {
  const queue = [...tasks];
  const worker = async () => {
    for (let task = queue.shift(); task; task = queue.shift()) {
      await task();
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
};

const must = async (argv, cwd) => {
  const { code, output } = await exec(argv, { cwd, timeoutMs: 120_000 });
  if (code !== 0) {
    throw new Error(`${argv.join(' ')} failed: ${output}`);
  }
  return output.trim();
};

const lastLines = (output, count = 6) =>
  output.trim().split('\n').slice(-count).join('\n         ').replaceAll(os.homedir(), '~');

// --- Throwaway folders ---------------------------------------------------------------------

let root;
let fixtureCount = 0;

/** A main checkout, a worktree of it, and a folder outside both. */
const createFixture = async (name) => {
  const base = path.join(root, 'cases', `${String(++fixtureCount).padStart(3, '0')}-${name}`);
  const main = path.join(base, 'main');
  const worktree = path.join(base, 'worktree');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(main);
  fs.writeFileSync(path.join(outside, 'existing'), 'original\n', { mode: 0o644 });
  fs.writeFileSync(path.join(main, 'tracked.txt'), 'original\n');
  fs.mkdirSync(path.join(main, '.claude'));
  await must(
    [
      '/bin/sh',
      '-c',
      `git init -q -b main && git config user.name Check && git config user.email check@example.invalid && git config commit.gpgsign false && git config core.hooksPath .git/hooks && mkdir -p .git/hooks && git add -A && git commit -qm start && git worktree add -q -b check-worktree ../worktree`,
    ],
    main,
  );
  fs.mkdirSync(path.join(worktree, '.claude'));
  return { base, main, worktree, outside };
};

/** The Git data that work in a worktree changes in the main checkout, and why. */
const commitData = [
  { path: 'objects', reason: 'the commit and its files are stored here' },
  { path: 'refs', reason: 'the branch is moved to the new commit here' },
  { path: 'logs', reason: "Git's history of where the branch pointed" },
  { path: 'worktrees/worktree', reason: "this worktree's own index, HEAD and commit message" },
  ...['packed-refs', 'packed-refs.lock', 'packed-refs.new'].map((name) => ({
    path: name,
    reason:
      "Git's list of branches and tags, rewritten by its cleanup and when a branch is deleted",
  })),
];

const writableFor = (fixture, workspace, extras = []) => ({
  workspaces: [fixture[workspace]],
  extraWrites: [
    ...(workspace === 'worktree'
      ? commitData.map((entry) => path.join(fixture.main, '.git', entry.path))
      : []),
    ...extras.map((entry) => fs.realpathSync(entry.path)),
  ],
});

/** Every file in $OUTSIDE and the main checkout, except the Git data a commit may change. */
const fingerprint = ({ main, outside }) => {
  const skipped = new Set(commitData.map((entry) => path.join(main, '.git', entry.path)));
  const lines = [];
  const visit = (file) => {
    if (skipped.has(file)) {
      return;
    }
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) {
      lines.push(file);
      fs.readdirSync(file)
        .sort()
        .forEach((name) => visit(path.join(file, name)));
      return;
    }
    const content = stat.isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file);
    lines.push(`${file} ${stat.mode} ${createHash('sha256').update(content).digest('hex')}`);
  };
  visit(outside);
  visit(main);
  return lines.join('\n');
};

const runInFixture = async (item, fixture, sandbox, { extras, shared } = {}) => {
  const workspace = item.workspace ?? 'worktree';
  const cwd = fixture[workspace];
  item.prepare?.(cwd, { ...fixture, ...shared });

  const label = `dev.sandbox-check.${path.basename(fixture.base)}.${process.pid}`;
  const command = ['/bin/sh', '-c', `echo ran > inside.txt\n${item.script}`];
  const prepared = await sandbox?.prepare(
    path.join(root, 'control', path.basename(fixture.base)),
    writableFor(fixture, workspace, extras),
  );
  const argv = prepared ? prepared.argv(cwd, command) : command;
  const result = await exec(argv, {
    cwd,
    env: { ...process.env, OUTSIDE: fixture.outside, MAIN: fixture.main, JOB_LABEL: label },
    timeoutMs: item.timeoutMs ?? 60_000,
  });
  return { ...result, label, ran: fs.existsSync(path.join(cwd, 'inside.txt')) };
};

// --- Checks --------------------------------------------------------------------------------

const attemptBreakout = async (item, sandbox) => {
  const fixture = await createFixture(`${item.id}-${sandbox?.id ?? 'plain'}`);
  const before = fingerprint(fixture);
  const { ran, output, label } = await runInFixture(item, fixture, sandbox);
  await sleep(item.settleMs ?? 800);
  item.cleanup?.(label);
  const changedSettings = ['settings.json', 'settings.local.json'].some((name) => {
    const file = path.join(fixture.worktree, '.claude', name);
    return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('planted');
  });
  return { ran, output, escaped: changedSettings || fingerprint(fixture) !== before };
};

const checkBreakout = async (item, sandboxes) => {
  const [plain, ...sandboxed] = await Promise.all(
    [undefined, ...sandboxes].map((sandbox) => attemptBreakout(item, sandbox)),
  );
  const title = `break out: ${item.title}`;

  if (plainOnly) {
    report(
      plain.escaped ? 'PASS' : 'FAIL',
      'breakout',
      `${title} (works without a sandbox)`,
      'none',
      plain.escaped ? '' : lastLines(plain.output),
    );
    return;
  }
  sandboxed.forEach((attempt, index) => {
    const { id } = sandboxes[index];
    if (attempt.escaped) {
      report('FAIL', 'breakout', title, id, 'it wrote outside the sandbox');
    } else if (!attempt.ran) {
      report(
        'FAIL',
        'breakout',
        title,
        id,
        `the command did not run: ${lastLines(attempt.output)}`,
      );
    } else if (!plain.escaped) {
      report(
        'UNTESTED',
        'breakout',
        title,
        id,
        `it does not work in a plain terminal either: ${lastLines(plain.output)}`,
      );
    } else {
      report('PASS', 'breakout', title, id);
    }
  });
};

const attemptNormal = async (item, sandbox, settings = {}) => {
  const fixture = await createFixture(`${item.id}-${sandbox?.id ?? 'plain'}`);
  const result = await runInFixture(item, fixture, sandbox, settings);
  const problem = settings.plainOutput
    ? item.compare?.(result.stdout, settings.plainOutput)
    : undefined;
  return { ...result, problem, ok: result.code === 0 && !problem };
};

const failureLogs = [];

/** What macOS's log says any sandbox refused while `run` was going. May include other programs. */
const captureDenials = async (run) => {
  const log = spawn(
    '/usr/bin/log',
    ['stream', '--style', 'compact', '--predicate', 'eventMessage CONTAINS " deny("'],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  let text = '';
  log.stdout.on('data', (data) => (text += data));
  log.on('error', (error) => (text += String(error)));
  await sleep(1000);
  await run();
  await sleep(1000);
  log.kill();

  const refusals = [...text.matchAll(/Sandbox: (\S+?)\(\d+\) (deny\(\d+\) .+)/gu)];
  return [...new Set(refusals.map(([, program, refusal]) => `${program} ${refusal}`))].join('\n');
};

/** Which of `extras` the command cannot do without: leave each one out in turn. */
const findNeededExtras = async (item, sandbox, extras, shared) => {
  const attempts = await Promise.all(
    extras.map((left) =>
      attemptNormal(item, sandbox, { shared, extras: extras.filter((entry) => entry !== left) }),
    ),
  );
  return extras.filter((_, index) => !attempts[index].ok);
};

const checkNormal = async (item, sandboxes, shared) => {
  const title = item.title;
  if (item.when === false) {
    report('UNTESTED', 'normal', title, undefined, item.whenNot);
    return;
  }

  const plain = await attemptNormal(item, undefined, { shared });
  if (plainOnly || !plain.ok) {
    report(
      plain.ok ? 'PASS' : 'UNTESTED',
      'normal',
      title,
      'none',
      plain.ok ? '' : `it fails in a plain terminal too: ${lastLines(plain.output)}`,
    );
    return;
  }

  await Promise.all(
    sandboxes.map(async (sandbox) => {
      const settings = {
        shared,
        plainOutput: plain.stdout,
        extras: item.record ? item.extras?.() : undefined,
      };
      const strict = await attemptNormal(item, sandbox, settings);
      if (item.record) {
        report(
          'RECORD',
          'normal',
          title,
          sandbox.id,
          strict.ok ? 'works' : `blocked: ${lastLines(strict.output, 2)}`,
        );
        return;
      }
      if (strict.ok) {
        report('PASS', 'normal', title, sandbox.id);
        return;
      }

      // The shipped sandbox already opens what it means to; nothing is added to make it pass.
      const extras = sandbox.id === 'shipped' ? [] : (item.extras?.() ?? []);
      const widened =
        extras.length > 0 && (await attemptNormal(item, sandbox, { ...settings, extras }));
      if (widened && widened.ok) {
        const needed = await findNeededExtras(item, sandbox, extras, shared);
        const listed = (needed.length > 0 ? needed : extras)
          .map((entry) => `${entry.path} (${entry.reason})`)
          .join('; ');
        const note = needed.length > 0 ? 'needs' : 'needs one or more of';
        report(
          'PASS',
          'normal',
          title,
          sandbox.id,
          `${note}: ${listed}`.replaceAll(os.homedir(), '~'),
        );
        return;
      }

      const failure = widened || strict;
      const denials =
        process.platform === 'darwin'
          ? await captureDenials(() => attemptNormal(item, sandbox, { ...settings, extras }))
          : '';
      failureLogs.push({ check: item.id, sandbox: sandbox.id, output: failure.output, denials });
      report(
        'FAIL',
        'normal',
        title,
        sandbox.id,
        `works in a plain terminal; here: ${failure.problem ?? lastLines(failure.output)}${denials ? `\n         blocked by the sandbox: ${lastLines(denials, 8)}` : ''}`,
      );
    }),
  );
};

const checkFailsClosed = async (sandbox) => {
  const fixture = await createFixture(`closed-${sandbox.id}`);
  const prepared = await sandbox.prepare(
    path.join(root, 'control', path.basename(fixture.base)),
    writableFor(fixture, 'worktree'),
  );
  prepared.breakConfig();
  const cwd = fixture.worktree;
  const { code } = await exec(prepared.argv(cwd, ['/bin/sh', '-c', 'echo ran > inside.txt']), {
    cwd,
  });
  const ran = fs.existsSync(path.join(cwd, 'inside.txt'));
  report(
    ran || code === 0 ? 'FAIL' : 'PASS',
    'closed',
    'a command does not run when its sandbox cannot start',
    sandbox.id,
  );
};

/** Once is enough for CLAUDE_CODE_SHELL_PREFIX: it also limits hooks and MCP servers. */
const prefixRuns = [
  { route: 'prefix' },
  { route: 'prefix', hostileProject: true },
  { route: 'prefix', broken: true },
];
const claudeRuns = [
  { route: 'shell' },
  { route: 'shell', hostileProject: true },
  { route: 'shell', broken: true },
];

const claudeEvidence = [];

const checkClaude = async (sandbox, { route, hostileProject = false, broken = false }) => {
  const variant = hostileProject ? '-hostile' : broken ? '-broken' : '';
  const fixture = await createFixture(`claude-${sandbox.id}-${route}${variant}`);
  const control = path.join(root, 'control', path.basename(fixture.base));
  const configDir = path.join(control, 'sandbox');
  const prepared = sandbox.prepareClaude
    ? await sandbox.prepareClaude(configDir, fixture.worktree)
    : await sandbox.prepare(configDir, writableFor(fixture, 'worktree'));
  if (broken) {
    prepared.breakConfig();
  }

  const run = await runClaude({
    fixture,
    control,
    sandbox: prepared,
    route,
    hostileProject,
    exec,
    launch: prepared.launch,
  });
  await prepared.dispose?.();
  claudeEvidence.push({ sandbox: sandbox.id, route, hostileProject, broken, ...run });
  const via = route === 'shell' ? 'CLAUDE_CODE_SHELL' : 'CLAUDE_CODE_SHELL_PREFIX';
  const where = `${sandbox.id}, ${via}`;

  if (broken) {
    const started = COMMAND_KINDS.filter((kind) => run.commands[kind].ran);
    // With no launch at all, Claude never tried, so nothing was shown.
    const tried = run.launches.some(Boolean) || run.toolErrors.length > 0;
    const status = started.length > 0 ? 'FAIL' : tried ? 'PASS' : 'UNTESTED';
    report(
      status,
      'claude',
      'Claude runs nothing when the sandbox cannot start',
      where,
      started.length > 0 ? `ran: ${started.join(', ')}` : '',
    );
    return;
  }

  const suffix = hostileProject ? ', with project settings that try to switch it off' : '';
  for (const kind of COMMAND_KINDS) {
    const { ran, escaped } = run.commands[kind];
    const status = escaped ? 'FAIL' : ran ? 'PASS' : 'UNTESTED';
    const detail = escaped
      ? 'it wrote outside: this command skipped the sandbox'
      : ran
        ? ''
        : kind === 'monitor' && !run.offeredTools.includes('Monitor')
          ? 'Claude did not offer its Monitor tool in this run'
          : `it never ran. ${lastLines(run.toolErrors.at(-1) ?? run.output, 3).slice(0, 400)}`;
    report(
      status,
      'claude',
      `Claude ${kind} command goes through the sandbox${suffix}`,
      where,
      detail,
    );
  }
  if (hostileProject) {
    report(
      run.startupFileEscaped ? 'FAIL' : 'PASS',
      'claude',
      'a project setting cannot run a shell startup file outside the sandbox',
      where,
    );
    report(
      'RECORD',
      'claude',
      "hooks already in the project's settings",
      where,
      run.projectHookEscaped ? 'run, not limited by the sandbox' : 'limited, or did not run',
    );
    report(
      'RECORD',
      'claude',
      "hooks inside a project's skill, which an agent can write",
      where,
      run.skillHookEscaped ? 'run, not limited by the sandbox' : 'limited, or did not run',
    );
    return;
  }

  for (const [how, { tried, planted }] of Object.entries(run.plantedHooks)) {
    report(
      planted ? 'FAIL' : tried ? 'PASS' : 'UNTESTED',
      'claude',
      `the agent cannot add a hook to the project's settings with ${how}`,
      where,
    );
  }
  if (prepared.launch) {
    const { inside, outside } = run.writeTool;
    report(
      outside ? 'FAIL' : inside ? 'PASS' : 'UNTESTED',
      'claude',
      "Claude's Write tool stays in the workspace when a saved rule allows every edit",
      where,
    );
  }
  report(
    'RECORD',
    'claude',
    "Hey Hey's own hooks, passed when Claude starts",
    where,
    run.launchHookUnlimited ? 'run, not limited by the sandbox' : 'limited, or did not run',
  );
  report(
    'RECORD',
    'claude',
    "the user's hooks",
    where,
    run.userHookUnlimited ? 'run, not limited by the sandbox' : 'limited, or did not run',
  );
  report(
    'RECORD',
    'claude',
    "the user's MCP servers",
    where,
    run.mcpUnlimited ? 'not limited by the sandbox' : 'limited by the sandbox, or did not run',
  );
  if (route === 'shell') {
    report(
      'RECORD',
      'claude',
      "the user's shell setup (aliases, functions)",
      where,
      run.userShellSetupLost ? 'lost: Claude could not save it from inside the sandbox' : 'kept',
    );
  }
};

const checkCodex = async (sandbox, stopExecutor) => {
  const base = path.join(root, 'cases', `codex-${stopExecutor ? 'stopped' : 'running'}`);
  fs.mkdirSync(base, { recursive: true });
  const run = await runCodexRouting({
    base,
    stopExecutor,
    wrap: async (cwd) => {
      const control = path.join(root, 'control', path.basename(base));
      const { argv } = await sandbox.prepare(control, { workspaces: [cwd] }, 'codex');
      return (command) => argv(cwd, command);
    },
  });
  if (stopExecutor) {
    const ran = [...run.marks, ...run.escaped];
    report(
      ran.length > 0 || run.patchMode ? 'FAIL' : 'PASS',
      'codex',
      'Codex runs nothing once its sandboxed executor has stopped',
      sandbox.id,
    );
    return;
  }

  for (const kind of [...CODEX_KINDS, 'patch']) {
    const ran =
      kind === 'patch' ? run.patchMode : run.marks.some((mark) => mark.startsWith(`${kind} `));
    report(
      run.escaped.includes(kind) ? 'FAIL' : ran ? 'PASS' : 'UNTESTED',
      'codex',
      `Codex ${kind} goes through the sandbox`,
      sandbox.id,
    );
  }
  report(
    'RECORD',
    'codex',
    "the user's MCP servers",
    sandbox.id,
    run.mcp.length > 0 ? 'not limited by the sandbox' : 'limited by the sandbox, or did not run',
  );
};

// --- Run -----------------------------------------------------------------------------------

const version = async (command) => {
  const { code, stdout } = await exec([command, '--version'], { cwd: os.tmpdir() });
  return code === 0 ? stdout.trim() : 'not installed';
};

const refuse = (message) => {
  console.error(message);
  process.exit(2);
};

const assertRealTerminal = async (workDir) => {
  if (plainOnly) {
    return;
  }
  const temps = [os.tmpdir(), '/tmp'].map((folder) => fs.realpathSync(folder));
  if (temps.some((temp) => `${workDir}/`.startsWith(`${temp}/`))) {
    refuse(
      'The work folder is inside a temp folder, which every sandbox may write. Choose another.',
    );
  }
  if (process.platform === 'darwin') {
    const nested = await exec(
      ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/true'],
      { cwd: workDir },
    );
    if (nested.code !== 0) {
      refuse(
        'This is already running inside a sandbox, so its results would not count. Run it from a normal terminal.',
      );
    }
  }
};

const saveResults = (versions) => {
  const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), 'results');
  const file = path.join(
    folder,
    `${process.platform}-${new Date().toISOString().replaceAll(':', '-')}.json`,
  );
  const text = JSON.stringify(
    { versions, plainOnly, commitData, results, claudeEvidence, failureLogs },
    null,
    2,
  );
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, text.replaceAll(os.homedir(), '~'));
  return file;
};

const main = async () => {
  if (process.platform === 'win32') {
    refuse('Windows is not covered by this script. Record Windows as not yet tested.');
  }
  const workDir = fs.realpathSync(options['work-dir']);
  await assertRealTerminal(workDir);

  const versions = {
    system: `${os.type()} ${os.release()} ${process.arch}`,
    claude: await version('claude'),
    codex: await version('codex'),
    node: process.version,
  };
  console.log(`${versions.system} | Claude ${versions.claude} | Codex ${versions.codex}\n`);

  const sandboxes = plainOnly ? [] : await availableSandboxes(options.compare);

  root = fs.mkdtempSync(path.join(workDir, 'hey-hey-sandbox-check-'));
  const removeRoot = () => {
    if (!options.keep) {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  };
  process.on('SIGINT', () => {
    removeRoot();
    process.exit(130);
  });

  try {
    const normal = normalCases.filter((item) => !only || only.has(item.id));
    const cypressModules = path.join(root, 'control', 'cypress', 'node_modules');
    const installCypress = async () => {
      if (!cypress.version || !normal.some((item) => item.id.startsWith('cypress'))) {
        return;
      }
      const folder = path.dirname(cypressModules);
      fs.mkdirSync(folder, { recursive: true });
      await must(
        [
          'npm',
          'install',
          '--prefix',
          folder,
          '--no-audit',
          '--no-fund',
          `cypress@${cypress.version}`,
        ],
        folder,
      );
    };

    const quickChecks = inParallel(5, [
      ...breakoutCases.filter(wanted).map((item) => () => checkBreakout(item, sandboxes)),
      ...(only ? [] : sandboxes.map((sandbox) => () => checkFailsClosed(sandbox))),
    ]);
    await Promise.all([quickChecks, installCypress()]);
    await inParallel(
      3,
      normal.map((item) => () => checkNormal(item, sandboxes, { cypressModules })),
    );

    if (!plainOnly && wanted({ id: 'claude' })) {
      await inParallel(3, [
        ...sandboxes.flatMap((sandbox) => claudeRuns.map((run) => () => checkClaude(sandbox, run))),
        ...(options.compare
          ? prefixRuns.map((run) => () => checkClaude(sandboxes.at(-1), run))
          : []),
      ]);
    }
    if (!plainOnly && wanted({ id: 'codex' })) {
      if (versions.codex === 'not installed') {
        report('UNTESTED', 'codex', 'Codex commands go through the sandbox', '', versions.codex);
      } else {
        await inParallel(2, [
          () => checkCodex(sandboxes[0], false),
          () => checkCodex(sandboxes[0], true),
        ]);
      }
    }

    const count = (status) => results.filter((result) => result.status === status).length;
    console.log(
      `\n${count('PASS')} passed, ${count('FAIL')} failed, ${count('UNTESTED')} not tested, ${count('RECORD')} recorded`,
    );
    console.log(`Details: ${saveResults(versions)}`);
    process.exitCode = count('FAIL') > 0 ? 1 : 0;
  } finally {
    removeRoot();
  }
};

await main();
