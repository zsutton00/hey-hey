import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Prisma } from '@prisma/client';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { PrismaService } from '../../../prisma/prisma.service';

const MIGRATION = readFileSync(
  resolve(
    process.cwd(),
    'db/flyway/V2026.11.28.202517__architecture_diagram_spacing_guidance.sql',
  ),
  'utf8',
);
const NOTE = 'Architecture Diagrams use the same units.';

interface Standards {
  create: string;
  edit: string;
}

const occurrences = (text: string): number => text.split(NOTE).length - 1;

const withoutNote = (text: string): string =>
  text.replace(/\n\nArchitecture Diagrams use the same units\.[^\n]*/, '');

jest.setTimeout(180_000);

describe('Architecture Diagram spacing guidance migration', () => {
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  const previousUrl = process.env.PROJECT_DATABASE_URL;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await database?.close();
    process.env.PROJECT_DATABASE_URL = previousUrl;
  });

  const templateStandards = async (typeKey: string): Promise<Standards> => {
    const template = await prisma.workItemTypeTemplate.findUniqueOrThrow({
      where: { typeKey },
    });
    return template.writingStandards as unknown as Standards;
  };

  it('places the note once, inside the placement guidance, on both canonical Diagram types', async () => {
    for (const typeKey of ['DIAGRAM', 'DIAGRAM_ELEMENT']) {
      const standards = await templateStandards(typeKey);
      for (const text of [standards.create, standards.edit]) {
        expect(occurrences(text)).toBe(1);
        const placing = text.indexOf('## Placing elements');
        expect(placing).toBeGreaterThanOrEqual(0);
        expect(text.indexOf(NOTE)).toBeGreaterThan(placing);
        expect(text).toContain('224 wide and 150 tall');
      }
    }
  });

  it('updates project copies that carry the canonical guidance, and running again changes nothing', async () => {
    const organizationId = randomUUID();
    const projectId = randomUUID();
    await prisma.organization.create({
      data: { id: organizationId, name: 'Spacing', slug: organizationId },
    });
    await prisma.project.create({
      data: { id: projectId, name: 'Spacing', organizationId },
    });

    // A project copy made before this guidance existed.
    const template = await prisma.workItemTypeTemplate.findUniqueOrThrow({
      where: { typeKey: 'DIAGRAM' },
    });
    const canonical = template.writingStandards as unknown as Standards;
    const {
      id: _id,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      sessionRoleGuidance,
      graphConfiguration,
      ...definition
    } = template;
    await prisma.workItemType.create({
      data: {
        ...definition,
        sectionDefinitions: definition.sectionDefinitions ?? Prisma.JsonNull,
        allowedParentTypes: definition.allowedParentTypes ?? Prisma.JsonNull,
        edgeTargets: definition.edgeTargets ?? Prisma.JsonNull,
        statuses: definition.statuses ?? Prisma.JsonNull,
        requiredScalars: definition.requiredScalars ?? Prisma.JsonNull,
        forbiddenScalars: definition.forbiddenScalars ?? Prisma.JsonNull,
        parentage: definition.parentage ?? Prisma.JsonNull,
        tracking: definition.tracking ?? Prisma.JsonNull,
        agentSettableStatuses:
          definition.agentSettableStatuses ?? Prisma.JsonNull,
        anchorableReportTypes:
          definition.anchorableReportTypes ?? Prisma.JsonNull,
        acceptedConfigKinds: definition.acceptedConfigKinds ?? Prisma.JsonNull,
        capabilities: definition.capabilities ?? Prisma.JsonNull,
        sessionRoleGuidance: sessionRoleGuidance ?? undefined,
        graphConfiguration: graphConfiguration ?? undefined,
        projectId,
        writingStandards: {
          ...canonical,
          create: withoutNote(canonical.create),
          edit: withoutNote(canonical.edit),
        },
      },
    });

    await prisma.$executeRawUnsafe(MIGRATION);
    await prisma.$executeRawUnsafe(MIGRATION);

    const projectType = await prisma.workItemType.findUniqueOrThrow({
      where: { projectId_typeKey: { projectId, typeKey: 'DIAGRAM' } },
    });
    const projectStandards =
      projectType.writingStandards as unknown as Standards;
    expect(occurrences(projectStandards.create)).toBe(1);
    expect(occurrences(projectStandards.edit)).toBe(1);
    expect(projectStandards.create).toBe(canonical.create);

    const rerunTemplate = await templateStandards('DIAGRAM');
    expect(occurrences(rerunTemplate.create)).toBe(1);
    expect(occurrences(rerunTemplate.edit)).toBe(1);
  });
});
