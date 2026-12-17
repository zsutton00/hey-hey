import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Prisma } from '@prisma/client';
import { startInMemoryPostgres } from '../../../src/__tests__/helpers/in-memory-postgres';
import { PrismaService } from '../../../src/prisma/prisma.service';

it('rewrites removed goal tool names in project-owned guidance only', async () => {
  const postgres = await startInMemoryPostgres();
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  process.env.PROJECT_DATABASE_URL = postgres.url;
  const prisma = new PrismaService();
  try {
    const template = await prisma.workItemTypeTemplate.findUniqueOrThrow({
      where: { typeKey: 'GOAL' },
    });
    const organization = await prisma.organization.create({
      data: { name: 'Goal guidance', slug: 'goal-guidance' },
    });
    const createOverride = async (
      name: string,
      writingStandards: Prisma.InputJsonObject,
    ) => {
      const project = await prisma.project.create({
        data: { organizationId: organization.id, name },
      });
      return prisma.workItemType.create({
        data: {
          ...(template as unknown as Prisma.WorkItemTypeUncheckedCreateInput),
          id: randomUUID(),
          projectId: project.id,
          lifecycleStatus: 'active',
          sessionRoleGuidance: Prisma.DbNull,
          graphConfiguration: Prisma.DbNull,
          writingStandards,
        },
      });
    };
    // The first sentence is the one the original GOAL seed stored.
    const outdated = await createOverride('Outdated', {
      create:
        'Reference existing work via\nTRACKS edges (`attach_to_goal`), not parent/child links.',
      edit: 'Say "why". Use attach_to_goal, or `detach_from_goal` to remove.',
    });
    const current = await createOverride('Current', {
      create: 'Keep our own wording.',
    });

    const statements = readFileSync(
      resolve(
        __dirname,
        '../V2026.12.16.062246__replace_goal_tool_names_in_stored_guidance.sql',
      ),
      'utf8',
    )
      .trim()
      .split(/\n\n(?=UPDATE |DROP )/);
    await prisma.$transaction(
      statements.map((statement) => prisma.$executeRawUnsafe(statement)),
    );

    const read = (id: string) =>
      prisma.workItemType.findUniqueOrThrow({ where: { id } });
    expect((await read(outdated.id)).writingStandards).toEqual({
      create:
        'Reference existing work via\nTRACKS edges (`create_edge` with type TRACKS), not parent/child links.',
      edit: 'Say "why". Use create_edge with type TRACKS, or `delete_edge` to remove.',
    });
    expect(await read(current.id)).toEqual(current);
  } finally {
    await prisma.$disconnect();
    await postgres.close();
    if (previousUrl === undefined) {
      delete process.env.PROJECT_DATABASE_URL;
    } else {
      process.env.PROJECT_DATABASE_URL = previousUrl;
    }
  }
}, 180_000);
