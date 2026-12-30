import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveCodexPermissionPlan } from './providers/codex/codex-permissions';
import type { ResolvedRunWorkspace } from './run-scope';
import type { SandboxedProvider } from './sandbox/rollout';
import { createSandboxWriteRules, type SandboxWriteRules } from './sandbox/write-rules';
import {
  RunWorkspaceWriteBoundary,
  type ProviderProcessContainment,
} from './workspace-write-boundary';

// One view of what each provider's previous sandbox permits, so every Sandbox rule is
// checked the same way until all providers have moved to the shared one.
interface SandboxView {
  readonly writeRoots: readonly string[];
  readonly systemTempWritable: boolean;
  readonly tmpdirWritable: boolean;
  readonly readsRestricted: boolean;
  readonly hostUnixSocketsReachable: boolean;
  readonly failClosed: boolean;
}

interface Fixture {
  readonly service: string;
  readonly otherService: string;
  readonly boundary: RunWorkspaceWriteBoundary;
}

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((run) => run()));
});

const makeFixture = async (): Promise<Fixture> => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sandbox-rules-')));
  const service = path.join(base, 'service');
  const otherService = path.join(base, 'other-service');
  await fs.mkdir(path.join(service, '.git'), { recursive: true });
  await fs.mkdir(otherService);
  const workspace: ResolvedRunWorkspace = {
    ok: true,
    runMode: 'default',
    repositoryPathForRunStarted: service,
    cwd: service,
    allowedRepositoryRoots: [service],
    bindingRepositoryPath: service,
    workspaceRoot: null,
  };
  const boundary = await RunWorkspaceWriteBoundary.create(workspace, {
    runScopeId: 'sandbox-rules',
    providerStateRoot: path.join(base, 'provider-state'),
    tempFolders: [path.join(base, 'temp')],
  });
  cleanup.push(async () => {
    await boundary.dispose();
    await fs.rm(base, { recursive: true, force: true });
  });
  return { service, otherService, boundary };
};

const wholeProcessView = async (containment: ProviderProcessContainment): Promise<SandboxView> => {
  const settings = JSON.parse(await fs.readFile(containment.argsPrefix[1]!, 'utf8')) as {
    filesystem: { allowWrite: string[]; denyRead: string[] };
    network: { allowAllUnixSockets: boolean };
  };
  const privateTemp = containment.env['TMPDIR']!;
  return {
    writeRoots: settings.filesystem.allowWrite.filter(
      (root) => !root.startsWith(path.dirname(privateTemp)),
    ),
    systemTempWritable: settings.filesystem.allowWrite.includes('/tmp'),
    tmpdirWritable: settings.filesystem.allowWrite.includes(privateTemp),
    readsRestricted: settings.filesystem.denyRead.length > 0,
    hostUnixSocketsReachable: settings.network.allowAllUnixSockets,
    failClosed: containment.command === process.execPath,
  };
};

