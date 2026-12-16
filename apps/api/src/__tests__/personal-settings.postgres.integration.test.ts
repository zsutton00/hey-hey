import { randomUUID } from 'node:crypto';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule, PassportStrategy } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import * as jwt from 'jsonwebtoken';
import { ExtractJwt, Strategy } from 'passport-jwt';
import * as request from 'supertest';
import { ScopePathParamsGuard } from '../auth/guards/scope-path-params.guard';
import { ProjectAccessService } from '../auth/services/project-access.service';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { TransformInterceptor } from '../common/interceptors/transform.interceptor';
import {
  AccountSettingsController,
  ProjectPersonalSettingsController,
} from '../controllers/personal-settings.controller';
import { PrismaService } from '../prisma/prisma.service';
import {
  PERSONAL_SETTINGS_FAMILIES,
  PersonalSettingsFamily,
} from '../services/personal-settings/personal-settings.families';
import { PersonalSettingsService } from '../services/personal-settings/personal-settings.service';
import { Reflector } from '@nestjs/core';
import {
  InMemoryPostgres,
  startInMemoryPostgres,
} from './helpers/in-memory-postgres';

// Real routes, access guards, service and migrated PostgreSQL. Only token
// issuing is stood in. The families exist only here: production has none yet.
jest.setTimeout(180_000);

const SECRET = 'personal-settings-test';

class TokenStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: SECRET,
    });
  }

  validate(payload: { sub: string }) {
    return { userId: payload.sub, orgMemberships: [] };
  }
}

const closed = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

const EVOLVING: PersonalSettingsFamily = {
  key: 'test_evolving',
  scopes: ['account'],
  versions: [
    {
      schema: closed({
        enabled: { type: 'boolean' },
        label: { type: 'string' },
      }),
    },
    {
      schema: closed({
        enabled: { type: 'boolean' },
        title: { type: 'string' },
        limit: { type: 'integer', minimum: 1 },
      }),
      upgrade: ({ label, ...rest }) => ({ ...rest, title: label }),
    },
  ],
  defaults: { enabled: true, title: 'Untitled', limit: 5 },
};

const PROJECT_ONLY: PersonalSettingsFamily = {
  key: 'test_project',
  scopes: ['project'],
  versions: [{ schema: closed({ shared: { type: 'boolean' } }) }],
  defaults: { shared: false },
};

interface Person {
  userId: string;
  organizationId: string;
  projectId: string;
  token: string;
}

