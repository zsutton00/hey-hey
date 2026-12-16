import type { Prisma } from '@prisma/client';
import type { PersonalSettingsScope } from '@hey-hey/contracts/api/models';
import type { SchemaObject } from 'ajv';

export type PersonalSettingsValue = Prisma.JsonObject;

export interface PersonalSettingsVersion {
  /** Closed JSON Schema of the value as saved in this version. */
  schema: SchemaObject;
  /**
   * Converts the previous version's value, for renames and other changes of
   * shape. Added fields need nothing: they take their defaults.
   */
  upgrade?: (previous: PersonalSettingsValue) => PersonalSettingsValue;
}

export interface PersonalSettingsFamily {
  key: string;
  scopes: ReadonlyArray<PersonalSettingsScope['type']>;
  /** Oldest first: entry N-1 is schema version N, the last one is current. */
  versions: readonly PersonalSettingsVersion[];
  /** A value for every field of the current version. */
  defaults: PersonalSettingsValue;
}

export const PERSONAL_SETTINGS_FAMILIES = Symbol('PERSONAL_SETTINGS_FAMILIES');

export const personalSettingsFamilies: readonly PersonalSettingsFamily[] = [];
