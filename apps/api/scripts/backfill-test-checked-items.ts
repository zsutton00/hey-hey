import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AgentEdgeClientService } from '../src/services/agent-edge-client.service';
import {
  SERVICE_TOKEN_FACTORY,
  type ServiceTokenFactory,
} from '../src/services/service-token-factory';
import { backfillTestCheckedItems } from '../src/services/tasks/test-checked-items-backfill';
import { TEST_CHECKED_ITEMS_SECTION_KEY } from '../src/services/tasks/test-checked-items';
import { TaskService } from '../src/services/tasks/task.service';
import type { TaskId } from '../src/types';

const USAGE =
  'Usage: pnpm tests:backfill-checked-items -- [--commit] [--project <project-id>]';

function readArgs(argv: readonly string[]): {
  commit: boolean;
  projectId?: string;
} {
  const commit = argv.includes('--commit');
  const projectIndex = argv.indexOf('--project');
  if (projectIndex === -1) {
    return { commit };
  }
  const projectId = argv[projectIndex + 1];
  if (!projectId || projectId.startsWith('--')) {
    throw new Error(USAGE);
  }
  return { commit, projectId };
}

/**
 * Give existing Tests their checked-item snapshots and CHECKS links. Dry run
 * by default: it reports what it would write. Pass --commit to write.
 */
async function main(): Promise<void> {
  const args = readArgs(process.argv.slice(2));
  const logger = new Logger('BackfillTestCheckedItems');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  try {
    const taskService = app.get(TaskService);
    const tokenFactory = app.get<ServiceTokenFactory>(SERVICE_TOKEN_FACTORY);
    const report = await backfillTestCheckedItems({
      prisma: app.get(PrismaService),
      agentEdgeClient: app.get(AgentEdgeClientService),
      tokenFor: tokenFactory,
      writeSection: async (tx, organizationId, testId, content) => {
        await taskService.applySectionUpdatesInTransaction(
          tx,
          organizationId,
          testId as TaskId,
          [{ key: TEST_CHECKED_ITEMS_SECTION_KEY, content }],
          { changeReason: 'Recorded snapshots of what this Test checks.' },
        );
      },
      commit: args.commit,
      projectId: args.projectId,
      takenAt: new Date(),
      logger,
    });

    logger.log(args.commit ? 'Backfill written' : 'Dry run: nothing written', {
      scanned: report.scanned,
      testsSnapshotted: report.snapshotted,
      linksCreated: report.linksCreated,
      failures: report.failures.length,
    });
    for (const failure of report.failures) {
      logger.error('Test not backfilled', failure);
    }
    if (report.failures.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

void main().catch((error: unknown) => {
  console.error('Test checked-item backfill failed');
  console.error(
    error instanceof Error ? (error.stack ?? error.message) : error,
  );
  process.exitCode = 1;
});
