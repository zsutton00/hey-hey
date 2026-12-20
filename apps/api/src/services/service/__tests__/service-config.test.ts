import { Prisma } from '@prisma/client';
import {
  clearNotYetTesting,
  readServiceConfig,
  toTestingRead,
  type ServiceConfigStore,
} from '../service-config';
import { workItemChangeSetOperationSchema } from '../../proposal/work-item-change-set.schema';

const entry = (choice: 'not_yet' | 'not_wanted') => ({
  testing: {
    version: 1,
    choice,
    reason: 'because',
    recordedAt: '2026-11-01T00:00:00.000Z',
    recordedBy: 'Sam',
  },
});

const storeWith = (config: unknown) => {
  const writes: unknown[] = [];
  const store: ServiceConfigStore = {
    read: async () => config,
    write: async (_id, next) => {
      writes.push(next);
    },
  };
  return { store, writes };
};

describe('recording a tested-by link', () => {
  it('clears a "not yet" choice', async () => {
    const { store, writes } = storeWith(entry('not_yet'));

    await expect(clearNotYetTesting(store, 's1')).resolves.toBe(true);

    expect(writes).toEqual([Prisma.DbNull]);
  });

  it('keeps a "not wanted" choice, which may cover only part of the Service', async () => {
    const { store, writes } = storeWith(entry('not_wanted'));

    await expect(clearNotYetTesting(store, 's1')).resolves.toBe(false);

    expect(writes).toEqual([]);
  });

  it('leaves a Service with no choice, or an unreadable one, untouched', async () => {
    for (const config of [null, { testing: { choice: 'maybe' } }]) {
      const { store, writes } = storeWith(config);

      await expect(clearNotYetTesting(store, 's1')).resolves.toBe(false);
      expect(writes).toEqual([]);
    }
  });
});

describe('what agents read about a Service testing choice', () => {
  it('gives the choice with its wording, date and person', () => {
    expect(toTestingRead(readServiceConfig('s1', entry('not_wanted')))).toEqual(
      {
        choice: 'not_wanted',
        reason: 'because',
        recordedAt: '2026-11-01T00:00:00.000Z',
        recordedBy: 'Sam',
      },
    );
  });

  it('gives nothing when no choice is recorded', () => {
    expect(toTestingRead(readServiceConfig('s1', null))).toBeUndefined();
  });

  it('marks only an unreadable choice as unknown', () => {
    expect(
      toTestingRead(readServiceConfig('s1', { testing: { choice: 'maybe' } })),
    ).toEqual({ unreadable: true });
    expect(toTestingRead(readServiceConfig('s2', 'garbage'))).toEqual({
      unreadable: true,
    });
  });
});

describe('an agent suggesting a testing choice', () => {
  const serviceId = '6a0c3e1f-2b4d-4c5e-8f6a-7b8c9d0e1f20';

  it('is accepted as a set or a clear, and nothing else', () => {
    const accepted = [
      { choice: 'not_yet', reason: 'No runner yet' },
      { choice: 'not_wanted', reason: 'Experimental', scope: 'scripts' },
      null,
    ];
    for (const testing of accepted) {
      expect(
        workItemChangeSetOperationSchema.safeParse({
          op: 'service.testing.update',
          serviceId,
          testing,
        }).success,
      ).toBe(true);
    }

    for (const testing of [
      { choice: 'never', reason: 'x' },
      { choice: 'not_yet', reason: '' },
      // The date and person are stamped on approval, never proposed.
      { choice: 'not_yet', reason: 'x', recordedBy: 'Me' },
    ]) {
      expect(
        workItemChangeSetOperationSchema.safeParse({
          op: 'service.testing.update',
          serviceId,
          testing,
        }).success,
      ).toBe(false);
    }
  });
});
