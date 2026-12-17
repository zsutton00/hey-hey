/**
 * Typed, independently versioned Service config. The first entry is
 * `testing` v1. Stored as JSON on the Service row; validated here, once, at the
 * API boundary (writes) and when stored data is read back (reads tolerate bad
 * data, one Service at a time).
 */

import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  ServiceConfig,
  ServiceTestingChoice,
  ServiceTestingChoiceInput,
  ServiceTestingRead,
} from '@hey-hey/contracts/api/models';
import { z } from 'zod';

export const serviceTestingChoiceKindSchema = z.enum(['not_wanted', 'not_yet']);

export const serviceTestingChoiceInputSchema = z
  .object({
    choice: serviceTestingChoiceKindSchema,
    reason: z.string().trim().min(1).max(2000),
    scope: z.string().trim().max(2000).optional(),
  })
  .strict();

const storedTestingSchema = z
  .object({
    version: z.literal(1),
    choice: serviceTestingChoiceKindSchema,
    reason: z.string().min(1),
    scope: z.string().optional(),
    recordedAt: z.string().datetime({ offset: true }),
    recordedBy: z.string().min(1),
  })
  .strict();

export type ServiceConfigEntry = 'testing';

export interface ReadServiceConfig {
  config?: ServiceConfig;
  unreadableEntries: ServiceConfigEntry[];
}

const logger = new Logger('ServiceConfig');

/**
 * Reads a Service's stored config. Never throws: an unreadable entry is
 * reported (with the Service ID, entry and validation error) and left out, so
 * only that Service's entry is unknown.
 */
export function readServiceConfig(
  serviceId: string,
  stored: unknown,
): ReadServiceConfig {
  if (stored === null || stored === undefined) {
    return { unreadableEntries: [] };
  }

  if (typeof stored !== 'object' || Array.isArray(stored)) {
    logger.warn('Service config is not an object', {
      serviceId,
      entry: 'testing',
      error: `expected an object, got ${Array.isArray(stored) ? 'array' : typeof stored}`,
    });
    return { unreadableEntries: ['testing'] };
  }

  const entries = stored as Record<string, unknown>;
  if (entries.testing === undefined) {
    return { unreadableEntries: [] };
  }

  const parsed = storedTestingSchema.safeParse(entries.testing);
  if (!parsed.success) {
    logger.warn('Service config entry is invalid', {
      serviceId,
      entry: 'testing',
      error: parsed.error.message,
    });
    return { unreadableEntries: ['testing'] };
  }

  return {
    config: { testing: parsed.data satisfies ServiceTestingChoice },
    unreadableEntries: [],
  };
}

/** The agent-facing view of a Service's testing choice, or undefined when none. */
export function toTestingRead(
  read: ReadServiceConfig,
): ServiceTestingRead | undefined {
  if (read.unreadableEntries.includes('testing')) {
    return { unreadable: true };
  }

  const testing = read.config?.testing;
  if (!testing) {
    return undefined;
  }

  return {
    choice: testing.choice,
    reason: testing.reason,
    ...(testing.scope ? { scope: testing.scope } : {}),
    recordedAt: testing.recordedAt,
    recordedBy: testing.recordedBy,
  };
}

/** Builds the stored `testing` entry, stamping date and person on the server. */
export function stampTestingChoice(
  input: ServiceTestingChoiceInput,
  recordedBy: string,
  now: Date = new Date(),
): ServiceTestingChoice {
  const valid = serviceTestingChoiceInputSchema.parse(input);
  return {
    version: 1,
    choice: valid.choice,
    reason: valid.reason,
    ...(valid.scope ? { scope: valid.scope } : {}),
    recordedAt: now.toISOString(),
    recordedBy,
  };
}

/**
 * Replaces or clears the `testing` entry, keeping every other entry exactly as
 * stored (including entries this version does not know).
 */
export function withTestingEntry(
  stored: unknown,
  testing: ServiceTestingChoice | null,
): Record<string, unknown> | null {
  const others =
    stored && typeof stored === 'object' && !Array.isArray(stored)
      ? { ...(stored as Record<string, unknown>) }
      : {};
  delete others.testing;

  const next = testing ? { ...others, testing } : others;
  return Object.keys(next).length > 0 ? next : null;
}

/** The two Service config reads and writes clearing a choice needs. */
export interface ServiceConfigStore {
  read(serviceId: string): Promise<unknown>;
  write(
    serviceId: string,
    config: Prisma.InputJsonValue | typeof Prisma.DbNull,
  ): Promise<void>;
}

/**
 * A `not_yet` choice is cleared once something tests the Service; a
 * `not_wanted` choice stays (it may cover only part of the Service). Called
 * when a tested-by link is recorded for the Service.
 */
export async function clearNotYetTesting(
  store: ServiceConfigStore,
  serviceId: string,
): Promise<boolean> {
  const stored = await store.read(serviceId);
  const { config } = readServiceConfig(serviceId, stored);
  if (config?.testing?.choice !== 'not_yet') {
    return false;
  }

  const remaining = withTestingEntry(stored, null);
  await store.write(
    serviceId,
    remaining === null ? Prisma.DbNull : (remaining as Prisma.InputJsonValue),
  );
  return true;
}
