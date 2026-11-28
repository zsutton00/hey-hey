import { randomUUID } from 'node:crypto';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../__tests__/helpers/in-memory-postgres';
import { PrismaService } from '../../prisma/prisma.service';
import { featureRequirementOperationSchema } from '../../services/tasks/feature-requirement-authoring.schemas';
import { WorkItemTypeRegistryService } from '../../services/tasks/work-item-type-registry.service';
import { AUTHORING_ROOT_PROOF } from '../tools/authoring-guidance';
import { GetToolGuidanceToolsProvider } from '../tools/get-tool-guidance-tools.provider';

// The shared create/edit tool schemas only point at type guidance, so the
// instructions have to arrive with it: rendered here from the canonical
// templates the shipped Flyway migrations publish.
jest.setTimeout(180_000);

describe('type guidance carries the Feature and Diagram instructions', () => {
  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let provider: GetToolGuidanceToolsProvider;
  const previousUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID();
  const projectId = randomUUID();

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.organization.create({
      data: { id: organizationId, name: 'Guidance', slug: organizationId },
    });
    await prisma.project.create({
      data: { id: projectId, name: 'Guidance', organizationId },
    });

    const registry = new WorkItemTypeRegistryService(prisma, {
      subscribe: async () => undefined,
      publish: async () => undefined,
    } as never);
    await registry.refresh();
    provider = new GetToolGuidanceToolsProvider(registry);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await database?.close();
    process.env.PROJECT_DATABASE_URL = previousUrl;
  });

  async function guidance(
    toolName: 'create_work_item' | 'edit_work_item',
    workItemType: string,
  ): Promise<string> {
    const result = (await provider.getToolGuidance(
      { toolName, workItemType, authoringRootProof: AUTHORING_ROOT_PROOF },
      {} as never,
      { headers: { 'x-project-id': projectId } } as never,
    )) as { content: Array<{ text: string }>; isError?: boolean };
    expect(result.isError).toBeUndefined();
    return result.content[0]!.text;
  }

  // Content-hash IDs, the `requirement:` key and design-doc-only designedBy.
  const RETIRED_REQUIREMENT_RULES =
    /content-hash|requirement: "|accepts only `DESIGN_DOC`/;

  it('teaches initialRequirements on Feature create only', async () => {
    const create = await guidance('create_work_item', 'FEATURE');

    expect(create).toContain('`initialRequirements`');
    expect(create).toContain('durable UUID');
    expect(create).toContain('`MOCKUP`');
    expect(create).toContain('requirementLintFindings');
    expect(create).not.toContain('op: "update"');
    expect(create).not.toMatch(RETIRED_REQUIREMENT_RULES);
  });

  it('teaches requirementOps on Feature edit only, with accepted examples', async () => {
    const edit = await guidance('edit_work_item', 'FEATURE');

    expect(edit).toContain('`requirementOps`');
    expect(edit).toContain('requirementLintFindings');
    expect(edit).not.toContain('## Feature requirement payload');
    expect(edit).not.toMatch(RETIRED_REQUIREMENT_RULES);

    const examples = edit
      .split('\n')
      .filter((line) => line.startsWith('{ "op": '))
      .map(
        (line) =>
          JSON.parse(
            line.replace(
              /<(?:requirement-id|uuid)>/g,
              '11111111-1111-4111-8111-111111111111',
            ),
          ) as { op: string },
      );
    expect(examples.map((example) => example.op)).toEqual([
      'update',
      'add',
      'update',
      'delete',
    ]);
    examples.forEach((example) =>
      expect(featureRequirementOperationSchema.safeParse(example).success).toBe(
        true,
      ),
    );
  });

  it('limits PROPOSAL-target element links in Diagram create guidance only', async () => {
    const restriction =
      /PROPOSAL-target element links accept only\s+RELATED_TO, DEPENDS_ON, DERIVES_FROM, CONTRADICTS and EVOLVES/;

    expect(await guidance('create_work_item', 'DIAGRAM')).toMatch(restriction);
    expect(await guidance('edit_work_item', 'DIAGRAM')).not.toMatch(
      restriction,
    );
  });
});
