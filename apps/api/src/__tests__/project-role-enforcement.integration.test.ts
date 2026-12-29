import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  Logger,
  type NestInterceptor,
  RequestMethod,
  type Type,
} from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HostActionCategory } from '@hey-hey/contracts/api/models';
import type { Request, Response } from 'express';
import { NEVER } from 'rxjs';
import * as request from 'supertest';
import { IS_PUBLIC_KEY } from '../auth/decorators/public.decorator';
import { FlexibleAuthGuard } from '../auth/guards/flexible-auth.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ProjectRoleGuard } from '../auth/guards/project-role.guard';
import {
  PROJECT_OPERATION_KEY,
  type ProjectOperationRule,
} from '../auth/project-operation';
import { ProjectAccessService } from '../auth/services/project-access.service';
import { ProjectResourceAccessService } from '../auth/services/project-resource-access.service';
import { ControllerBindingOriginGuard } from '../common/guards/controller-binding-origin.guard';
import { PrismaService } from '../prisma/prisma.service';

const ORGANIZATION = randomUUID();
const PROJECT = randomUUID();
const ITEM = randomUUID();

const PATH_VALUES: Record<string, string> = {
  organizationId: ORGANIZATION,
  projectId: PROJECT,
  entityType: 'task',
};

/** Every field through which an unscoped write can name what it changes. */
const BODY = {
  projectId: PROJECT,
  serviceId: ITEM,
  taskId: ITEM,
  sourceConversationId: ITEM,
};

type Route = {
  operation: string;
  method: 'post' | 'put' | 'patch' | 'delete';
  url: string;
  rule: ProjectOperationRule | undefined;
};

const WRITE_METHODS: Partial<Record<RequestMethod, Route['method']>> = {
  [RequestMethod.POST]: 'post',
  [RequestMethod.PUT]: 'put',
  [RequestMethod.PATCH]: 'patch',
  [RequestMethod.DELETE]: 'delete',
};

/** Reads the controllers from disk, so a new one is covered without a change here. */
function loadControllers(): Type<unknown>[] {
  const source = resolve(__dirname, '..');
  const files = readdirSync(source, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.controller.ts'))
    .filter((file) => !file.includes('__tests__'));
  return files.flatMap((file) =>
    Object.values(
      jest.requireActual<Record<string, unknown>>(join(source, file)),
    ).filter(
      (exported): exported is Type<unknown> =>
        typeof exported === 'function' &&
        Reflect.hasMetadata(PATH_METADATA, exported),
    ),
  );
}

function writeRoutes(controllers: Type<unknown>[]): Route[] {
  const reflector = new Reflector();
  return controllers.flatMap((controller) =>
    Object.getOwnPropertyNames(controller.prototype).flatMap((name) => {
      const handler = controller.prototype[name];
      const method =
        typeof handler === 'function'
          ? WRITE_METHODS[
              Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod
            ]
          : undefined;
      if (
        !method ||
        reflector.getAllAndOverride(IS_PUBLIC_KEY, [handler, controller])
      ) {
        return [];
      }

      const paths = [Reflect.getMetadata(PATH_METADATA, handler)].flat();
      const path = [Reflect.getMetadata(PATH_METADATA, controller), paths[0]]
        .join('/')
        .replace(/\/+/g, '/')
        .replace(/\/$/, '');
      return [
        {
          operation: `${controller.name}.${name}`,
          method,
          url: `/${path}`
            .replace(
              /(?<!\\):(\w+)/g,
              (_match, param: string) => PATH_VALUES[param] ?? ITEM,
            )
            .replace(/\\:/g, ':')
            .replace('//', '/'),
          rule: reflector.getAllAndOverride<ProjectOperationRule | undefined>(
            PROJECT_OPERATION_KEY,
            [handler, controller],
          ),
        },
      ];
    }),
  );
}

class TestUserGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp().getRequest<Request>();
    Object.assign(http, { user: { userId: http.headers['x-test-user'] } });
    return true;
  }
}

/** Answers once every guard has let the request through, before the handler. */
class ReachedInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, _next: CallHandler) {
    context
      .switchToHttp()
      .getResponse<Response>()
      .set(
        'x-reached',
        `${context.getClass().name}.${context.getHandler().name}`,
      )
      .status(204)
      .end();
    return NEVER;
  }
}