const providers: Record<string, (fixture: Fixture) => Promise<SandboxView>> = {
  claude: async ({ boundary }) => {
    const { sandbox } = boundary.claudeContainment().settings;
    return {
      writeRoots: sandbox.filesystem.allowWrite,
      // Claude's native sandbox always permits its own temp directories.
      systemTempWritable: true,
      tmpdirWritable: true,
      readsRestricted: false,
      hostUnixSocketsReachable: sandbox.network.allowAllUnixSockets,
      failClosed: sandbox.failIfUnavailable && !sandbox.allowUnsandboxedCommands,
    };
  },
  codex: async ({ service }) => {
    const plan = await resolveCodexPermissionPlan({
      cwd: service,
      allowedRepositoryRoots: [service],
      enforceWorkspaceContainment: true,
      codexHome: path.join(service, '.codex-home'),
      systemConfigPath: path.join(service, 'missing-system-config.toml'),
    });
    const config = plan.workspaceWriteConfig!.sandbox_workspace_write;
    return {
      writeRoots: [plan.cwd, ...config.writable_roots],
      systemTempWritable: !config.exclude_slash_tmp,
      tmpdirWritable: !config.exclude_tmpdir_env_var,
      // workspace-write reads the whole disk and Codex refuses to run without
      // its sandbox. Socket reachability follows the user's own Codex config.
      readsRestricted: false,
      hostUnixSocketsReachable: true,
      failClosed: plan.sandboxMode === 'workspace-write',
    };
  },
  antigravity: async ({ boundary }) => wholeProcessView(boundary.antigravityContainment()),
  opencode: async ({ boundary }) => wholeProcessView(boundary.processContainment()),
};
describe.each(Object.entries(providers))('Sandbox rules on %s', (provider, view) => {
  it('limits writes to the Service folders', async () => {
    const fixture = await makeFixture();
    const sandbox = await view(fixture);
    expect(sandbox.writeRoots).toContain(fixture.service);
    expect(sandbox.writeRoots).not.toContain(fixture.otherService);
    expect(sandbox.writeRoots.every((root) => !fixture.otherService.startsWith(root))).toBe(true);
  });

  it('lets the agent write $TMPDIR', async () => {
    expect((await view(await makeFixture())).tmpdirWritable).toBe(true);
  });

  // OpenCode and Antigravity get /tmp when they move to the shared sandbox, checked below.
  it.skipIf(provider === 'opencode' || provider === 'antigravity')(
    'lets the agent write /tmp',
    async () => {
      expect((await view(await makeFixture())).systemTempWritable).toBe(true);
    },
  );

  it('does not restrict reads', async () => {
    expect((await view(await makeFixture())).readsRestricted).toBe(false);
  });

  it('leaves host Unix sockets such as Docker reachable', async () => {
    expect((await view(await makeFixture())).hostUnixSocketsReachable).toBe(true);
  });

  it('fails rather than running unsandboxed', async () => {
    expect((await view(await makeFixture())).failClosed).toBe(true);
  });
});

const spawnHook = (command: string, input: unknown): Promise<number | null> =>
  new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.once('error', reject);
    child.once('exit', resolve);
    child.stdin.end(JSON.stringify(input));
  });

const sharedRules = async (
  fixture: Fixture,
  input: {
    provider?: SandboxedProvider;
    readOnly?: boolean;
    evaluationWorkspace?: boolean;
    serviceRoots?: string[];
    controlDirectory?: string;
    tempFolders?: string[];
  } = {},
): Promise<SandboxWriteRules> => {
  const base = path.dirname(fixture.service);
  return createSandboxWriteRules({
    provider: 'claude',
    serviceRoots: [fixture.service],
    readOnly: false,
    evaluationWorkspace: false,
    providerFolders: [],
    readOnlyDirectories: [],
    controlDirectory: path.join(base, 'control'),
    tempFolders: [path.join(base, 'temp')],
    ...input,
  });
};

const extraPaths = (rules: SandboxWriteRules): string[] =>
  rules.extraWritable.map((entry) => entry.path);

