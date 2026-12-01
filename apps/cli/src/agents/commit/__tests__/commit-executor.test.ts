import { execFile } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Run } from '../../../run/run';
import {
  createTestRun,
  createTestRunStore,
  createTestRunRegistry,
  createTestRepoMappingStore,
} from '../../../run/run.test-support';
import { RunFileContextReader } from '../../../server/run-file-context-reader';
import { RunChangedFilesReader } from '../../../server/run-changed-files';
import type { CanonicalFileChangeFact } from '../../../run/file-change-facts';
import { CommitReportTool } from '../../submission-tools/create-commit-report-tool';
import { makeCreateReportProxy } from '../../submission-tools/create-report-proxy.test-support';
import { failureMessage } from '../../../run/failure-message';
import {
  CommitGitError,
  CommitReportError,
  CommitScopeChangedError,
  CommitValidationError,
  NothingToCommitError,
} from '../commit-git-error';
import { executeCanonicalCommit } from '../commit-executor';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

const git = async (cwd: string, args: string[]): Promise<string> =>
  (await execFileAsync('git', args, { cwd })).stdout.trim();

const createRepo = async (): Promise<string> => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'heyhey-commit-executor-'));
  tempDirs.push(repo);
  await git(repo, ['init']);
  await git(repo, ['config', 'user.email', 'tests@heyhey.dev']);
  await git(repo, ['config', 'user.name', 'Hey Hey Tests']);
  await writeFile(path.join(repo, 'a.ts'), 'export const value = 1;\n');
  await writeFile(path.join(repo, 'b.ts'), 'export const other = 1;\n');
  await writeFile(path.join(repo, 'unrelated.ts'), 'export const unrelated = 1;\n');
  await git(repo, ['add', 'a.ts', 'b.ts', 'unrelated.ts']);
  await git(repo, ['commit', '-m', 'initial']);
  await writeFile(path.join(repo, 'a.ts'), 'export const value = 2;\n');
  return repo;
};

const makeRun = async (
  repo: string,
  overrides: {
    runId?: string;
    services?: Array<{ id: string; path: string }>;
    taskId?: string | null;
    worktreeState?: Record<string, { repoPath: string; worktreePath: string; branch: string }>;
    projections?: Array<{ serviceId: string; repoRelativePath: string }>;
  } = {},
  runStore = createTestRunStore(),
): Promise<Run> => {
  const run = createTestRun({ runId: overrides.runId ?? 'session-1' }, { runStore });
  run.session.services = overrides.services ?? [{ id: 'service-1', path: repo }];
  run.session.launchServiceId = 'service-1';
  if (overrides.worktreeState !== undefined) {
    run.session.worktreeState = overrides.worktreeState;
  }
  run.session.contextMetadata = {
    ...run.session.contextMetadata,
    launchPlanId: 'plan-1',
  };
  const taskId = overrides.taskId === undefined ? 'task-1' : overrides.taskId;
  run.session.entity =
    taskId === null
      ? { entityType: 'SERVICE', entityId: 'service-1' }
      : { entityType: 'TASK', entityId: taskId };
  await runStore.initialize();
  await runStore.createRun({
    agentic_session_id: run.runId,
    entity: null,
    services: run.session.services,
    launchServiceId: 'service-1',
    provider: 'claude',
    provider_session_id: 'provider-1',
    conversationId: run.conversationId,
    contextMetadata: { ...run.session.contextMetadata, agentSessionId: run.runId },
  });
  vi.spyOn(run, 'getFileChangeProjection').mockReturnValue(
    overrides.projections ?? [{ serviceId: 'service-1', repoRelativePath: 'a.ts' }],
  );
  return run;
};

const makeCommitReportTool = (
  execute: CommitReportTool['execute'] = vi
    .fn<CommitReportTool['execute']>()
    .mockResolvedValue({ content: [] }),
): CommitReportTool => {
  const tool = new CommitReportTool(makeCreateReportProxy());
  vi.spyOn(tool, 'execute').mockImplementation(execute);
  return tool;
};

