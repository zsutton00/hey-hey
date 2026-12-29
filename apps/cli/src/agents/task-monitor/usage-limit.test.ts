import { describe, expect, it } from 'vitest';
import type { ProviderUsage } from '../../provider-usage/provider-usage';
import { usageLimitProviderFor, usageLimitResetTime } from './usage-limit';

const NOW = new Date('2026-12-21T12:00:00.000Z');
const IN_ONE_HOUR = '2026-12-21T13:00:00.000Z';
const IN_THREE_DAYS = '2026-12-24T12:00:00.000Z';

const reading = (
  fiveHour: ProviderUsage['fiveHour'],
  weekly: ProviderUsage['weekly'],
): ProviderUsage => ({
  provider: 'claude',
  observedAt: NOW.toISOString(),
  fiveHour,
  weekly,
});

describe('usage-limit reset time', () => {
  it('recognises only the runner-classified usage-limit stop', () => {
    expect(usageLimitProviderFor('CLAUDE_USAGE_LIMIT')).toBe('claude');
    expect(usageLimitProviderFor('PROVIDER_ERROR')).toBeNull();
    expect(usageLimitProviderFor(undefined)).toBeNull();
  });

  it('uses the used-up window, or the later reset when both are used up', () => {
    expect(
      usageLimitResetTime(
        reading(
          { usedPercent: 100, resetsAt: IN_ONE_HOUR },
          { usedPercent: 60, resetsAt: IN_THREE_DAYS },
        ),
        NOW,
      ),
    ).toEqual({ status: 'KNOWN', continueAt: IN_ONE_HOUR });
    expect(
      usageLimitResetTime(
        reading(
          { usedPercent: 100, resetsAt: IN_ONE_HOUR },
          { usedPercent: 99, resetsAt: IN_THREE_DAYS },
        ),
        NOW,
      ),
    ).toEqual({ status: 'KNOWN', continueAt: IN_THREE_DAYS });
  });

  it('never guesses a reset time', () => {
    expect(usageLimitResetTime(null, NOW)).toEqual({ status: 'UNKNOWN', cause: 'NO_READING' });
    expect(usageLimitResetTime(reading({ usedPercent: 100, resetsAt: null }, null), NOW)).toEqual({
      status: 'UNKNOWN',
      cause: 'NO_RESET_TIME',
    });
    expect(
      usageLimitResetTime(reading({ usedPercent: 40, resetsAt: IN_ONE_HOUR }, null), NOW),
    ).toEqual({ status: 'UNKNOWN', cause: 'NO_USED_UP_WINDOW' });
    expect(
      usageLimitResetTime(
        reading({ usedPercent: 100, resetsAt: '2026-12-21T11:00:00.000Z' }, null),
        NOW,
      ),
    ).toEqual({ status: 'UNKNOWN', cause: 'RESET_PASSED' });
  });
});
