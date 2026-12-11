import { mkdtemp, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChangeWalkthroughExcerpt } from '../../shared/api';
import {
  verifyWalkthroughExcerpt,
  verifyChangeWalkthrough,
  walkthroughServiceRoot,
} from './change-walkthrough-sources';

const serviceId = '11111111-1111-4111-8111-111111111111';
const targetRunId = '22222222-2222-4222-8222-222222222222';
const checkedAt = '2026-10-15T00:00:00Z';
const excerpt: ChangeWalkthroughExcerpt = {
  serviceId,
  file: 'policy.ts',
  startLine: 1,
  endLine: 1,
  language: 'typescript',
  code: 'allow = false;',
  sourceVersion: { kind: 'WORKSPACE' },
  verification: { status: 'VERIFIED', checkedAt },
};
const roots: string[] = [];
async function workspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'walkthrough-'));
  roots.push(root);
  await writeFile(path.join(root, 'policy.ts'), excerpt.code + '\n');
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('walkthrough sources', () => {
  it('never falls back to a host checkout when a worktree session has missing resolved state', () => {
    expect(
      walkthroughServiceRoot(
        {
          agentic_session_id: targetRunId,
          services: [{ id: serviceId, path: '/host' }],
          worktree: { enabled: true },
        },
        serviceId,
      ),
    ).toBeNull();
  });

  it('checks literal inclusive lines and rejects changed, escaping and missing sources independently', async () => {
    const root = await workspace();
    const outside = await workspace();
    await symlink(path.join(outside, 'policy.ts'), path.join(root, 'escape.ts'));
    const results = await Promise.all([
      verifyWalkthroughExcerpt(excerpt, root, checkedAt),
      verifyWalkthroughExcerpt({ ...excerpt, code: 'invented' }, root, checkedAt),
      verifyWalkthroughExcerpt({ ...excerpt, file: '../policy.ts' }, root, checkedAt),
      verifyWalkthroughExcerpt({ ...excerpt, file: 'escape.ts' }, root, checkedAt),
      verifyWalkthroughExcerpt({ ...excerpt, endLine: 2 }, root, checkedAt),
      verifyWalkthroughExcerpt(excerpt, null, checkedAt),
    ]);
    expect(results.map((result) => result.verification.status)).toEqual([
      'VERIFIED',
      'UNRESOLVED',
      'UNRESOLVED',
      'UNRESOLVED',
      'UNRESOLVED',
      'UNRESOLVED',
    ]);
  });

  it('verifies historical code against an immutable commit rather than current content', async () => {
    const root = await workspace();
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', 'policy.ts'], { cwd: root });
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'initial'],
      { cwd: root },
    );
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
    await writeFile(path.join(root, 'policy.ts'), 'allow = true;\n');
    expect(
      (
        await verifyWalkthroughExcerpt(
          { ...excerpt, sourceVersion: { kind: 'GIT', revision } },
          root,
          checkedAt,
        )
      ).verification.status,
    ).toBe('VERIFIED');
    expect((await verifyWalkthroughExcerpt(excerpt, root, checkedAt)).verification.status).toBe(
      'UNRESOLVED',
    );
  });

  it('stamps target identity, uses worktrees, and checks excerpts in flow steps and supporting changes', async () => {
    const host = await workspace();
    const worktree = await workspace();
    await writeFile(path.join(host, 'policy.ts'), 'wrong checkout\n');
    await mkdir(path.join(worktree, 'src'));
    await writeFile(path.join(worktree, 'src/consumer.ts'), 'checkPermission();\n');
    await writeFile(path.join(worktree, 'src/policy.test.ts'), 'expect(allow).toBe(false);\n');
    const session = {
      agentic_session_id: targetRunId,
      entity: { entityType: 'TASK', entityId: targetRunId },
      services: [{ id: serviceId, path: host }],
      worktreeState: {
        [serviceId]: { worktreePath: worktree, repoPath: host, branch: 'test' },
      },
    } satisfies Parameters<typeof verifyChangeWalkthrough>[1];
    const result = await verifyChangeWalkthrough(
      {
        reportType: 'CHANGE_WALKTHROUGH',
        targetRunId: serviceId,
        summary: 'Deny access by default.',
        steps: [
          {
            name: 'policy',
            role: 'Decides whether a request is allowed.',
            whatChanged: 'Requests are now denied unless a rule allows them.',
            walkthrough: [{ excerpt, explanation: 'A small change controls authorization' }],
            behavioralConsequence: 'Unmatched requests are refused',
          },
          {
            name: 'consumer',
            role: 'Handles the request once it is checked.',
            bridgeBefore: 'The request is then logged and queued as before.',
            diagramElementRefs: [{ diagramElementId: serviceId }],
            designRefs: [{ workItemId: serviceId }],
            recentTaskRefs: [{ workItemId: targetRunId }, { workItemId: serviceId }],
            whatChanged: 'It asks the policy before acting.',
            walkthrough: [
              {
                excerpt: { ...excerpt, file: 'src/consumer.ts', code: 'checkPermission();' },
                explanation: 'The consumer enforces it',
              },
              {
                excerpt: { ...excerpt, file: 'missing.ts' },
                explanation: 'Unavailable supporting evidence',
              },
            ],
            behavioralConsequence: 'Unauthorized access is denied',
          },
        ],
        supportingChanges: [
          {
            kind: 'TESTS',
            title: 'Tests',
            changes: [
              {
                title: 'Default denial',
                explanation: 'Guards the new default',
                walkthrough: [
                  {
                    excerpt: {
                      ...excerpt,
                      file: 'src/policy.test.ts',
                      code: 'expect(allow).toBe(false);',
                    },
                    explanation: 'Asserts the default',
                  },
                  {
                    excerpt: { ...excerpt, file: 'src/policy.test.ts', code: 'invented' },
                    explanation: 'Does not match the file',
                  },
                ],
              },
              { title: 'Fixture rename', explanation: 'No excerpt needed' },
            ],
          },
        ],
      },
      session,
      checkedAt,
    );
    expect(result.targetRunId).toBe(targetRunId);
    expect(result.steps.map((step) => step.name)).toEqual(['policy', 'consumer']);
    expect(
      result.steps.map((step) => step.walkthrough.map((s) => s.excerpt.verification.status)),
    ).toEqual([['VERIFIED'], ['VERIFIED', 'UNRESOLVED']]);
    expect(result.steps[1]?.designRefs).toEqual([{ workItemId: serviceId }]);
    expect(result.steps[1]?.recentTaskRefs).toEqual([{ workItemId: serviceId }]);
    expect(result.steps[1]?.bridgeBefore).toBe('The request is then logged and queued as before.');
    const tests = result.supportingChanges?.[0]?.changes;
    expect(tests?.[0]?.walkthrough?.map((s) => s.excerpt.verification.status)).toEqual([
      'VERIFIED',
      'UNRESOLVED',
    ]);
    expect(tests?.[1]).toEqual({ title: 'Fixture rename', explanation: 'No excerpt needed' });
  });
});