describe('Personal settings', () => {
  const previousDatabase = process.env.PROJECT_DATABASE_URL;
  let database: InMemoryPostgres;
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    database = await startInMemoryPostgres();
    process.env.PROJECT_DATABASE_URL = database.url;

    const module = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [
        AccountSettingsController,
        ProjectPersonalSettingsController,
      ],
      providers: [
        TokenStrategy,
        PrismaService,
        ProjectAccessService,
        PersonalSettingsService,
        {
          provide: PERSONAL_SETTINGS_FAMILIES,
          useValue: [EVOLVING, PROJECT_ONLY],
        },
        { provide: APP_GUARD, useClass: ScopePathParamsGuard },
      ],
    }).compile();

    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new TransformInterceptor(new Reflector()));
    await app.init();
    prisma = module.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
    await database?.close();
    process.env.PROJECT_DATABASE_URL = previousDatabase;
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  async function addPerson(): Promise<Person> {
    const userId = randomUUID();
    const organizationId = randomUUID();
    const projectId = randomUUID();
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'Org', slug: `s-${organizationId}` },
    });
    await prisma.db.user.create({
      data: {
        id: userId,
        email: `${userId}@example.test`,
        name: 'Person',
        passwordHash: 'unused',
        memberships: { create: { organizationId, role: 'OWNER' } },
      },
    });
    await addProject(userId, organizationId, projectId);
    return {
      userId,
      organizationId,
      projectId,
      token: jwt.sign({ sub: userId }, SECRET),
    };
  }

  async function addProject(
    userId: string,
    organizationId: string,
    projectId: string,
  ) {
    await prisma.db.project.create({
      data: {
        id: projectId,
        organizationId,
        name: 'Project',
        members: { create: { userId, role: 'OWNER' } },
      },
    });
  }

  const accountUrl = `/api/v1/me/settings/${EVOLVING.key}`;

  const projectUrl = (person: Person, projectId = person.projectId) =>
    `/api/v1/organizations/${person.organizationId}/projects/${projectId}/me/settings/${PROJECT_ONLY.key}`;

  const read = (person: Person, url: string) =>
    request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${person.token}`);

  const save = (person: Person, url: string, body: object) =>
    request(app.getHttpServer())
      .put(url)
      .set('Authorization', `Bearer ${person.token}`)
      .send(body);

  const accountSave = (
    expectedPersistenceRevision: number,
    value: object = { enabled: false, title: 'Mine', limit: 2 },
  ) => ({
    settingsFamily: EVOLVING.key,
    schemaVersion: 2,
    scope: { type: 'account' },
    expectedPersistenceRevision,
    value,
  });

  const projectSave = (
    projectId: string,
    expectedPersistenceRevision: number,
    shared = true,
  ) => ({
    settingsFamily: PROJECT_ONLY.key,
    schemaVersion: 1,
    scope: { type: 'project', projectId },
    expectedPersistenceRevision,
    value: { shared },
  });

  const storedRows = (userId: string) =>
    prisma.db.userSetting.findMany({ where: { userId } });

  it('returns marked defaults without saving, then what was saved', async () => {
    const person = await addPerson();

    const initial = await read(person, accountUrl).expect(200);
    expect(initial.body.data).toEqual({
      settingsFamily: EVOLVING.key,
      schemaVersion: 2,
      scope: { type: 'account' },
      persistenceRevision: 0,
      effectiveValueSource: 'default',
      value: EVOLVING.defaults,
    });
    expect(await storedRows(person.userId)).toHaveLength(0);

    await save(person, accountUrl, accountSave(0)).expect(200);
    await save(person, accountUrl, accountSave(1, EVOLVING.defaults)).expect(
      200,
    );

    const reloaded = await read(person, accountUrl).expect(200);
    expect(reloaded.body.data).toMatchObject({
      persistenceRevision: 2,
      effectiveValueSource: 'persisted',
      value: EVOLVING.defaults,
    });
  });

  it('keeps each person and project to their own value', async () => {
    const first = await addPerson();
    const second = await addPerson();
    // Stored ids are not all random (v4) ones.
    const otherProjectId = '11111111-1111-1111-1111-111111111111';
    await addProject(first.userId, first.organizationId, otherProjectId);

    await save(
      first,
      projectUrl(first),
      projectSave(first.projectId, 0),
    ).expect(200);
    await save(first, accountUrl, accountSave(0)).expect(200);

    for (const [person, url] of [
      [first, projectUrl(first, otherProjectId)],
      [second, projectUrl(second)],
      [second, accountUrl],
    ] as const) {
      const response = await read(person, url).expect(200);
      expect(response.body.data.effectiveValueSource).toBe('default');
    }
    await save(
      first,
      projectUrl(first, otherProjectId),
      projectSave(otherProjectId, 0),
    ).expect(200);
    const saved = await read(first, projectUrl(first)).expect(200);
    expect(saved.body.data.value).toEqual({ shared: true });
  });

  it('refuses people without access and ignores attempts to name an owner', async () => {
    const owner = await addPerson();
    const outsider = await addPerson();

    await request(app.getHttpServer()).get(accountUrl).expect(401);
    await request(app.getHttpServer())
      .put(projectUrl(owner))
      .send(projectSave(owner.projectId, 0))
      .expect(401);
    await read(outsider, projectUrl(owner)).expect(403);
    await save(
      outsider,
      projectUrl(owner),
      projectSave(owner.projectId, 0),
    ).expect(403);
    // Own organization, somebody else's project.
    await read(outsider, projectUrl(outsider, owner.projectId)).expect(403);

    await save(outsider, `${accountUrl}?userId=${owner.userId}`, {
      ...accountSave(0),
      userId: owner.userId,
    }).expect(422);
    await save(
      outsider,
      `${accountUrl}?userId=${owner.userId}`,
      accountSave(0),
    ).expect(200);

    expect(await storedRows(owner.userId)).toHaveLength(0);
    expect(await storedRows(outsider.userId)).toHaveLength(1);
  });

  it('offers only registered families, in their own scope', async () => {
    const person = await addPerson();
    const base = `/api/v1/organizations/${person.organizationId}/projects/${person.projectId}/me/settings`;

    await read(person, '/api/v1/me/settings/anything').expect(404);
    await read(person, `/api/v1/me/settings/${PROJECT_ONLY.key}`).expect(404);
    await save(person, `${base}/${EVOLVING.key}`, accountSave(0)).expect(404);
    expect(await storedRows(person.userId)).toHaveLength(0);
  });

  it.each([
    ['an unknown field', { value: { ...EVOLVING.defaults, extra: 1 } }],
    ['a missing field', { value: { enabled: true, title: 'x' } }],
    ['a wrong type', { value: { ...EVOLVING.defaults, limit: '2' } }],
    ['an old format', { schemaVersion: 1 }],
    ['another family', { settingsFamily: PROJECT_ONLY.key }],
    ['another scope', { scope: { type: 'project', projectId: randomUUID() } }],
  ])('rejects a save with %s and changes nothing', async (_name, change) => {
    const person = await addPerson();
    await save(person, accountUrl, accountSave(0)).expect(200);
    const before = await storedRows(person.userId);

    const response = await save(person, accountUrl, {
      ...accountSave(1),
      ...change,
    }).expect(422);

    expect(response.body.code).toBe('USER_SETTINGS_VALIDATION_FAILED');
    expect(response.body.issues.length).toBeGreaterThan(0);
    expect(await storedRows(person.userId)).toEqual(before);
  });

  it('lets exactly one save win each revision', async () => {
    const person = await addPerson();

    for (const scope of ['account', 'project'] as const) {
      for (const revision of [0, 1]) {
        const url = scope === 'account' ? accountUrl : projectUrl(person);
        const body =
          scope === 'account'
            ? accountSave(revision)
            : projectSave(person.projectId, revision);
        const responses = await Promise.all([
          save(person, url, body),
          save(person, url, body),
        ]);

        expect(responses.map(({ status }) => status).sort()).toEqual([
          200, 409,
        ]);
        expect(
          responses.find(({ status }) => status === 409)?.body,
        ).toMatchObject({
          code: 'USER_SETTINGS_REVISION_CONFLICT',
          expectedPersistenceRevision: revision,
          currentPersistenceRevision: revision + 1,
        });
      }
    }
    expect(await storedRows(person.userId)).toHaveLength(2);
  });

  it('rejects a revision for a value that was never saved', async () => {
    const person = await addPerson();

    const response = await save(person, accountUrl, accountSave(3)).expect(409);

    expect(response.body.currentPersistenceRevision).toBe(0);
    expect(await storedRows(person.userId)).toHaveLength(0);
  });

  const seedStored = (
    person: Person,
    schemaVersion: number,
    value: Record<string, string | number | boolean>,
  ) =>
    prisma.db.userSetting.create({
      data: {
        userId: person.userId,
        scope: 'account',
        family: EVOLVING.key,
        schemaVersion,
        persistenceRevision: 4,
        value,
      },
    });

  it('returns an older saved value in the current format', async () => {
    const person = await addPerson();
    await seedStored(person, 1, { enabled: false, label: 'Kept' });

    const response = await read(person, accountUrl).expect(200);

    expect(response.body.data).toMatchObject({
      schemaVersion: 2,
      persistenceRevision: 4,
      effectiveValueSource: 'persisted',
      value: { enabled: false, title: 'Kept', limit: 5 },
    });
    await save(person, accountUrl, accountSave(4)).expect(200);
  });

  it.each([
    ['is corrupt', 2, { enabled: 'private text' }],
    ['is from a newer format', 3, { enabled: true }],
  ])(
    'fails safely and keeps a saved value that %s',
    async (_name, version, value) => {
      const person = await addPerson();
      await seedStored(person, version, value);
      const before = await storedRows(person.userId);
      const logged = jest.spyOn(Logger.prototype, 'error');

      const response = await read(person, accountUrl).expect(500);

      expect(response.body.code).toBe('PERSONAL_SETTINGS_STATE_INCONSISTENT');
      expect(JSON.stringify(logged.mock.calls)).toContain(
        `schema version ${version}`,
      );
      expect(JSON.stringify(logged.mock.calls)).not.toContain('private text');
      expect(await storedRows(person.userId)).toEqual(before);
    },
  );
});
