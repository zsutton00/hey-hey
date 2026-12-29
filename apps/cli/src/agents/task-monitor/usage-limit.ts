import type { LimitWindow, ProviderUsage } from '../../provider-usage/provider-usage';

/** Providers whose runner classifies a usage-limit stop, by the structured failure code it reports. */
const USAGE_LIMIT_FAILURE_PROVIDERS = {
  CLAUDE_USAGE_LIMIT: 'claude',
} as const;

export type UsageLimitFailureReason = keyof typeof USAGE_LIMIT_FAILURE_PROVIDERS;
export type UsageLimitProvider = (typeof USAGE_LIMIT_FAILURE_PROVIDERS)[UsageLimitFailureReason];

export const isUsageLimitFailureReason = (
  failureReason: string | null | undefined,
): failureReason is UsageLimitFailureReason =>
  failureReason !== null &&
  failureReason !== undefined &&
  Object.hasOwn(USAGE_LIMIT_FAILURE_PROVIDERS, failureReason);

/**
 * The provider whose usage limit stopped a turn, read only from the runner's structured
 * classification. A failure that is not classified as a usage limit returns null.
 */
export const usageLimitProviderFor = (
  failureReason: string | null | undefined,
): UsageLimitProvider | null =>
  isUsageLimitFailureReason(failureReason) ? USAGE_LIMIT_FAILURE_PROVIDERS[failureReason] : null;

/** A window reads as used up at or near its limit. */
const USED_UP_PERCENT = 99;

const usedUpReset = (window: LimitWindow | null): { readonly resetsAt: string | null } | null =>
  window !== null && window.usedPercent !== null && window.usedPercent >= USED_UP_PERCENT
    ? { resetsAt: window.resetsAt }
    : null;

export type UsageLimitReset =
  | { readonly status: 'KNOWN'; readonly continueAt: string }
  | {
      readonly status: 'UNKNOWN';
      readonly cause: 'NO_READING' | 'NO_USED_UP_WINDOW' | 'NO_RESET_TIME' | 'RESET_PASSED';
    };

/**
 * When a usage limit lets the session continue, from a fresh Provider Usage reading: the used-up
 * window's reset, or the later reset when both windows are used up. Never guessed: no reading, no
 * used-up window, a used-up window without a reset, or a reset that is not in the future all mean
 * no reset time is known. The last stops a stale reading from causing a continue-limit loop.
 */
export const usageLimitResetTime = (usage: ProviderUsage | null, now: Date): UsageLimitReset => {
  if (usage === null || usage.observedAt === null) {
    return { status: 'UNKNOWN', cause: 'NO_READING' };
  }

  const usedUp = [usedUpReset(usage.fiveHour), usedUpReset(usage.weekly)].filter(
    (window) => window !== null,
  );
  if (usedUp.length === 0) {
    return { status: 'UNKNOWN', cause: 'NO_USED_UP_WINDOW' };
  }

  const resets = usedUp.map(({ resetsAt }) => resetsAt);
  if (resets.some((resetsAt) => resetsAt === null)) {
    return { status: 'UNKNOWN', cause: 'NO_RESET_TIME' };
  }

  const latest = Math.max(...resets.map((resetsAt) => Date.parse(resetsAt ?? '')));
  if (!Number.isFinite(latest) || latest <= now.getTime()) {
    return { status: 'UNKNOWN', cause: 'RESET_PASSED' };
  }

  return { status: 'KNOWN', continueAt: new Date(latest).toISOString() };
};