const makeLogger = () => ({
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn().mockReturnThis(),
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('executeCanonicalCommit', () => {
  it.each([false, true])(
    'keeps a foreign edit out of restored reads (interrupted after Git: %s)',
    async (interrupted) => {
      const repo = await createRepo();
      const store = createTestRunStore();
      const fixture = await makeRun(repo, {}, store);
      const fact: CanonicalFileChangeFact = {
        factId: 'first',
        runId: fixture.runId,
        turnId: 'turn-1',
        provider: 'claude',
        providerSessionId: 'provider-1',
        providerTurnId: null,
        providerThreadId: null,
        serviceId: 'service-1',
        repoRelativePath: 'a.ts',
        occurredAt: new Date().toISOString(),
        evidence: { kind: 'baseline', diff: '', baselineContent: '1', postContent: '2' },
      };
      await store.appendFileChangeFacts(fixture.runId, [fact]);
      const run = createTestRun(
        { runId: fixture.runId, session: fixture.session },
        { runStore: store },
      );
      run.session.promptType = 'commit';
      const proxy = makeCreateReportProxy();
      vi.mocked(proxy.create).mockResolvedValue({ content: [], reportId: 'commit-report' });
      const input = {
        run,
        payload: { userMessage: '' },
        liveFiles: [path.join(repo, 'a.ts')],
        message: 'Update file',
        commitReportTool: new CommitReportTool(proxy),
        logger: makeLogger(),
      };
      if (interrupted) {
        vi.spyOn(run.reportProvenance, 'retain').mockRejectedValueOnce(
          new Error('disk unavailable'),
        );
        await expect(executeCanonicalCommit(input)).rejects.toThrow('disk unavailable');
      } else {
        await executeCanonicalCommit(input);
      }
      const head = await git(repo, ['rev-parse', 'HEAD']);
      await writeFile(input.liveFiles[0]!, 'another session edited this file');

      const reader = new RunFileContextReader(store, createTestRunRegistry(), input.logger);
      const inventory = new RunChangedFilesReader(createTestRepoMappingStore());
      const readInventory = async () => {
        const restored = await reader.read(run.runId);
        return inventory.getLiveRunChangedFilesInventory(
          restored.session,
          restored.getFileChangeProjection(),
        );
      };
      expect(await readInventory()).toEqual([]);
      if (interrupted) {
        const session = await store.getRunMetadata(run.runId);
        if (!session) throw new Error('Missing persisted Run');
        const restarted = createTestRun({ runId: run.runId, session }, { runStore: store });
        restarted.session.promptType = 'commit';
        await executeCanonicalCommit({ ...input, run: restarted });
        expect(restarted.readReportChain().at(-1)?.commitHashes?.[0]?.hash).toBe(
          await git(repo, ['rev-parse', '--short', head]),
        );
        expect(restarted.getFileChangeProjection()).toEqual([]);
      } else {
        expect(run.getFileChangeProjection()).toEqual([]);
        await expect(executeCanonicalCommit(input)).rejects.toThrow();
      }
      expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(head);
      expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe('');
      expect(await store.getFileChangeFacts(run.runId)).toEqual([fact]);
      await store.appendFileChangeFacts(run.runId, [{ ...fact, factId: 'next', turnId: 'turn-2' }]);
      expect(await readInventory()).toMatchObject([{ filePath: 'a.ts' }]);
    },
  );

  it('reports each Run’s own commit when B advances HEAD before A returns from Git', async () => {
    const repo = await createRepo();
    const a = await makeRun(repo);
    const b = await makeRun(repo, {
      runId: 'session-2',
      projections: [{ serviceId: 'service-1', repoRelativePath: 'b.ts' }],
    });
    const hooks = await mkdtemp(path.join(os.tmpdir(), 'commit-hooks-'));
    tempDirs.push(hooks);
    await git(repo, ['config', 'core.hooksPath', hooks]);
    await writeFile(
      path.join(hooks, 'post-commit'),
      [
        '#!/bin/sh',
        'case "$(git log -1 --format=%s)" in',
        'first)',
        'touch .git/first-ready',
        'for i in $(seq 1 200); do test -f .git/second-done && exit 0; sleep 0.05; done',
        ';;',
        'esac',
      ].join('\n'),
      { mode: 0o755 },
    );
    const commit = (run: Run, file: string, message: string) =>
      executeCanonicalCommit({
        run,
        payload: { userMessage: '' },
        liveFiles: [path.join(repo, file)],
        message,
        logger: makeLogger(),
        commitReportTool: makeCommitReportTool(),
      });
    const first = commit(a, 'a.ts', 'first');
    try {
      await vi.waitFor(() => access(path.join(repo, '.git/first-ready')), { timeout: 4000 });
      await writeFile(path.join(repo, 'b.ts'), 'second edit');
      await commit(b, 'b.ts', 'second');
    } finally {
      await writeFile(path.join(repo, '.git/second-done'), '');
      await first;
    }
    expect(a.reportProvenance.pending).toMatchObject({
      files: ['a.ts'],
      hashes: [{ hash: await git(repo, ['rev-parse', '--short', 'HEAD^']) }],
    });
    expect(b.reportProvenance.pending).toMatchObject({
      files: ['b.ts'],
      hashes: [{ hash: await git(repo, ['rev-parse', '--short', 'HEAD']) }],
    });
  });

  it('claims only new same-Run and same-Service records across durable commits', async () => {
    const repo = await createRepo();
    const run = await makeRun(repo);
    run.session.promptType = 'commit';
    const append = (reportId: string, sourceRunId: string, serviceId: string) =>
      run.appendReportChainEntry({
        reportId,
        sourceRunId,
        serviceId,
        reportType: 'IMPLEMENT',
        phase: 'implement',
        createdAt: new Date().toISOString(),
        summary: 'Changed canonical file',
        audience: 'EXTERNAL',
      });
    append('11111111-1111-4111-8111-111111111111', run.runId, 'service-1');
    append('22222222-2222-4222-8222-222222222222', 'another-run', 'service-1');
    append('33333333-3333-4333-8333-333333333333', run.runId, 'service-2');
    const proxy = makeCreateReportProxy();
    vi.mocked(proxy.create)
      .mockResolvedValueOnce({ content: [], reportId: 'commit-report-1' })
      .mockResolvedValue({ content: [], reportId: 'commit-report-2' });
    const tool = new CommitReportTool(proxy);
    const input = {
      run,
      payload: { userMessage: '', taskId: 'task-1', codingSessionId: run.runId },
      liveFiles: [path.join(repo, 'a.ts')],
      message: 'Update file',
      commitReportTool: tool,
      logger: makeLogger() as never,
    };
    await executeCanonicalCommit(input);
    expect(run.readReportChain().at(-1)?.commitHashes?.[0]?.implementReportIds).toEqual([
      '11111111-1111-4111-8111-111111111111',
    ]);
    append('44444444-4444-4444-8444-444444444444', run.runId, 'service-1');
    await writeFile(path.join(repo, 'a.ts'), 'export const value = 3;\n');
    await executeCanonicalCommit(input);
    expect(run.readReportChain().at(-1)?.commitHashes?.[0]?.implementReportIds).toEqual([
      '44444444-4444-4444-8444-444444444444',
    ]);
  });

  it('reports a successful Service when a later Service fails', async () => {
    const first = await createRepo();
    const second = await createRepo();
    await git(second, ['config', 'core.hooksPath', '/dev/null']);
    await git(second, ['config', 'user.name', '']);
    const run = await makeRun(first, {
      services: [
        { id: 'service-1', path: first },
        { id: 'service-2', path: second },
      ],
      projections: [
        { serviceId: 'service-1', repoRelativePath: 'a.ts' },
        { serviceId: 'service-2', repoRelativePath: 'a.ts' },
      ],
    });
    const tool = makeCommitReportTool();
    await expect(
      executeCanonicalCommit({
        run,
        payload: { userMessage: '', taskId: 'task-1', codingSessionId: run.runId },
        liveFiles: [path.join(first, 'a.ts'), path.join(second, 'a.ts')],
        message: 'Update files',
        commitReportTool: tool,
        logger: makeLogger() as never,
      }),
    ).rejects.toThrow();
    expect(tool.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.objectContaining({
          hashes: [expect.objectContaining({ service: 'service-1', implementReportIds: [] })],
        }),
      }),
    );
  });

  it('retries failed durable reporting without producing a second git commit', async () => {
    const repo = await createRepo();
    const run = await makeRun(repo);
    run.session.promptType = 'commit';
    const proxy = makeCreateReportProxy();
    vi.mocked(proxy.create)
      .mockRejectedValueOnce(new Error('lost report response'))
      .mockResolvedValue({ content: [], reportId: 'recovered-report' });
    const input = {
      run,
      payload: { userMessage: '', taskId: 'task-1', codingSessionId: run.runId },
      liveFiles: [path.join(repo, 'a.ts')],
      message: 'Update file',
      commitReportTool: new CommitReportTool(proxy),
      logger: makeLogger() as never,
    };
    await expect(executeCanonicalCommit(input)).rejects.toThrow(CommitReportError);
    const head = await git(repo, ['rev-parse', 'HEAD']);
    expect(run.reportProvenance.pending?.hashes[0]?.hash).toBe(head.slice(0, 7));
    await executeCanonicalCommit(input);
    expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(run.reportProvenance.pending).toBeUndefined();
    expect(proxy.create).toHaveBeenCalledTimes(2);
    expect(vi.mocked(proxy.create).mock.calls[1]?.[0]).toEqual(
      vi.mocked(proxy.create).mock.calls[0]?.[0],
    );
  });

  it('commits only canonical files with runtime-owned trailers and emits COMMIT evidence', async () => {
    const repo = await createRepo();
    const execute = vi.fn().mockResolvedValue({ content: [] });
    const reportTool = makeCommitReportTool(execute);
    const run = await makeRun(repo);
    await writeFile(path.join(repo, 'unrelated.ts'), 'export const unrelated = 2;\n');
    await git(repo, ['add', 'unrelated.ts']);

    await executeCanonicalCommit({
      run,
      payload: { userMessage: '', taskId: 'task-1', codingSessionId: 'session-1' },
      liveFiles: [path.join(repo, 'a.ts')],
      message: 'fix: update canonical value',
      commitReportTool: reportTool,
      logger: makeLogger() as never,
    });

    const body = await git(repo, ['show', '-s', '--format=%B', 'HEAD']);
    expect(body).toContain('fix: update canonical value');
    expect(body).toContain('Task-Id: task-1');
    expect(body).toContain('Plan-Id: plan-1');
    expect(body).toContain('Coding-Session-Id: session-1');
    expect(await git(repo, ['show', '--format=', '--name-only', 'HEAD'])).toBe('a.ts');
    expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe('unrelated.ts');
    const hash = await git(repo, ['rev-parse', '--short', 'HEAD']);
    const branch = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
    expect(execute).toHaveBeenCalledWith({
      runId: 'session-1',
      run,
      args: {
        summary: 'fix: update canonical value',
        files: ['a.ts'],
        hashes: [{ service: 'service-1', hash, branch, implementReportIds: [] }],
      },
    });
    const args = execute.mock.calls[0]![0].args;
    expect(JSON.stringify(args)).not.toContain(repo);
  });

  it.each([
    { staged: false, withEdit: false },
    { staged: true, withEdit: false },
    { staged: false, withEdit: true },
    { staged: true, withEdit: true },
  ])(
    'commits deletion (staged=$staged, withEdit=$withEdit) without unrelated staged changes',
    async ({ staged, withEdit }) => {
      const repo = await createRepo();
      await rm(path.join(repo, 'b.ts'));
      if (staged) {
        await git(repo, ['add', '--', 'b.ts']);
      }
      await rm(path.join(repo, 'unrelated.ts'));
      await git(repo, ['add', '--', 'unrelated.ts']);
      const files = withEdit ? ['a.ts', 'b.ts'] : ['b.ts'];
      const execute = vi.fn().mockResolvedValue({ content: [] });
      await executeCanonicalCommit({
        run: await makeRun(repo, {
          projections: files.map((repoRelativePath) => ({
            serviceId: 'service-1',
            repoRelativePath,
          })),
        }),
        payload: { userMessage: '' },
        liveFiles: files.map((file) => path.join(repo, file)),
        message: 'Remove obsolete file',
        commitReportTool: makeCommitReportTool(execute),
        logger: makeLogger(),
      });
      expect(await git(repo, ['show', '--format=', '--name-status', 'HEAD'])).toBe(
        withEdit ? 'M\ta.ts\nD\tb.ts' : 'D\tb.ts',
      );
      expect(await git(repo, ['diff', '--cached', '--name-status'])).toBe('D\tunrelated.ts');
      expect(execute).toHaveBeenCalledWith(
        expect.objectContaining({ args: expect.objectContaining({ files }) }),
      );
    },
  );

  it('stages a recreated file even when its deletion was previously staged', async () => {
    const repo = await createRepo();
    await rm(path.join(repo, 'a.ts'));
    await git(repo, ['add', '--', 'a.ts']);
    await writeFile(path.join(repo, 'a.ts'), 'recreated\n');
    await executeCanonicalCommit({
      run: await makeRun(repo),
      payload: { userMessage: '' },
      liveFiles: [path.join(repo, 'a.ts')],
      message: 'Recreate file',
      commitReportTool: makeCommitReportTool(),
      logger: makeLogger(),
    });
    expect(await git(repo, ['show', 'HEAD:a.ts'])).toBe('recreated');
  });

  it('exposes the missing path and Git reason without publishing a successful report', async () => {
    const repo = await createRepo();
    const execute = vi.fn();
    const error = await executeCanonicalCommit({
      run: await makeRun(repo, {
        projections: [{ serviceId: 'service-1', repoRelativePath: 'missing.ts' }],
      }),
      payload: { userMessage: '' },
      liveFiles: [path.join(repo, 'missing.ts')],
      message: 'Private generated commit message',
      commitReportTool: makeCommitReportTool(execute),
      logger: makeLogger(),
    }).catch((error) => error);
    expect(error).toBeInstanceOf(CommitGitError);
    const response = failureMessage('EXECUTION_FAILED', [], { cause: error.message });
    expect(response).toContain("pathspec 'missing.ts' did not match any files");
    expect(response).not.toContain('Private generated commit message');
    expect(execute).not.toHaveBeenCalled();
  });

  it('reports the files recorded in the resulting commit rather than every validated path', async () => {
    const repo = await createRepo();
    const execute = vi.fn().mockResolvedValue({ content: [] });

    await executeCanonicalCommit({
      run: await makeRun(repo, {
        projections: [
          { serviceId: 'service-1', repoRelativePath: 'a.ts' },
          { serviceId: 'service-1', repoRelativePath: 'b.ts' },
        ],
      }),
      payload: { userMessage: '', taskId: 'task-1', codingSessionId: 'session-1' },
      liveFiles: [path.join(repo, 'a.ts'), path.join(repo, 'b.ts')],
      message: 'fix: report committed files',
      commitReportTool: makeCommitReportTool(execute),
      logger: makeLogger() as never,
    });

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.objectContaining({ files: ['a.ts'] }),
      }),
    );
  });

  it('commits a taskless Service Run with Agent Session and Service traceability', async () => {
    const repo = await createRepo();
    const execute = vi.fn().mockResolvedValue({ content: [] });
    const run = await makeRun(repo, { taskId: null });

    await executeCanonicalCommit({
      run,
      payload: { userMessage: '', codingSessionId: 'session-1' },
      liveFiles: [path.join(repo, 'a.ts')],
      message: 'fix: update service value',
      commitReportTool: makeCommitReportTool(execute),
      logger: makeLogger() as never,
    });

    const body = await git(repo, ['show', '-s', '--format=%B', 'HEAD']);
    expect(body).not.toContain('Task-Id:');
    expect(body).toContain('Plan-Id: plan-1');
    expect(body).toContain('Coding-Session-Id: session-1');
    expect(body).toContain('Service-Id: service-1');
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ runId: 'session-1', run }));
  });

  it.each([
    ['TASK', 'task-1'],
    ['DESIGN_DOC', 'doc-1'],
  ] as const)(
    'commits an Entity Conversation about a %s with Agent Session and Service traceability',
    async (entityType, entityId) => {
      const repo = await createRepo();
      const run = await makeRun(repo);
      run.session.entity = { entityType, entityId };
      run.session.startedPromptTypes = ['entity_conversation', 'commit'];

      await executeCanonicalCommit({
        run,
        payload: { userMessage: '', codingSessionId: 'session-1' },
        liveFiles: [path.join(repo, 'a.ts')],
        message: 'fix: update value from conversation',
        commitReportTool: makeCommitReportTool(),
        logger: makeLogger() as never,
      });

      const body = await git(repo, ['show', '-s', '--format=%B', 'HEAD']);
      expect(body).not.toContain('Task-Id:');
      expect(body).toContain('Coding-Session-Id: session-1');
      expect(body).toContain('Service-Id: service-1');
    },
  );

  it('still rejects an Entity Conversation without a valid launch Service before staging', async () => {
    const repo = await createRepo();
    const run = await makeRun(repo);
    run.session.startedPromptTypes = ['entity_conversation'];
    run.session.launchServiceId = 'unselected-service';

    await expect(
      executeCanonicalCommit({
        run,
        payload: { userMessage: '' },
        liveFiles: [path.join(repo, 'a.ts')],
        message: 'fix: reject',
        commitReportTool: makeCommitReportTool(),
        logger: makeLogger() as never,
      }),
    ).rejects.toThrow('no valid Service execution scope');
    expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe('');
  });

  it('emits one report after committing every selected service', async () => {
    const firstRepo = await createRepo();
    const secondRepo = await createRepo();
    await git(secondRepo, ['checkout', '-b', 'second-checkout']);
    const execute = vi.fn().mockResolvedValue({ content: [] });

    const run = await makeRun(firstRepo, {
      services: [
        { id: 'service-1', path: firstRepo },
        { id: 'service-2', path: secondRepo },
      ],
      projections: [
        { serviceId: 'service-1', repoRelativePath: 'a.ts' },
        { serviceId: 'service-2', repoRelativePath: 'a.ts' },
      ],
    });

    await executeCanonicalCommit({
      run,
      payload: { userMessage: '', taskId: 'task-1', codingSessionId: 'session-1' },
      liveFiles: [path.join(firstRepo, 'a.ts'), path.join(secondRepo, 'a.ts')],
      message: 'fix: commit all selected services',
      commitReportTool: makeCommitReportTool(execute),
      logger: makeLogger() as never,
    });

    const firstHash = await git(firstRepo, ['rev-parse', '--short', 'HEAD']);
    const secondHash = await git(secondRepo, ['rev-parse', '--short', 'HEAD']);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith({
      runId: 'session-1',
      run,
      args: {
        summary: 'fix: commit all selected services',
        files: ['a.ts', 'a.ts'],
        hashes: [
          {
            service: 'service-1',
            hash: firstHash,
            branch: await git(firstRepo, ['rev-parse', '--abbrev-ref', 'HEAD']),
            implementReportIds: [],
          },
          {
            service: 'service-2',
            hash: secondHash,
            branch: 'second-checkout',
            implementReportIds: [],
          },
        ],
      },
    });
  });

  it('commits canonical files in the active worktree without mutating the host checkout', async () => {
    const repo = await createRepo();
    const worktree = await mkdtemp(path.join(os.tmpdir(), 'heyhey-commit-worktree-'));
    tempDirs.push(worktree);
    await rm(worktree, { recursive: true, force: true });
    await git(repo, ['worktree', 'add', '-b', 'session-worktree', worktree]);
    await writeFile(path.join(worktree, 'a.ts'), 'export const value = 3;\n');
    await writeFile(path.join(worktree, 'unrelated.ts'), 'export const unrelated = 3;\n');
    await git(worktree, ['add', 'unrelated.ts']);
    const hostHead = await git(repo, ['rev-parse', 'HEAD']);
    const execute = vi.fn().mockResolvedValue({ content: [] });
    const logger = makeLogger();
    const run = await makeRun(repo, {
      worktreeState: {
        'service-1': {
          repoPath: repo,
          worktreePath: worktree,
          branch: 'session-worktree',
        },
      },
    });

    await executeCanonicalCommit({
      run,
      payload: { userMessage: '', taskId: 'task-1', codingSessionId: 'session-1' },
      liveFiles: [path.join(worktree, 'a.ts')],
      message: 'fix: commit active worktree',
      commitReportTool: makeCommitReportTool(execute),
      logger: logger as never,
    });

    expect(await git(worktree, ['show', '--format=', '--name-only', 'HEAD'])).toBe('a.ts');
    expect(await git(worktree, ['diff', '--cached', '--name-only'])).toBe('unrelated.ts');
    expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(hostHead);
    expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe('');
    expect(await git(repo, ['status', '--short', '--', 'a.ts'])).toBe('M a.ts');
    const hash = await git(worktree, ['rev-parse', '--short', 'HEAD']);
    expect(execute).toHaveBeenCalledWith({
      runId: 'session-1',
      run,
      args: {
        summary: 'fix: commit active worktree',
        files: ['a.ts'],
        hashes: [
          { service: 'service-1', hash, branch: 'session-worktree', implementReportIds: [] },
        ],
      },
    });
    const args = execute.mock.calls[0]![0].args;
    expect(JSON.stringify(args)).not.toContain(worktree);
    expect(JSON.stringify(args)).not.toContain(repo);
    expect(logger.debug).toHaveBeenCalledWith(
      'local.commit_runtime.live_file_canonical_membership_checked',
      expect.objectContaining({
        runId: 'session-1',
        liveFile: path.join(worktree, 'a.ts'),
        serviceId: 'service-1',
        repositoryRoot: worktree,
        repoRelativePath: 'a.ts',
        canonicalMatch: true,
      }),
    );
    expect(logger.debug).toHaveBeenCalledWith(
      'local.commit_runtime.git_operation_started',
      expect.objectContaining({
        runId: 'session-1',
        serviceId: 'service-1',
        repositoryRoot: worktree,
        operation: 'commit',
        files: ['a.ts'],
      }),
    );
  });

  it('rejects a live file outside the active worktree before staging', async () => {
    const repo = await createRepo();
    const worktree = await mkdtemp(path.join(os.tmpdir(), 'heyhey-commit-worktree-'));
    tempDirs.push(worktree);
    await rm(worktree, { recursive: true, force: true });
    await git(repo, ['worktree', 'add', '-b', 'session-worktree', worktree]);

    const logger = makeLogger();
    await expect(
      executeCanonicalCommit({
        run: await makeRun(repo, {
          worktreeState: {
            'service-1': {
              repoPath: repo,
              worktreePath: worktree,
              branch: 'session-worktree',
            },
          },
        }),
        payload: { userMessage: '' },
        liveFiles: [path.join(repo, 'a.ts')],
        message: 'fix: reject host checkout path',
        commitReportTool: makeCommitReportTool(),
        logger: logger as never,
      }),
    ).rejects.toThrow('outside the selected service workspaces');

    expect(logger.warn).toHaveBeenCalledWith(
      'local.commit_runtime.live_file_resolution_failed',
      expect.objectContaining({
        runId: 'session-1',
        liveFile: path.join(repo, 'a.ts'),
        serviceWorkspaces: [
          expect.objectContaining({
            serviceId: 'service-1',
            configuredRepositoryRoot: repo,
            activeRepositoryRoot: worktree,
          }),
        ],
      }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      'local.commit_runtime.failed',
      expect.objectContaining({
        runId: 'session-1',
        canonicalFileCount: 1,
        serviceWorkspaces: [expect.objectContaining({ activeRepositoryRoot: worktree })],
      }),
    );
    expect(await git(worktree, ['diff', '--cached', '--name-only'])).toBe('');
    expect(await git(worktree, ['status', '--short', '--', 'a.ts'])).toBe('');
    expect(await git(repo, ['status', '--short', '--', 'a.ts'])).toBe('M a.ts');
  });

  it('fails before staging when canonical Run facts reference an unavailable service', async () => {
    const repo = await createRepo();

    await expect(
      executeCanonicalCommit({
        run: await makeRun(repo, { services: [{ id: 'different-service', path: repo }] }),
        payload: { userMessage: '' },
        liveFiles: [path.join(repo, 'a.ts')],
        message: 'fix: update canonical value',
        commitReportTool: makeCommitReportTool(),
        logger: makeLogger() as never,
      }),
    ).rejects.toThrow('canonical Run facts reference unavailable service service-1');

    expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe('');
    expect(await git(repo, ['status', '--short', '--', 'a.ts'])).toBe('M a.ts');
  });

  it('fails before staging when caller traceability disagrees with Run context', async () => {
    const repo = await createRepo();

    await expect(
      executeCanonicalCommit({
        run: await makeRun(repo),
        payload: { userMessage: '', taskId: 'different-task' },
        liveFiles: [path.join(repo, 'a.ts')],
        message: 'fix: update canonical value',
        commitReportTool: makeCommitReportTool(),
        logger: makeLogger() as never,
      }),
    ).rejects.toThrow('caller task identifier disagrees');

    expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe('');
  });

  it('rejects caller task attribution for a taskless Service Run before staging', async () => {
    const repo = await createRepo();

    await expect(
      executeCanonicalCommit({
        run: await makeRun(repo, { taskId: null }),
        payload: { userMessage: '', taskId: 'caller-task' },
        liveFiles: [path.join(repo, 'a.ts')],
        message: 'fix: reject caller task attribution',
        commitReportTool: makeCommitReportTool(),
        logger: makeLogger() as never,
      }),
    ).rejects.toThrow('taskless Run cannot accept caller task traceability');

    expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe('');
  });

  it('rejects invalid taskless Service scope before staging', async () => {
    const repo = await createRepo();
    const run = await makeRun(repo, { taskId: null });
    run.session.entity = { entityType: 'SERVICE', entityId: 'unselected-service' };

    await expect(
      executeCanonicalCommit({
        run,
        payload: { userMessage: '' },
        liveFiles: [path.join(repo, 'a.ts')],
        message: 'fix: reject invalid service scope',
        commitReportTool: makeCommitReportTool(),
        logger: makeLogger() as never,
      }),
    ).rejects.toThrow('taskless Run has no valid Service execution scope');

    expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe('');
  });

  it('does not emit a report when the validated scope has no current commit', async () => {
    const repo = await createRepo();
    const execute = vi.fn();

    await expect(
      executeCanonicalCommit({
        run: await makeRun(repo, {
          projections: [{ serviceId: 'service-1', repoRelativePath: 'b.ts' }],
        }),
        payload: { userMessage: '' },
        liveFiles: [path.join(repo, 'b.ts')],
        message: 'fix: do not report empty commit',
        commitReportTool: makeCommitReportTool(execute),
        logger: makeLogger() as never,
      }),
    ).rejects.toThrow();

    expect(execute).not.toHaveBeenCalled();
  });
});

