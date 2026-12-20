import type { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AgentEdgeClientService } from '../agent-edge-client.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { OrganizationId, ProjectId } from '../../types';
import {
  CheckedItemResolutionError,
  createCheckedItemFingerprinter,
  graphDiagramConnectionReader,
} from './test-checked-item-fingerprints';
import {
  TEST_CHECKED_ITEMS_SECTION_KEY,
  TestCheckedItemsReadError,
  checkedItemTargetId,
  diffTestChecksEdges,
  type TestChecksEdge,
  readTestCheckedItems,
  stampTestCheckedItems,
  toTestChecksEdgeDto,
} from './test-checked-items';
import { WORK_ITEM_TYPE_KEYS } from './work-item-type-keys';

export type TestCheckedItemsBackfillFailure = {
  testId: string;
  projectId: string;
  code: string;
  reason: string;
};

export type TestCheckedItemsBackfillReport = {
  scanned: number;
  snapshotted: number;
  linksCreated: number;
  failures: TestCheckedItemsBackfillFailure[];
};

/** Writes a Test's stamped list through the normal section write path. */
export type TestSectionWriter = (
  tx: Prisma.TransactionClient,
  organizationId: OrganizationId,
  testId: string,
  content: string,
) => Promise<void>;

/** How many times one Test is retried after changing under the backfill. */
const MAX_ATTEMPTS = 3;

type BackfillParams = {
  prisma: PrismaService;
  agentEdgeClient: Pick<
    AgentEdgeClientService,
    'createBatch' | 'delete' | 'findIncident'
  >;
  tokenFor: (organizationId: OrganizationId, projectId: ProjectId) => string;
  writeSection: TestSectionWriter;
  commit: boolean;
  projectId?: string;
  takenAt: Date;
  logger: Pick<Logger, 'log' | 'warn' | 'error'>;
};

type TestRef = {
  id: string;
  organizationId: OrganizationId;
  projectId: ProjectId;
};

type StoredList = { content: string | null; updatedAt: Date | null };

class BackfillConflictError extends Error {
  readonly code = 'backfill_conflict';
}

async function readStoredList(
  db: Pick<Prisma.TransactionClient, 'taskSection'>,
  testId: string,
): Promise<StoredList> {
  const section = await db.taskSection.findUnique({
    where: {
      taskId_key: { taskId: testId, key: TEST_CHECKED_ITEMS_SECTION_KEY },
    },
    select: { materializedMarkdown: true, updatedAt: true },
  });
  return {
    content: section?.materializedMarkdown ?? null,
    updatedAt: section?.updatedAt ?? null,
  };
}

/**
 * Give Tests written before checked-item snapshots existed their snapshots and
 * CHECKS links, without editing what they check. Entries that already carry a
 * snapshot keep it; links are created by deterministic id, so a rerun creates
 * nothing new. A Test whose list names something that no longer exists is
 * reported with its cause and skipped; the rest continue.
 *
 * Each Test is written only if its list is unchanged since it was read, so an
 * approval that lands mid-run is never overwritten; the Test is retried from
 * its current list. After writing, links this run created for items the final
 * list no longer names are removed, so a link an approval removed never comes
 * back.
 */
export async function backfillTestCheckedItems(
  params: BackfillParams,
): Promise<TestCheckedItemsBackfillReport> {
  const tests = await params.prisma.task.findMany({
    where: {
      type: WORK_ITEM_TYPE_KEYS.Test,
      archivedAt: null,
      ...(params.projectId ? { projectId: params.projectId } : {}),
    },
    select: { id: true, organizationId: true, projectId: true },
    orderBy: { id: 'asc' },
  });

  const report: TestCheckedItemsBackfillReport = {
    scanned: tests.length,
    snapshotted: 0,
    linksCreated: 0,
    failures: [],
  };

  for (const row of tests) {
    const test: TestRef = {
      id: row.id,
      organizationId: row.organizationId as OrganizationId,
      projectId: row.projectId as ProjectId,
    };
    try {
      await backfillOneTest(params, test, report);
    } catch (error) {
      const code =
        error instanceof CheckedItemResolutionError ||
        error instanceof TestCheckedItemsReadError ||
        error instanceof BackfillConflictError
          ? error.code
          : 'backfill_failed';
      const reason = error instanceof Error ? error.message : String(error);
      params.logger.warn('Backfill skipped a Test', {
        testId: test.id,
        projectId: test.projectId,
        code,
        reason,
      });
      report.failures.push({
        testId: test.id,
        projectId: test.projectId,
        code,
        reason,
      });
    }
  }
  return report;
}

