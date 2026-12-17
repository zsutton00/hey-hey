import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Prisma } from '@prisma/client';
import { startInMemoryPostgres } from '../../../src/__tests__/helpers/in-memory-postgres';
import { PrismaService } from '../../../src/prisma/prisma.service';

const MIGRATION = resolve(
  __dirname,
  '../V2026.12.17.000948__teach_user_flow_steps.sql',
);

const statements = () =>
  readFileSync(MIGRATION, 'utf8')
    .trim()
    .split(/\n\n(?=CREATE FUNCTION |DO |UPDATE |DROP )|\n(?=DROP )/);

/** The block pairs the migration replaces, read from the shipped file. */
const blockPairs = (): { old: string; new: string }[] => {
  const sql = readFileSync(MIGRATION, 'utf8');
  const olds = [...sql.matchAll(/\$old\$([\s\S]*?)\$old\$/g)].map((m) => m[1]);
  const news = [...sql.matchAll(/\$new\$([\s\S]*?)\$new\$/g)].map((m) => m[1]);
  return olds.map((old, index) => ({ old: old!, new: news[index]! }));
};

const standardsText = (value: Prisma.JsonValue): string => {
  const { create, edit } = value as { create?: string; edit?: string };
  return `${create ?? ''}\n${edit ?? ''}`;
};

it('teaches user flow steps in shipped and stock project guidance and leaves customised guidance alone', async () => {
  const postgres = await startInMemoryPostgres();
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  process.env.PROJECT_DATABASE_URL = postgres.url;
  const prisma = new PrismaService();
  try {
    const pairs = blockPairs();
    const templates = await prisma.workItemTypeTemplate.findMany({
      where: { typeKey: { in: ['DIAGRAM', 'DIAGRAM_ELEMENT', 'mockup'] } },
    });
    const shipped = templates.map(({ writingStandards }) =>
      standardsText(writingStandards),
    );

    // Every canonical block matched the shipped templates and was replaced.
    for (const pair of pairs) {
      expect(shipped.some((text) => text.includes(pair.new))).toBe(true);
      expect(shipped.some((text) => text.includes(pair.old))).toBe(false);
    }

    // A project copy holding the canonical blocks as they were before.
    const diagram = templates.find(({ typeKey }) => typeKey === 'DIAGRAM')!;
    const restore = (text: string) =>
      pairs.reduce((value, pair) => value.split(pair.new).join(pair.old), text);
    const current = diagram.writingStandards as {
      create: string;
      edit: string;
    };
    const stock = {
      create: restore(current.create),
      edit: restore(current.edit),
    };
    expect(stock.create).not.toEqual(current.create);

    const organization = await prisma.organization.create({
      data: { name: 'User flow guidance', slug: 'user-flow-guidance' },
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
          ...(diagram as unknown as Prisma.WorkItemTypeUncheckedCreateInput),
          id: randomUUID(),
          projectId: project.id,
          lifecycleStatus: 'active',
          sessionRoleGuidance: Prisma.DbNull,
          graphConfiguration: Prisma.DbNull,
          writingStandards,
        },
      });
    };
    const stockCopy = await createOverride('Stock', stock);
    // A project's own version of a block, even one keeping stock sentences.
    const customised = await createOverride('Customised', {
      create: pairs[0]!.old.replace(
        'UX_FLOW for a journey',
        'UX_FLOW for our journey',
      ),
      edit: 'Our own wording about UX flows.',
    });

    const run = () =>
      prisma.$transaction(
        statements().map((statement) => prisma.$executeRawUnsafe(statement)),
      );
    await run();

    const read = (id: string) =>
      prisma.workItemType.findUniqueOrThrow({ where: { id } });
    expect((await read(stockCopy.id)).writingStandards).toEqual(current);
    const customisedAfter = await read(customised.id);
    expect(customisedAfter.writingStandards).toEqual(
      customised.writingStandards,
    );

    // Running it again changes nothing.
    const before = await read(stockCopy.id);
    await run();
    expect(await read(stockCopy.id)).toEqual(before);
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