describe('executeCanonicalCommit with a Changes page commit scope', () => {
  const twoServiceRun = async () => {
    const firstRepo = await createRepo();
    const secondRepo = await createRepo();
    await git(secondRepo, ['checkout', '-b', 'dev']);
    const run = await makeRun(firstRepo, {
      services: [
        { id: 'service-1', path: firstRepo },
        { id: 'service-2', path: secondRepo },
      ],
      projections: [
        { serviceId: 'service-1', repoRelativePath: 'a.ts' },
        { serviceId: 'service-2', repoRelativePath: 'a.ts' },
      ],
    });
    recordImplement(run, FIRST_SERVICE_RECORD, 'service-1');
    recordImplement(run, CONFIRMED_RECORD, 'service-2');
    return { firstRepo, secondRepo, run };
  };
  const REQUEST_ID = '0b9c6a52-4a8e-4c43-9a3e-6f1d2c7b8e90';
  const FIRST_SERVICE_RECORD = '5a1f0c3e-2b4d-4e6f-8a9b-0c1d2e3f4a5b';
  const CONFIRMED_RECORD = '6b2e1d4f-3c5e-4f70-9bac-1d2e3f4a5b6c';
  const LATE_RECORD = '7c3f2e50-4d6f-4081-8cbd-2e3f4a5b6c7d';
  const recordImplement = (run: Run, reportId: string, serviceId: string) =>
    run.appendReportChainEntry({
      reportId,
      sourceRunId: run.runId,
      serviceId,
      reportType: 'IMPLEMENT',
      phase: 'implement',
      createdAt: new Date().toISOString(),
      summary: 'Changed canonical file',
      audience: 'EXTERNAL',
    });
  const devScope = {
    requestId: REQUEST_ID,
    serviceId: 'service-2',
    implementReportIds: [CONFIRMED_RECORD],
    place: { kind: 'MAIN_FOLDER' as const, branch: 'dev' },
  };

  it('commits only the confirmed Service and leaves unrelated staged work alone', async () => {
    const { firstRepo, secondRepo, run } = await twoServiceRun();
    await writeFile(path.join(secondRepo, 'unrelated.ts'), 'export const unrelated = 9;\n');
    await git(secondRepo, ['add', 'unrelated.ts']);
    const firstHead = await git(firstRepo, ['rev-parse', 'HEAD']);
    const execute = vi.fn().mockResolvedValue({ content: [] });

    await executeCanonicalCommit({
      run,
      payload: { userMessage: '', taskId: 'task-1', commitScope: devScope },
      liveFiles: [path.join(firstRepo, 'a.ts'), path.join(secondRepo, 'a.ts')],
      message: 'fix: commit one service',
      commitReportTool: makeCommitReportTool(execute),
      logger: makeLogger() as never,
    });

    expect(await git(secondRepo, ['show', '--format=', '--name-only', 'HEAD'])).toBe('a.ts');
    expect(await git(secondRepo, ['diff', '--cached', '--name-only'])).toBe('unrelated.ts');
    expect(await git(firstRepo, ['rev-parse', 'HEAD'])).toBe(firstHead);
    expect(await git(firstRepo, ['status', '--short', '--', 'a.ts'])).toBe('M a.ts');
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.objectContaining({
          hashes: [
            expect.objectContaining({
              service: 'service-2',
              branch: 'dev',
              hash: await git(secondRepo, ['rev-parse', '--short', 'HEAD']),
              implementReportIds: [CONFIRMED_RECORD],
              requestId: REQUEST_ID,
            }),
          ],
        }),
      }),
    );
  });

  it('stops before staging when the workspace moved to another branch after the preview', async () => {
    const { secondRepo, run } = await twoServiceRun();
    await git(secondRepo, ['checkout', '-b', 'moved']);
    const head = await git(secondRepo, ['rev-parse', 'HEAD']);
    const execute = vi.fn();

    const result = executeCanonicalCommit({
      run,
      payload: { userMessage: '', taskId: 'task-1', commitScope: devScope },
      liveFiles: [path.join(secondRepo, 'a.ts')],
      message: 'fix: must not land on moved',
      commitReportTool: makeCommitReportTool(execute),
      logger: makeLogger() as never,
    });

    await expect(result).rejects.toBeInstanceOf(CommitValidationError);
    await expect(result).rejects.toThrow('Nothing was staged');
    expect(await git(secondRepo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(await git(secondRepo, ['diff', '--cached', '--name-only'])).toBe('');
    expect(execute).not.toHaveBeenCalled();
  });

  it('commits in the confirmed worktree, compared as git reports it', async () => {
    const repo = await createRepo();
    const worktree = await mkdtemp(path.join(os.tmpdir(), 'heyhey-scoped-worktree-'));
    tempDirs.push(worktree);
    await rm(worktree, { recursive: true, force: true });
    await git(repo, ['worktree', 'add', '-b', 'feature-x', worktree]);
    await writeFile(path.join(worktree, 'a.ts'), 'export const value = 4;\n');
    const run = await makeRun(repo, {
      worktreeState: {
        'service-1': { repoPath: repo, worktreePath: worktree, branch: 'feature-x' },
      },
    });
    recordImplement(run, CONFIRMED_RECORD, 'service-1');

    await executeCanonicalCommit({
      run,
      payload: {
        userMessage: '',
        taskId: 'task-1',
        commitScope: {
          requestId: REQUEST_ID,
          serviceId: 'service-1',
          implementReportIds: [CONFIRMED_RECORD],
          place: {
            kind: 'WORKTREE',
            branch: 'feature-x',
            worktreePath: await git(worktree, ['rev-parse', '--show-toplevel']),
          },
        },
      },
      liveFiles: [path.join(worktree, 'a.ts')],
      message: 'fix: commit in the worktree',
      commitReportTool: makeCommitReportTool(),
      logger: makeLogger() as never,
    });

    expect(await git(worktree, ['show', '--format=', '--name-only', 'HEAD'])).toBe('a.ts');
  });

  it('stops before staging when a change record was added after the user confirmed', async () => {
    const { secondRepo, run } = await twoServiceRun();
    recordImplement(run, LATE_RECORD, 'service-2');
    const head = await git(secondRepo, ['rev-parse', 'HEAD']);
    const execute = vi.fn();

    const result = executeCanonicalCommit({
      run,
      payload: { userMessage: '', taskId: 'task-1', commitScope: devScope },
      liveFiles: [path.join(secondRepo, 'a.ts')],
      message: 'fix: must not include the late record',
      commitReportTool: makeCommitReportTool(execute),
      logger: makeLogger() as never,
    });

    await expect(result).rejects.toBeInstanceOf(CommitScopeChangedError);
    expect(await git(secondRepo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(await git(secondRepo, ['diff', '--cached', '--name-only'])).toBe('');
    expect(execute).not.toHaveBeenCalled();
  });

  it('treats a symlinked spelling of the confirmed worktree as the same place', async () => {
    const repo = await createRepo();
    const worktree = await mkdtemp(path.join(os.tmpdir(), 'heyhey-scoped-worktree-'));
    const links = await mkdtemp(path.join(os.tmpdir(), 'heyhey-scoped-links-'));
    tempDirs.push(worktree, links);
    await rm(worktree, { recursive: true, force: true });
    await git(repo, ['worktree', 'add', '-b', 'feature-y', worktree]);
    await writeFile(path.join(worktree, 'a.ts'), 'export const value = 5;\n');
    const linkedWorktree = path.join(links, 'linked');
    await symlink(worktree, linkedWorktree);
    const run = await makeRun(repo, {
      worktreeState: {
        'service-1': { repoPath: repo, worktreePath: linkedWorktree, branch: 'feature-y' },
      },
    });
    recordImplement(run, CONFIRMED_RECORD, 'service-1');

    await executeCanonicalCommit({
      run,
      payload: {
        userMessage: '',
        taskId: 'task-1',
        commitScope: {
          requestId: REQUEST_ID,
          serviceId: 'service-1',
          implementReportIds: [CONFIRMED_RECORD],
          place: { kind: 'WORKTREE', branch: 'feature-y', worktreePath: linkedWorktree },
        },
      },
      liveFiles: [path.join(linkedWorktree, 'a.ts')],
      message: 'fix: commit through the link',
      commitReportTool: makeCommitReportTool(),
      logger: makeLogger() as never,
    });

    expect(await git(worktree, ['show', '--format=', '--name-only', 'HEAD'])).toBe('a.ts');
  });

  it('skips a Service with nothing left to commit', async () => {
    const { firstRepo, run } = await twoServiceRun();

    await expect(
      executeCanonicalCommit({
        run,
        payload: { userMessage: '', taskId: 'task-1', commitScope: devScope },
        liveFiles: [path.join(firstRepo, 'a.ts')],
        message: 'fix: nothing here',
        commitReportTool: makeCommitReportTool(),
        logger: makeLogger() as never,
      }),
    ).rejects.toBeInstanceOf(NothingToCommitError);
  });
});
