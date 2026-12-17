import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  PersonalSettingsReplacementRequest,
  PersonalSettingsResource,
  PersonalSettingsScope,
  UserSettingsValidationIssue,
} from '@hey-hey/contracts/api/models';
import Ajv, { ErrorObject, ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { PersonalSettingsException } from '../../common/exceptions/personal-settings.exception';
import { ServerStateException } from '../../common/exceptions/server-state.exceptions';
import { personalSettingsReplacementSchema } from '../../generated/personal-settings.schema';
import {
  AnyTransactionClient,
  PrismaService,
} from '../../prisma/prisma.service';
import { UserId } from '../../types';
import {
  PERSONAL_SETTINGS_FAMILIES,
  PersonalSettingsFamily,
  PersonalSettingsValue,
} from './personal-settings.families';

interface RegisteredFamily extends PersonalSettingsFamily {
  validators: ReadonlyArray<ValidateFunction<PersonalSettingsValue>>;
  isCurrentValue: ValidateFunction<PersonalSettingsValue>;
}

const ajv = addFormats(new Ajv({ allErrors: true, strict: false }));
const isReplacement = ajv.compile<PersonalSettingsReplacementRequest>(
  personalSettingsReplacementSchema,
);

/**
 * One person's own preferences, saved on the server. Every operation is keyed
 * by the authenticated user; a family's consumer owns what its values mean.
 */
@Injectable()
export class PersonalSettingsService {
  private readonly logger = new Logger(PersonalSettingsService.name);
  private readonly families: ReadonlyMap<string, RegisteredFamily>;

  public constructor(
    private readonly prisma: PrismaService,
    @Inject(PERSONAL_SETTINGS_FAMILIES)
    families: readonly PersonalSettingsFamily[],
  ) {
    this.families = new Map(
      families.map((family) => [family.key, register(family)]),
    );
  }

  /** Pass `client` to read inside the caller's transaction. */
  public async get(
    userId: UserId,
    scope: PersonalSettingsScope,
    familyKey: string,
    client: AnyTransactionClient = this.prisma.db,
  ): Promise<PersonalSettingsResource> {
    const family = this.requireFamily(familyKey, scope);
    const row = await client.userSetting.findFirst({
      where: this.ownRow(userId, scope, family),
    });
    const resource = {
      settingsFamily: family.key,
      schemaVersion: family.versions.length,
      scope,
    };

    if (!row) {
      return {
        ...resource,
        persistenceRevision: 0,
        effectiveValueSource: 'default',
        value: structuredClone(family.defaults),
      };
    }

    return {
      ...resource,
      persistenceRevision: row.persistenceRevision,
      effectiveValueSource: 'persisted',
      value: this.toCurrentVersion(family, row.schemaVersion, row.value),
    };
  }

  /** `body` is untrusted: it is validated here before anything is written. */
  public async replace(
    userId: UserId,
    scope: PersonalSettingsScope,
    familyKey: string,
    body: unknown,
  ): Promise<PersonalSettingsResource> {
    const family = this.requireFamily(familyKey, scope);
    const request = this.requireValidReplacement(family, scope, body);
    const expected = request.expectedPersistenceRevision;
    const saved = {
      schemaVersion: request.schemaVersion,
      persistenceRevision: expected + 1,
      value: request.value,
    };
    const ownRow = this.ownRow(userId, scope, family);

    // Each write is one statement, so only one caller can win a revision. A
    // concurrent first save loses on the unique index and writes nothing.
    const { count } =
      expected === 0
        ? await this.prisma.db.userSetting.createMany({
            data: [{ ...ownRow, ...saved, scope: scope.type }],
            skipDuplicates: true,
          })
        : await this.prisma.db.userSetting.updateMany({
            where: { ...ownRow, persistenceRevision: expected },
            data: saved,
          });

    if (count === 0) {
      return this.rejectStale(ownRow, scope, expected);
    }

    return {
      settingsFamily: family.key,
      schemaVersion: saved.schemaVersion,
      scope,
      persistenceRevision: saved.persistenceRevision,
      effectiveValueSource: 'persisted',
      value: saved.value,
    };
  }

  private requireFamily(
    familyKey: string,
    scope: PersonalSettingsScope,
  ): RegisteredFamily {
    const family = this.families.get(familyKey);
    if (!family?.scopes.includes(scope.type)) {
      this.logger.warn({
        event: 'personal_settings_rejected',
        code: family ? 'SCOPE_NOT_SUPPORTED' : 'UNKNOWN_FAMILY',
        family: familyKey,
        scope: scope.type,
      });
      throw new NotFoundException(
        'The requested settings family does not exist in this scope.',
      );
    }
    return family;
  }

  private ownRow(
    userId: UserId,
    scope: PersonalSettingsScope,
    family: RegisteredFamily,
  ) {
    return {
      userId,
      projectId: scope.type === 'project' ? scope.projectId : null,
      family: family.key,
    };
  }

  private requireValidReplacement(
    family: RegisteredFamily,
    scope: PersonalSettingsScope,
    body: unknown,
  ): PersonalSettingsReplacementRequest & { value: PersonalSettingsValue } {
    if (!isReplacement(body)) {
      return this.rejectInvalid(family, toIssues(isReplacement.errors, '$'));
    }

    const issues: UserSettingsValidationIssue[] = [];
    const currentVersion = family.versions.length;
    if (body.settingsFamily !== family.key) {
      issues.push({
        path: '$.settingsFamily',
        message: 'must match the path',
      });
    }
    if (body.schemaVersion !== currentVersion) {
      issues.push({
        path: '$.schemaVersion',
        message: `must be the current version, ${currentVersion}`,
      });
    }
    const isSameScope =
      body.scope.type === scope.type &&
      (body.scope.type !== 'project' ||
        (scope.type === 'project' && body.scope.projectId === scope.projectId));
    if (!isSameScope) {
      issues.push({ path: '$.scope', message: 'must match the path' });
    }
    if (issues.length > 0) {
      return this.rejectInvalid(family, issues);
    }

    const { isCurrentValue } = family;
    const value: unknown = body.value;
    if (!isCurrentValue(value)) {
      return this.rejectInvalid(
        family,
        toIssues(isCurrentValue.errors, '$.value'),
      );
    }
    return { ...body, value };
  }

  private toCurrentVersion(
    family: RegisteredFamily,
    storedVersion: number,
    storedValue: unknown,
  ): PersonalSettingsValue {
    const isStoredValue = family.validators[storedVersion - 1];
    if (!isStoredValue) {
      throw this.unreadable(family, storedVersion, 'unsupported version');
    }
    if (!isStoredValue(storedValue)) {
      const issues = toIssues(isStoredValue.errors, '$.value');
      throw this.unreadable(family, storedVersion, describe(issues));
    }

    let upgraded: PersonalSettingsValue = storedValue;
    for (const { upgrade } of family.versions.slice(storedVersion)) {
      upgraded = upgrade ? upgrade(upgraded) : upgraded;
    }
    const value: unknown = { ...family.defaults, ...upgraded };

    const { isCurrentValue } = family;
    if (!isCurrentValue(value)) {
      const issues = toIssues(isCurrentValue.errors, '$.value');
      throw this.unreadable(
        family,
        storedVersion,
        `upgrade failed: ${describe(issues)}`,
      );
    }
    return value;
  }

  private unreadable(
    family: RegisteredFamily,
    storedVersion: number,
    cause: string,
  ): ServerStateException {
    return new ServerStateException(
      'PERSONAL_SETTINGS_STATE_INCONSISTENT',
      `Saved ${family.key} settings at schema version ${storedVersion} cannot be read: ${cause}`,
    );
  }

  private rejectInvalid(
    family: RegisteredFamily,
    issues: UserSettingsValidationIssue[],
  ): never {
    this.logger.warn({
      event: 'personal_settings_rejected',
      code: 'USER_SETTINGS_VALIDATION_FAILED',
      family: family.key,
      cause: describe(issues),
    });
    throw new PersonalSettingsException({
      success: false,
      message: 'The settings are not valid.',
      data: null,
      timestamp: new Date().toISOString(),
      statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
      code: 'USER_SETTINGS_VALIDATION_FAILED',
      issues,
    });
  }

  private async rejectStale(
    ownRow: ReturnType<PersonalSettingsService['ownRow']>,
    scope: PersonalSettingsScope,
    expected: number,
  ): Promise<never> {
    const row = await this.prisma.db.userSetting.findFirst({
      where: ownRow,
      select: { persistenceRevision: true },
    });
    const current = row?.persistenceRevision ?? 0;
    this.logger.warn({
      event: 'personal_settings_rejected',
      code: 'USER_SETTINGS_REVISION_CONFLICT',
      family: ownRow.family,
      scope: scope.type,
      expectedPersistenceRevision: expected,
      currentPersistenceRevision: current,
    });
    throw new PersonalSettingsException({
      success: false,
      message: 'These settings changed since they were read.',
      data: null,
      timestamp: new Date().toISOString(),
      statusCode: HttpStatus.CONFLICT,
      code: 'USER_SETTINGS_REVISION_CONFLICT',
      expectedPersistenceRevision: expected,
      currentPersistenceRevision: current,
    });
  }
}

function register(family: PersonalSettingsFamily): RegisteredFamily {
  const validators = family.versions.map(({ schema }) =>
    ajv.compile<PersonalSettingsValue>(schema),
  );
  const isCurrentValue = validators.at(-1);
  if (!isCurrentValue) {
    throw new Error(`Settings family ${family.key} declares no version.`);
  }
  return { ...family, validators, isCurrentValue };
}

/** Ajv messages describe the rule, never the submitted value. */
function toIssues(
  errors: ErrorObject[] | null | undefined,
  root: string,
): UserSettingsValidationIssue[] {
  return (errors ?? []).map((error) => ({
    path: `${root}${error.instancePath.replace(/\//g, '.')}`,
    message: error.message ?? error.keyword,
  }));
}

function describe(issues: UserSettingsValidationIssue[]): string {
  return issues.map(({ path, message }) => `${path} ${message}`).join('; ');
}