async function backfillOneTest(
  params: BackfillParams,
  test: TestRef,
  report: TestCheckedItemsBackfillReport,
): Promise<void> {
  const token = params.tokenFor(test.organizationId, test.projectId);
  const fingerprint = createCheckedItemFingerprinter({
    db: params.prisma,
    organizationId: test.organizationId,
    projectId: test.projectId,
    readDiagramConnections: graphDiagramConnectionReader(
      params.agentEdgeClient,
      test.organizationId,
      test.projectId,
      token,
    ),
  });
  const created = new Map<string, TestChecksEdge>();

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const read = await readStoredList(params.prisma, test.id);
    const entries = readTestCheckedItems(read.content);
    if (entries.length === 0) {
      break;
    }
    const stamped = JSON.stringify(
      await stampTestCheckedItems({
        prior: entries,
        next: entries,
        fingerprint,
        takenAt: params.takenAt,
      }),
    );
    const links = diffTestChecksEdges(test.id, [], entries).creates;
    const needsSnapshots = entries.some((entry) => !entry.snapshot);

    params.logger.log('Backfill planned for Test', {
      testId: test.id,
      projectId: test.projectId,
      attempt,
      entries: entries.length,
      needsSnapshots,
      links: links.length,
      commit: params.commit,
    });
    if (!params.commit) {
      report.snapshotted += needsSnapshots ? 1 : 0;
      report.linksCreated += links.length;
      return;
    }

    const newLinks = links.filter((link) => !created.has(link.id));
    const results = await params.agentEdgeClient.createBatch(
      test.organizationId,
      test.projectId,
      newLinks.map(toTestChecksEdgeDto),
      token,
    );
    const failed = results.filter((result) => !result.success);
    if (failed.length > 0) {
      throw new Error(
        `Graph refused ${failed.length} CHECKS link(s): ${failed
          .map((result) => result.error ?? 'unknown error')
          .join('; ')}`,
      );
    }
    newLinks.forEach((link) => created.set(link.id, link));

    // Write only if the list is still the one just read. The row lock holds
    // off any other writer until this write commits.
    const written = await params.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ updated_at: Date }>>`
        SELECT updated_at FROM task_sections
        WHERE task_id = ${test.id} AND key = ${TEST_CHECKED_ITEMS_SECTION_KEY}
        FOR UPDATE
      `;
      if (locked[0]?.updated_at.getTime() !== read.updatedAt?.getTime()) {
        return false;
      }
      if (needsSnapshots) {
        await params.writeSection(tx, test.organizationId, test.id, stamped);
      }
      return true;
    });
    if (written) {
      report.snapshotted += needsSnapshots ? 1 : 0;
      break;
    }
    params.logger.log(
      'Test changed during backfill; retrying from its current list',
      {
        testId: test.id,
        projectId: test.projectId,
        attempt,
      },
    );
    if (attempt === MAX_ATTEMPTS) {
      await removeUnlistedLinks(params, test, token, created);
      throw new BackfillConflictError(
        `The Test kept changing during backfill (${MAX_ATTEMPTS} attempts); rerun the backfill.`,
      );
    }
  }

  report.linksCreated += await removeUnlistedLinks(
    params,
    test,
    token,
    created,
  );
}

/**
 * Remove links this run created whose item the Test's final list no longer
 * names, so a link removed by a concurrent approval is not recreated. Returns
 * how many created links remain.
 */
async function removeUnlistedLinks(
  params: BackfillParams,
  test: TestRef,
  token: string,
  created: ReadonlyMap<string, TestChecksEdge>,
): Promise<number> {
  const final = readTestCheckedItems(
    (await readStoredList(params.prisma, test.id)).content,
  );
  const listed = new Set(final.map(checkedItemTargetId));
  const unlisted = [...created.values()].filter(
    (link) => !listed.has(link.targetId),
  );
  for (const link of unlisted) {
    await params.agentEdgeClient.delete(
      test.organizationId,
      test.projectId,
      link.id,
      token,
      'The Test no longer lists this item.',
    );
  }
  if (unlisted.length > 0) {
    params.logger.log('Removed links the Test no longer lists', {
      testId: test.id,
      projectId: test.projectId,
      removed: unlisted.length,
    });
  }
  return created.size - unlisted.length;
}