describe('project roles on every API write', () => {
  const controllers = loadControllers();
  const routes = writeRoutes(controllers);
  const projectChanges = routes.filter(
    ({ rule }) => rule?.kind !== 'notProjectChange',
  );
  const otherWrites = routes.filter(
    ({ rule }) => rule?.kind === 'notProjectChange',
  );
  const allowAll = { canActivate: () => true };
  let app: INestApplication;
  let warnings: jest.SpyInstance;

  beforeAll(async () => {
    const prisma = {
      db: {
        organizationMember: { findFirst: async () => ({ id: 'membership' }) },
        project: {
          findFirst: async ({
            where,
          }: {
            where: { members: { some: { userId: string } } };
          }) => ({
            id: PROJECT,
            members: [{ role: where.members.some.userId }],
          }),
        },
      },
    };
    const testingModule = await Test.createTestingModule({
      controllers,
      providers: [
        ProjectAccessService,
        ProjectRoleGuard,
        {
          provide: ConfigService,
          useValue: new ConfigService({
            ACCOUNT_PASSKEY_ORIGIN: 'http://127.0.0.1',
          }),
        },
        { provide: PrismaService, useValue: prisma },
        {
          provide: ProjectResourceAccessService,
          useValue: {
            findOwningProject: async () => ({ projectId: PROJECT }),
            suggestionSources: async () => [],
          },
        },
        { provide: APP_GUARD, useClass: TestUserGuard },
        { provide: APP_GUARD, useExisting: ProjectRoleGuard },
        { provide: APP_INTERCEPTOR, useClass: ReachedInterceptor },
      ],
    })
      .useMocker(() => ({}))
      .overrideGuard(JwtAuthGuard)
      .useValue(allowAll)
      .overrideGuard(FlexibleAuthGuard)
      .useValue(allowAll)
      .overrideGuard(ControllerBindingOriginGuard)
      .useValue(allowAll)
      .compile();
    app = testingModule.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
  });

  beforeEach(() => {
    warnings = jest.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(() => app.close());

  const callAs = (role: 'VIEWER' | 'MEMBER', { method, url }: Route) =>
    request(app.getHttpServer())
      [method](url)
      .set('x-test-user', role)
      .send(BODY);

  const roleDenials = (): unknown[] =>
    warnings.mock.calls
      .filter(([message]) => message === 'Project role denied')
      .map(([, details]): unknown => details);

  it('finds the API surface', () => {
    expect(projectChanges.length).toBeGreaterThan(150);
    expect(otherWrites.length).toBeGreaterThan(80);
  });

  it.each(projectChanges.map((route) => [route.operation, route] as const))(
    '%s refuses a VIEWER and lets a MEMBER through',
    async (operation, route) => {
      const refused = await callAs('VIEWER', route);

      expect(refused.status).toBe(403);
      expect(roleDenials()).toEqual([
        {
          userId: 'VIEWER',
          projectId: PROJECT,
          role: 'VIEWER',
          capability: expect.any(String),
          operation,
        },
      ]);

      const allowed = await callAs('MEMBER', route);

      expect(allowed.status).toBe(204);
      expect(allowed.headers['x-reached']).toBe(operation);
    },
  );

  it.each(otherWrites.map((route) => [route.operation, route] as const))(
    '%s stays open to a VIEWER',
    async (_operation, route) => {
      await callAs('VIEWER', route);

      expect(roleDenials()).toEqual([]);
    },
  );

  it.each([
    ['prepare', { action: { actionCategory: HostActionCategory.CliRead } }],
    ['resolve', { action: { actionCategory: HostActionCategory.CliRead } }],
    [
      'submit',
      {
        assertion: { intent: { actionCategory: HostActionCategory.CliRead } },
      },
    ],
  ])(
    'lets a VIEWER %s a read on their own computer, and nothing else',
    async (step, read) => {
      const url = `/api/v1/organizations/${ORGANIZATION}/projects/${PROJECT}/controller-authorizations/${step}`;
      const send = (body: object) =>
        request(app.getHttpServer())
          .post(url)
          .set('x-test-user', 'VIEWER')
          .send(body);

      await send(read).expect(204);
      const change = JSON.stringify(read).replace(
        HostActionCategory.CliRead,
        HostActionCategory.Conversation,
      );
      await send(JSON.parse(change)).expect(403);
    },
  );
});
