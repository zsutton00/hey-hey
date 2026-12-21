import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type { Run } from '../../run/run';
import { NOOP_LOGGER } from '../../server/logger';
import { CommitValidationError } from '../commit/commit-git-error';
import { ChangesCommitUnfinishedError } from './changes-commit-unfinished-error';
import type { SubagentPermissionContext } from '../prompt-type-handler';
import type { CreateReportProxy } from '../submission-tools/create-report-proxy';
import { makeCreateReportProxy } from '../submission-tools/create-report-proxy.test-support';
import type { PassThroughSubmissionToolDeclaration } from '../submission-tools/types';
import { decideChangesCommitPermission } from './changes-commit-permission';
import { ChangesCommitHandler, CHANGES_COMMIT_MCP_ALLOWED_TOOLS } from './changes-commit.handler';
import { ChangesCommitStateStore, type ChangesCommitRequestState } from './changes-commit-state';
import { createFinishCommitRequestTool, createRecordCommitTool } from './changes-commit-tools';
import { CommitReportTool } from '../submission-tools/create-commit-report-tool';

const REQUEST_ID = '0b9c6a52-4a8e-4c43-9a3e-6f1d2c7b8e90';
const SERVICE_ID = '55555555-5555-4555-8555-555555555555';
const TASK_ID = '6b2e1d4f-3c5e-4f70-9bac-1d2e3f4a5b6c';
const RECORD_IN_CHECKOUT = '11111111-1111-4111-8111-111111111111';
const RECORD_ELSEWHERE = '22222222-2222-4222-8222-222222222222';

const roots: string[] = [];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();

