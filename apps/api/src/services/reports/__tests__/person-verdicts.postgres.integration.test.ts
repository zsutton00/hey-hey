import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import {
  ReportAudience,
  ReportEntityRelation,
  ReportRelatedEntityType,
  ReportType,
  type CreateReportDto,
  type ReportDto,
  type TestReportPayload,
  type ValidationCheckVerdict,
  type ValidationProgressReportPayload,
} from '@hey-hey/contracts/api/models';
import {
  startInMemoryPostgres,
  type InMemoryPostgres,
} from '../../../__tests__/helpers/in-memory-postgres';
import { ReportController } from '../../../controllers/report.controller';
import type { ProjectAccessService } from '../../../auth/services/project-access.service';
import type { DomainEventPublisher } from '../../../core/events/domain-event-publisher';
import { PrismaService } from '../../../prisma/prisma.service';
import type { EntityRegistryService } from '../../entity-registry/entity-registry.service';
import type { OrganizationId, UserId } from '../../../types';
import { ReportService } from '../report.service';

/**
 * A person's verdicts in the validation walkthrough, saved through the real
 * report controller and service into a real database with the shipped
 * migrations applied.
 */
describe('Person verdicts in the validation walkthrough', () => {
  const previousDatabaseUrl = process.env.PROJECT_DATABASE_URL;
  const organizationId = randomUUID() as OrganizationId;
  const projectId = randomUUID();
  const agentSessionId = randomUUID();
  const testId = randomUUID();
  const featureId = randomUUID();
  const requirementId = randomUUID();
  const person = randomUUID() as UserId;
  const otherPerson = randomUUID() as UserId;
  const machineUser = randomUUID() as UserId;
  const browserSession = 'browser-session-1';

  let database: InMemoryPostgres;
  let prisma: PrismaService;
  let service: ReportService;
  let controller: ReportController;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: 'Person verdicts',
        slug: `person-verdicts-${organizationId}`,
      },
    });
    await prisma.project.create({
      data: { id: projectId, organizationId, name: 'Person verdicts' },
    });

    // Events and entity names are other systems; the report rules under
    // test are all in the service and the database.
    const events = {
      publish: async () => undefined,
      publishInTransaction: async () => undefined,
      publishBatch: async () => undefined,
    } as unknown as DomainEventPublisher;
    const entityRegistry = {
      getEntitiesByIds: async () => [],
    } as unknown as EntityRegistryService;
    service = new ReportService(prisma, events, entityRegistry);
    controller = new ReportController(
      {
        accessibleProjectIds: async () => [projectId],
      } as unknown as ProjectAccessService,
      service,
    );
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  }, 180_000);

  afterAll(async () => {
    await prisma.$disconnect();
    await database.close();
    process.env.PROJECT_DATABASE_URL = previousDatabaseUrl;
  });

  /** The agent writes the walkthrough from the CLI, with no browser session. */
  async function agentWritesWalkthrough(): Promise<ReportDto> {
    const { id } = await controller.create(
      {
        projectId,
        reportType: ReportType.ValidationWalkthrough,
        audience: ReportAudience.ProjectVisible,
        entities: [
          {
            entityType: ReportRelatedEntityType.AgentSession,
            entityId: agentSessionId,
            relation: ReportEntityRelation.Primary,
          },
        ],
        payload: {
          reportType: ReportType.ValidationWalkthrough,
          summary: 'Check saved filters.',
          tests: [{ testId, appUrl: 'http://localhost:5173/tasks' }],
          validationSteps: [
            {
              title: 'Old filters were carried over',
              description: 'Open a project that had filters before.',
              actions: [],
            },
            {
              title: 'The export still runs',
              description: 'Run the export and check it finishes.',
              actions: [{ type: 'command_line', command: 'pnpm export' }],
              hasInterface: false,
            },
          ],
        },
      },
      organizationId,
      machineUser,
    );
    return service.findOne(organizationId, id);
  }

  function personTestReport(
    checkedBy: Record<string, unknown>,
    outcome: 'PASSED' | 'FAILED' = 'PASSED',
  ): CreateReportDto {
    const payload = {
      reportType: ReportType.TestReport,
      summary: `${outcome}, checked by a person.`,
      testId,
      testVersion: '2026-12-20T09:00:00.000Z',
      requirements: [{ featureId, requirementId }],
      guidance: null,
      target: 'http://localhost:5173/tasks',
      steps: [{ name: 'Reload the page', outcome, detail: 'Checked.' }],
      outcome,
      failureReason: outcome === 'FAILED' ? 'Step 1: Name reverted.' : null,
      evidence: [],
      checkedBy,
      ...(outcome === 'FAILED'
        ? {
            failedStep: { index: 0, note: 'Name reverted.' },
            requirementsInDoubt: [{ featureId, requirementId }],
          }
        : {}),
    };

    return {
      projectId,
      reportType: ReportType.TestReport,
      audience: ReportAudience.ProjectVisible,
      neverExpires: true,
      ragEnabled: false,
      entities: [
        {
          entityType: ReportRelatedEntityType.Task,
          entityId: testId,
          relation: ReportEntityRelation.Primary,
        },
      ],
      // Deliberately unchecked: some cases send identities the schema rejects.
      payload: payload as unknown as TestReportPayload,
    };
  }

  function progressDto(
    walkthroughReportId: string,
    verdicts: ValidationCheckVerdict[],
  ): CreateReportDto {
    return {
      projectId,
      reportType: ReportType.ValidationProgress,
      audience: ReportAudience.ProjectVisible,
      ragEnabled: false,
      parentReportId: walkthroughReportId,
      entities: [
        {
          entityType: ReportRelatedEntityType.AgentSession,
          entityId: agentSessionId,
          relation: ReportEntityRelation.Primary,
        },
      ],
      payload: {
        reportType: ReportType.ValidationProgress,
        summary: 'Verdicts given in the validation walkthrough.',
        walkthroughReportId,
        verdicts,
      },
    };
  }

  const createAsPerson = (dto: CreateReportDto, userId: UserId = person) =>
    controller.create(
      dto,
      organizationId,
      userId,
      undefined,
      undefined,
      undefined,
      undefined,
      browserSession,
    );

  async function readProgress(walkthroughReportId: string) {
    const [progress] = await service.findAll(organizationId, {
      projectId,
      parentReportId: walkthroughReportId,
      reportType: ReportType.ValidationProgress,
    });
    return progress as ReportDto & {
      payload: ValidationProgressReportPayload;
    };
  }

  async function testHistory(): Promise<ReportDto[]> {
    return service.findAll(organizationId, {
      projectId,
      reportType: ReportType.TestReport,
      entityType: ReportRelatedEntityType.Task,
      entityId: testId,
    });
  }

  const checkedByOf = (report: ReportDto) =>
    (report.payload as TestReportPayload).checkedBy;

  beforeEach(async () => {
    await prisma.reportEntity.deleteMany({});
    await prisma.report.deleteMany({ where: { organizationId } });
  });

  describe('walkthrough progress', () => {
    it('saves a first skip and a first one-off verdict, and reads them back on reload', async () => {
      const walkthrough = await agentWritesWalkthrough();
      const skip: ValidationCheckVerdict = {
        check: { kind: 'TEST', testId },
        verdict: 'SKIPPED',
        decidedAt: '2026-12-20T11:00:00.000Z',
      };

      // The first verdict creates progress; the person sends no retention.
      await createAsPerson(progressDto(walkthrough.id, [skip]));
      const afterSkip = await readProgress(walkthrough.id);
      expect(afterSkip.payload.verdicts).toEqual([skip]);
      // Progress lives exactly as long as the walkthrough it belongs to.
      expect(afterSkip.expiresAt).toBe(walkthrough.expiresAt);
      expect(walkthrough.expiresAt).not.toBeNull();

      const oneOff: ValidationCheckVerdict = {
        check: { kind: 'ONE_OFF', stepIndex: 0 },
        verdict: 'FAILED',
        decidedAt: '2026-12-20T11:05:00.000Z',
        note: 'Two filters are missing.',
      };
      await controller.update(
        afterSkip.id,
        {
          expectedVersion: afterSkip.version,
          payload: {
            ...afterSkip.payload,
            verdicts: [...afterSkip.payload.verdicts, oneOff],
          },
        },
        organizationId,
        browserSession,
      );

      // A reload reads both verdicts; the next unchecked item is the second
      // one-off check, and neither verdict became a Test result.
      const reloaded = await readProgress(walkthrough.id);
      expect(reloaded.version).toBe(afterSkip.version + 1);
      const checked = new Set(
        reloaded.payload.verdicts.map(({ check }) =>
          check.kind === 'TEST'
            ? `test:${check.testId}`
            : `one-off:${check.stepIndex}`,
        ),
      );
      const order = [`test:${testId}`, 'one-off:0', 'one-off:1'];
      expect(order.find((key) => !checked.has(key))).toBe('one-off:1');
      expect(await testHistory()).toEqual([]);
    });

    it('refuses progress that asks to outlive its walkthrough', async () => {
      const walkthrough = await agentWritesWalkthrough();

      await expect(
        createAsPerson({
          ...progressDto(walkthrough.id, []),
          neverExpires: true,
        }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('records a retry against the Test result already saved, so history holds it once', async () => {
      const walkthrough = await agentWritesWalkthrough();
      await createAsPerson(progressDto(walkthrough.id, []));
      const seen = await readProgress(walkthrough.id);

      const { id: testReportId } = await createAsPerson(
        personTestReport({ kind: 'PERSON', userId: person }),
      );
      // Another tab moved progress on, so the second write is rejected.
      await controller.update(
        seen.id,
        { expectedVersion: seen.version, payload: seen.payload },
        organizationId,
        browserSession,
      );
      const verdict: ValidationCheckVerdict = {
        check: { kind: 'TEST', testId },
        verdict: 'PASSED',
        decidedAt: '2026-12-20T11:10:00.000Z',
        testReportId,
      };
      await expect(
        controller.update(
          seen.id,
          {
            expectedVersion: seen.version,
            payload: { ...seen.payload, verdicts: [verdict] },
          },
          organizationId,
          browserSession,
        ),
      ).rejects.toMatchObject({ status: 409 });

      // The retry reuses the saved result's ID instead of saving another.
      const latest = await readProgress(walkthrough.id);
      await controller.update(
        latest.id,
        {
          expectedVersion: latest.version,
          payload: { ...latest.payload, verdicts: [verdict] },
        },
        organizationId,
        browserSession,
      );

      const history = await testHistory();
      expect(history.map(({ id }) => id)).toEqual([testReportId]);
      expect((await readProgress(walkthrough.id)).payload.verdicts).toEqual([
        verdict,
      ]);
    });
  });

  describe("who checked a Test's result", () => {
    it('refuses a person verdict from an agent credential', async () => {
      await expect(
        controller.create(
          personTestReport({ kind: 'PERSON', userId: person }),
          organizationId,
          machineUser,
        ),
      ).rejects.toMatchObject({ status: 403 });
      expect(await testHistory()).toEqual([]);
    });

    it('rejects a person verdict whose userId is missing', async () => {
      await expect(
        createAsPerson(personTestReport({ kind: 'PERSON' })),
      ).rejects.toMatchObject({ status: 400 });
      expect(await testHistory()).toEqual([]);
    });

    it('rejects a person verdict whose userId is malformed', async () => {
      await expect(
        createAsPerson(personTestReport({ kind: 'PERSON', userId: 'ana' })),
      ).rejects.toMatchObject({ status: 400 });
      expect(await testHistory()).toEqual([]);
    });

    it('credits a well-formed but different userId to the signed-in person', async () => {
      await createAsPerson(
        personTestReport({ kind: 'PERSON', userId: otherPerson }, 'FAILED'),
      );

      const [saved] = await testHistory();
      expect(checkedByOf(saved!)).toEqual({ kind: 'PERSON', userId: person });
      expect(saved!.payload).toMatchObject({
        outcome: 'FAILED',
        failedStep: { index: 0, note: 'Name reverted.' },
        requirementsInDoubt: [{ featureId, requirementId }],
      });
    });

    it('keeps the person who checked when a browser edit names someone else', async () => {
      const { id } = await createAsPerson(
        personTestReport({ kind: 'PERSON', userId: person }),
      );
      const saved = await service.findOne(organizationId, id);

      await controller.update(
        id,
        {
          payload: {
            ...(saved.payload as TestReportPayload),
            summary: 'Passed, edited.',
            checkedBy: { kind: 'PERSON', userId: otherPerson },
          },
        },
        organizationId,
        browserSession,
      );

      const updated = await service.findOne(organizationId, id);
      expect(updated.payload).toMatchObject({ summary: 'Passed, edited.' });
      expect(checkedByOf(updated)).toEqual({ kind: 'PERSON', userId: person });
    });

    it('keeps an agent run an agent run when an agent edit claims a person checked it', async () => {
      const agentRun = personTestReport({});
      const { checkedBy: _none, ...agentPayload } =
        agentRun.payload as TestReportPayload;
      const { id } = await controller.create(
        {
          ...agentRun,
          reportType: ReportType.TestReport,
          payload: agentPayload,
        },
        organizationId,
        machineUser,
      );

      await controller.update(
        id,
        {
          payload: {
            ...agentPayload,
            checkedBy: { kind: 'PERSON', userId: person },
          },
        },
        organizationId,
      );

      const updated = await service.findOne(organizationId, id);
      expect(checkedByOf(updated)).toBeUndefined();
    });

    it("keeps a person's verdict theirs when an agent edits it", async () => {
      const { id } = await createAsPerson(
        personTestReport({ kind: 'PERSON', userId: person }),
      );
      const saved = await service.findOne(organizationId, id);
      const { checkedBy: _person, ...withoutChecker } =
        saved.payload as TestReportPayload;

      await controller.update(
        id,
        { payload: { ...withoutChecker, summary: 'Summarised by an agent.' } },
        organizationId,
      );

      const updated = await service.findOne(organizationId, id);
      expect(updated.payload).toMatchObject({
        summary: 'Summarised by an agent.',
      });
      expect(checkedByOf(updated)).toEqual({ kind: 'PERSON', userId: person });
    });
  });
});