describe('the shared sandbox rules', () => {
  const everyProvider: SandboxedProvider[] = ['claude', 'codex', 'opencode', 'antigravity'];

  it('gives every provider the same writable places', async () => {
    const fixture = await makeFixture();
    const [first, ...others] = await Promise.all(
      everyProvider.map((provider) => sharedRules(fixture, { provider })),
    );
    for (const rules of others) {
      expect(rules.serviceRoots).toEqual(first!.serviceRoots);
      expect(rules.extraWritable).toEqual(first!.extraWritable);
    }
    expect(extraPaths(first!)).not.toContain(path.join(os.homedir(), '.ssh', 'known_hosts'));
  });

  it("refuses to start when a session could write the sandbox's own files", async () => {
    const fixture = await makeFixture();
    await expect(
      sharedRules(fixture, { controlDirectory: path.join(fixture.service, 'control') }),
    ).rejects.toThrow('would be writable');
    await expect(
      sharedRules(fixture, { tempFolders: [path.dirname(fixture.service)] }),
    ).rejects.toThrow('would be writable');
  });

  it('protects the project settings that run programs outside the sandbox', async () => {
    const fixture = await makeFixture();
    const protectedNames = async (provider: SandboxedProvider): Promise<string[]> =>
      (await sharedRules(fixture, { provider })).protectedFiles.map((file) =>
        path.relative(fixture.service, file),
      );
    expect(await protectedNames('claude')).toEqual([
      '.claude/settings.json',
      '.claude/settings.local.json',
    ]);
    expect(await protectedNames('codex')).toEqual(['.codex/config.toml', '.codex/hooks.json']);
  });

  describe('in a linked worktree', () => {
    const makeWorktree = async () => {
      const fixture = await makeFixture();
      const base = path.dirname(fixture.service);
      const main = path.join(base, 'main');
      const worktree = path.join(base, 'worktree');
      const git = (cwd: string, ...args: string[]) =>
        execFileSync(
          'git',
          [
            '-c',
            'user.name=T',
            '-c',
            'user.email=t@example.invalid',
            '-c',
            'commit.gpgsign=false',
            ...args,
          ],
          { cwd, stdio: 'pipe' },
        );
      await fs.mkdir(main);
      git(main, 'init', '-q');
      git(main, 'commit', '-q', '--allow-empty', '-m', 'start');
      git(main, 'worktree', 'add', '-q', worktree);
      return { fixture, base, worktree, mainGit: path.join(main, '.git') };
    };

    it("opens only the main repository's commit data", async () => {
      const { fixture, worktree, mainGit } = await makeWorktree();
      const paths = extraPaths(await sharedRules(fixture, { serviceRoots: [worktree] }));
      expect(paths).toEqual(
        expect.arrayContaining(
          ['objects', 'refs', 'logs', 'worktrees/worktree'].map((name) => path.join(mainGit, name)),
        ),
      );
      for (const closed of ['', 'config', 'hooks']) {
        expect(paths).not.toContain(path.join(mainGit, closed));
      }
    });

    it.each([{ readOnly: true }, { evaluationWorkspace: true }])(
      'opens none of it for %o',
      async (input) => {
        const { fixture, worktree, mainGit } = await makeWorktree();
        const rules = await sharedRules(fixture, { serviceRoots: [worktree], ...input });
        expect(extraPaths(rules).filter((entry) => entry.startsWith(mainGit))).toEqual([]);
      },
    );

    it('ignores a rewritten .git file that names another repository', async () => {
      const { fixture, base, worktree } = await makeWorktree();
      const forged = path.join(base, 'forged');
      await fs.mkdir(forged);
      await fs.copyFile(path.join(worktree, '.git'), path.join(forged, '.git'));
      const rules = await sharedRules(fixture, { serviceRoots: [forged] });
      expect(extraPaths(rules).filter((entry) => entry.includes(`${path.sep}.git`))).toEqual([]);
    });
  });
});

describe("Claude's file tools", () => {
  it('may write the Service but not its hook settings, by any name', async () => {
    const { service, otherService, boundary } = await makeFixture();
    const settings = path.join(service, '.claude', 'settings.json');
    await fs.mkdir(path.dirname(settings));
    await fs.writeFile(settings, '{}');
    await fs.link(settings, path.join(service, 'linked.json'));

    await expect(boundary.resolveClaudeWriteTarget(path.join(service, 'new.ts'))).resolves.toBe(
      path.join(service, 'new.ts'),
    );
    for (const refused of [
      settings,
      path.join(service, '.claude', 'settings.local.json'),
      path.join(service, '.CLAUDE', 'Settings.Local.json'),
      path.join(service, 'linked.json'),
      path.join(otherService, 'new.ts'),
    ]) {
      await expect(boundary.resolveClaudeWriteTarget(refused), refused).rejects.toThrow();
    }
    await expect(
      boundary.resolveClaudeWriteTarget(path.join(service, 'new.ts'), true),
    ).rejects.toThrow('read-only');
  });

  it('are blocked by the launch hook, also when the check cannot be reached', async () => {
    const { service, otherService, boundary } = await makeFixture();
    const { fileToolHook } = await boundary.claudeLaunch();
    const run = (file: string): Promise<number | null> =>
      spawnHook(fileToolHook.hooks[0]!.command, {
        tool_name: 'Write',
        tool_input: { file_path: file },
      });

    // Claude blocks a tool only for exit code 2.
    await expect(run(path.join(service, 'new.ts'))).resolves.toBe(0);
    await expect(run(path.join(otherService, 'new.ts'))).resolves.toBe(2);
    await boundary.dispose();
    await expect(run(path.join(service, 'new.ts'))).resolves.toBe(2);
  });
});