const makeRepo = (): string => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'changes-commit-')));
  roots.push(repo);
  git(repo, 'init', '-q', '-b', 'dev');
  writeFileSync(path.join(repo, '.gitignore'), 'build/\n');
  writeFileSync(path.join(repo, 'base.ts'), 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  return repo;
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const permission = (repo: string, toolName: string, input: Record<string, unknown>) =>
  decideChangesCommitPermission(
    {
      toolName,
      input,
      touchedFiles: [],
      touchedFilesSet: new Set(),
      allowedRepoRoots: new Set([repo]),
      logger: NOOP_LOGGER,
      runId: 'run-1',
    } satisfies SubagentPermissionContext,
    new Set(CHANGES_COMMIT_MCP_ALLOWED_TOOLS),
  );

const bash = (repo: string, command: string) => permission(repo, 'Bash', { command });

describe('Changes page commit agent permissions', () => {
  let repo: string;
  beforeEach(() => {
    repo = makeRepo();
  });

  it('never pushes, force-adds ignored files, or rewrites and discards work', async () => {
    for (const command of [
      `git -C ${repo} push`,
      `git -C ${repo} push origin dev`,
      `git -C ${repo} add -f build/out.js`,
      `git -C ${repo} add --force build/out.js`,
      `git -C ${repo} reset --hard`,
      `git -C ${repo} checkout -- base.ts`,
      `git -C ${repo} stash`,
      `git -C ${repo} clean -fd`,
      `git -C ${repo} commit --amend -m x`,
      `git -C ${repo} commit -a -m x`,
      `git -C ${repo} restore base.ts`,
      `git -C ${repo} -c core.hooksPath=/tmp commit -m x`,
      `git -C ${repo} status && git -C ${repo} push`,
      'rm -rf build',
    ]) {
      await expect(bash(repo, command), command).resolves.toMatchObject({ behavior: 'deny' });
    }
  });

  it('allows inspection, staging, unstaging and a plain commit of safe files', async () => {
    writeFileSync(path.join(repo, 'feature.ts'), 'feature\n');
    for (const command of [
      `git -C ${repo} status --porcelain=v1 --untracked-files=all`,
      `git -C ${repo} diff`,
      `git -C ${repo} log --oneline -- base.ts`,
      `git -C ${repo} add -- feature.ts`,
      `git -C ${repo} restore --staged -- feature.ts`,
    ]) {
      await expect(bash(repo, command), command).resolves.toEqual({ behavior: 'allow' });
    }
    git(repo, 'add', 'feature.ts');
    await expect(
      bash(repo, `git -C ${repo} commit -m "feat: add feature" -m "Task Id ${TASK_ID}"`),
    ).resolves.toEqual({ behavior: 'allow' });
  });

  it('refuses a commit while credentials or a force-added ignored file is staged, naming them', async () => {
    writeFileSync(path.join(repo, '.env.local'), 'TOKEN=secret\n');
    git(repo, 'add', '.env.local');
    const credentials = await bash(repo, `git -C ${repo} commit -m "chore: env"`);
    expect(credentials).toMatchObject({ behavior: 'deny' });
    expect(credentials.behavior === 'deny' ? credentials.message : '').toContain('.env.local');

    git(repo, 'restore', '--staged', '.env.local');
    writeFileSync(path.join(repo, 'build-output.js'), 'x\n');
    writeFileSync(path.join(repo, '.gitignore'), 'build/\nbuild-output.js\n');
    git(repo, 'add', '-f', 'build-output.js');
    const ignored = await bash(repo, `git -C ${repo} commit -m "chore: build"`);
    expect(ignored).toMatchObject({ behavior: 'deny' });
    expect(ignored.behavior === 'deny' ? ignored.message : '').toContain('build-output.js');
  });

  it('keeps reads inside the checkout and allows only its own tools', async () => {
    await expect(
      permission(repo, 'Read', { file_path: path.join(repo, 'base.ts') }),
    ).resolves.toEqual({ behavior: 'allow' });
    await expect(permission(repo, 'Read', { file_path: '/etc/hosts' })).resolves.toMatchObject({
      behavior: 'deny',
    });
    await expect(permission(repo, 'mcp__heyhey-platform__get_changes', {})).resolves.toEqual({
      behavior: 'allow',
    });
    await expect(
      permission(repo, 'mcp__heyhey-platform__edit_work_item', {}),
    ).resolves.toMatchObject({ behavior: 'deny' });
    await expect(
      permission(repo, 'mcp__heyhey-submission-tools__record_commit', {}),
    ).resolves.toEqual({ behavior: 'allow' });
    await expect(permission(repo, 'Edit', {})).resolves.toMatchObject({ behavior: 'deny' });
  });
});

const makeFakeRun = (): Run =>
  ({
    runId: 'run-1',
    taskId: undefined,
    conversationId: 'conversation-1',
    projectId: 'project-1',
    session: { promptType: 'changes_commit', startedPromptTypes: [] },
    reportProvenance: { recordEntry: vi.fn(), settle: vi.fn() },
    appendReportChainEntry: vi.fn(),
    recordPreviousProviderSession: vi.fn(),
  }) as unknown as Run;

describe('Changes page commit reporting', () => {
  let repo: string;
  let store: ChangesCommitStateStore;
  let state: ChangesCommitRequestState;
  let recordCommit: PassThroughSubmissionToolDeclaration;
  let finish: PassThroughSubmissionToolDeclaration;
  let proxyCreate: MockInstance<CreateReportProxy['create']>;
  let existingHash: string;
  const run = makeFakeRun();

  beforeEach(() => {
    repo = makeRepo();
    writeFileSync(path.join(repo, 'old.ts'), 'old work\n');
    git(repo, 'add', 'old.ts');
    git(repo, 'commit', '-q', '-m', 'old work committed by hand');
    existingHash = git(repo, 'rev-parse', 'HEAD');

    store = new ChangesCommitStateStore();
    state = {
      requestId: REQUEST_ID,
      serviceId: SERVICE_ID,
      repoRoot: repo,
      checkout: { kind: 'MAIN_FOLDER', branch: 'dev' },
      baselineHead: existingHash,
      allowedRecordIds: new Set([RECORD_IN_CHECKOUT]),
      recordedHashes: new Set(),
      leftUncommitted: null,
      refusedCommands: [],
      logger: NOOP_LOGGER,
      completedNoticePosted: false,
    };
    store.set('run-1', state);

    const proxy = makeCreateReportProxy();
    proxyCreate = vi
      .spyOn(proxy, 'create')
      .mockResolvedValue({ content: [], reportId: 'report-1' });
    recordCommit = createRecordCommitTool(store, new CommitReportTool(proxy));
    finish = createFinishCommitRequestTool(store);
  });

  const call = (tool: PassThroughSubmissionToolDeclaration, args: Record<string, unknown>) =>
    tool.execute({ runId: 'run-1', run, args });

  const emittedHash = () => {
    const payload = proxyCreate.mock.calls.at(-1)?.[0].args['payload'] as {
      hashes: Array<Record<string, unknown>>;
    };
    return payload.hashes[0];
  };

  it('emits a COMMIT entry for a commit made in the run, with attribution read from git', async () => {
    writeFileSync(path.join(repo, 'feature.ts'), 'feature\n');
    git(repo, 'add', 'feature.ts');
    git(repo, 'commit', '-q', '-m', 'feat: add feature', '-m', `Task Id ${TASK_ID}`);
    const hash = git(repo, 'rev-parse', 'HEAD');

    await call(recordCommit, { hash: hash.slice(0, 10), implementReportIds: [RECORD_IN_CHECKOUT] });

    expect(emittedHash()).toEqual({
      service: SERVICE_ID,
      hash,
      branch: 'dev',
      implementReportIds: [RECORD_IN_CHECKOUT],
      requestId: REQUEST_ID,
      origin: 'created',
      subject: 'feat: add feature',
      taskIds: [TASK_ID],
    });
  });

  it('links records to a commit already in history and drops ids from outside the checkout', async () => {
    const result = await call(recordCommit, {
      hash: existingHash,
      implementReportIds: [RECORD_IN_CHECKOUT, RECORD_ELSEWHERE],
      existing: true,
    });

    expect(emittedHash()).toMatchObject({
      hash: existingHash,
      origin: 'existing',
      implementReportIds: [RECORD_IN_CHECKOUT],
      requestId: REQUEST_ID,
    });
    expect(emittedHash()).not.toHaveProperty('taskIds');
    expect(JSON.stringify(result)).toContain(RECORD_ELSEWHERE);
  });

  it('refuses to call an older commit new, or a new commit existing, and records each commit once', async () => {
    await expect(
      call(recordCommit, { hash: existingHash, implementReportIds: [] }),
    ).rejects.toThrow(/already in the branch history/u);

    writeFileSync(path.join(repo, 'feature.ts'), 'feature\n');
    git(repo, 'add', 'feature.ts');
    git(repo, 'commit', '-q', '-m', 'feat: add feature');
    const hash = git(repo, 'rev-parse', 'HEAD');
    await expect(
      call(recordCommit, { hash, implementReportIds: [RECORD_IN_CHECKOUT], existing: true }),
    ).rejects.toThrow(/made during this request/u);

    await call(recordCommit, { hash, implementReportIds: [] });
    await expect(call(recordCommit, { hash, implementReportIds: [] })).rejects.toThrow(
      /already recorded/u,
    );
    expect(proxyCreate).toHaveBeenCalledTimes(1);
  });

  it('fails a request whose agent stopped without finishing, and accepts one that finished', async () => {
    const handler = new ChangesCommitHandler(makeCreateReportProxy());
    const unfinished = handler as unknown as { store: ChangesCommitStateStore };
    unfinished.store.set('run-1', { ...state });
    await expect(
      handler.onSubagentComplete({
        run,
        payload: {},
        touchedFiles: [],
        result: { assistantCompleted: true },
        logger: NOOP_LOGGER,
        reportChainLengthBefore: 0,
      }),
    ).rejects.toBeInstanceOf(CommitValidationError);

    await call(finish, {
      leftUncommitted: [{ kind: 'file', path: '.env.local', reason: 'Looks like credentials' }],
    });
    expect(state.leftUncommitted).toEqual([
      { kind: 'file', path: '.env.local', reason: 'Looks like credentials' },
    ]);
    expect(() => call(finish, { leftUncommitted: [] })).toThrow(/already finished/u);
  });

  it('keeps each command the machine refused, with its reason, and carries them on a request that never finished', async () => {
    const handler = new ChangesCommitHandler(makeCreateReportProxy());
    (handler as unknown as { store: ChangesCommitStateStore }).store.set('run-1', { ...state });
    const decide = handler.subagentConfig.decidePermission!;
    const command = `git -C ${repo} commit --no-verify -m "feat: work"`;

    const decision = await decide({
      toolName: 'Bash',
      input: { command },
      touchedFiles: [],
      touchedFilesSet: new Set(),
      allowedRepoRoots: new Set([repo]),
      logger: NOOP_LOGGER,
      runId: 'run-1',
    });
    expect(decision.behavior).toBe('deny');

    const error = await handler
      .onSubagentComplete({
        run,
        payload: {},
        touchedFiles: [],
        result: { assistantCompleted: true },
        logger: NOOP_LOGGER,
        reportChainLengthBefore: 0,
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChangesCommitUnfinishedError);
    expect((error as ChangesCommitUnfinishedError).refusedCommands).toEqual([
      { command, reason: expect.stringContaining('--no-verify') as string },
    ]);
  });

  it('keeps every refusal and the full text of a long command', async () => {
    const handler = new ChangesCommitHandler(makeCreateReportProxy());
    (handler as unknown as { store: ChangesCommitStateStore }).store.set('run-1', { ...state });
    const decide = handler.subagentConfig.decidePermission!;
    const longCommand = `git -C ${repo} commit -m "${'x'.repeat(1500)}" --no-verify`;

    for (let index = 0; index < 51; index += 1) {
      await decide({
        toolName: 'Bash',
        input: { command: longCommand },
        touchedFiles: [],
        touchedFilesSet: new Set(),
        allowedRepoRoots: new Set([repo]),
        logger: NOOP_LOGGER,
        runId: 'run-1',
      });
    }

    const error = await handler
      .onSubagentComplete({
        run,
        payload: {},
        touchedFiles: [],
        result: { assistantCompleted: true },
        logger: NOOP_LOGGER,
        reportChainLengthBefore: 0,
      })
      .catch((caught: unknown) => caught);
    const refused = (error as ChangesCommitUnfinishedError).refusedCommands;
    expect(refused).toHaveLength(51);
    expect(refused[50]?.command).toBe(longCommand);
  });
});
