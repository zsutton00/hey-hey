import { z } from 'zod';
import { safeStartupCause, startupErrorCodes } from './startup-diagnostic-boundary';

/** How many trailing log lines are read for each service. */
export const SERVICE_LOG_TAIL_LINES = 500;
const TAIL_LINES = SERVICE_LOG_TAIL_LINES;
const MAX_EVENT_GROUPS = 20;

// Only identifiers and cause codes survive; messages, stacks and request content never do.
const structuredLine = z.object({
  timestamp: z.string().datetime().optional().catch(undefined),
  level: z.enum(['info', 'warn', 'error', 'fatal']),
  event: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,80}$/u)
    .optional()
    .catch(undefined),
  component: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,80}$/u)
    .optional()
    .catch(undefined),
  reasonCode: z
    .enum([
      'refresh_cookie_missing',
      'not_found',
      'revoked',
      'inactive',
      'absolutely_expired',
      'replay_detected',
      'poll_interval_too_short',
      'poll_update_conflict',
    ])
    .optional()
    .catch(undefined),
  requestId: z.string().uuid().optional().catch(undefined),
  errorCode: z.unknown().optional(),
  statusCode: z.number().int().min(100).max(599).optional().catch(undefined),
  eventType: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,80}$/u)
    .optional()
    .catch(undefined),
  error: z.unknown().optional(),
  code: z.unknown().optional(),
});
const sessionEvents = new Set([
  'browser_session.established',
  'browser_session.refreshed',
  'browser_session.replacement_invalidation',
  'browser_session.passkey_change_committed',
  'browser_session.replacement_cookies_set',
  'browser_session.refresh_cookies_set',
  'browser_session.refresh_cookies_cleared',
  'browser_session.refresh_refused',
  'browser_session_eviction_applied',
]);
const causeCodePattern = new RegExp(`\\b(${startupErrorCodes.join('|')})\\b`, 'gu');

interface EventGroup {
  level: string;
  event: string | undefined;
  cause: unknown;
  count: number;
  reasonCode: string | undefined;
  requestId: string | undefined;
  firstAt: string | undefined;
  lastAt: string | undefined;
}

/**
 * Bounded summary of one service's log output: warning-or-worse structured events reduced to
 * identifiers and cause codes, plus closed-vocabulary codes found in unstructured lines.
 */
export function summarizeServiceLog(output: string) {
  const lines = output.split('\n').filter((line) => line.trim());
  const groups = new Map<string, EventGroup>();
  const codes = new Map<string, number>();
  let omittedEventGroups = 0;
  let unstructuredLines = 0;
  let otherStructuredLines = 0;

  for (const line of lines.slice(-TAIL_LINES)) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      unstructuredLines += 1;
      for (const [code] of line.matchAll(causeCodePattern)) {
        codes.set(code, (codes.get(code) ?? 0) + 1);
      }
      continue;
    }

    const parsed = structuredLine.safeParse(value);
    if (!parsed.success) {
      otherStructuredLines += 1;
      continue;
    }

    const { level, timestamp } = parsed.data;
    const event = parsed.data.event ?? parsed.data.eventType ?? parsed.data.component;
    if (level === 'info' && !sessionEvents.has(event ?? '')) {
      otherStructuredLines += 1;
      continue;
    }
    const raw = parsed.data.error ?? parsed.data.errorCode ?? parsed.data.code;
    const cause =
      raw === undefined && parsed.data.statusCode === undefined
        ? undefined
        : safeStartupCause(parsed.data.error ?? { code: raw, status: parsed.data.statusCode });
    const key = JSON.stringify([level, event, cause, parsed.data.reasonCode]);
    const group = groups.get(key);
    if (group) {
      group.count += 1;
      group.lastAt = timestamp ?? group.lastAt;
      continue;
    }
    if (groups.size >= MAX_EVENT_GROUPS) {
      omittedEventGroups += 1;
      const informational = [...groups].find(([, existing]) => existing.level === 'info');
      if (level === 'info' || !informational) {
        continue;
      }
      groups.delete(informational[0]);
    }
    groups.set(key, {
      level,
      event,
      cause,
      count: 1,
      firstAt: timestamp,
      lastAt: timestamp,
      reasonCode: parsed.data.reasonCode,
      requestId: parsed.data.requestId,
    });
  }

  return {
    scannedLines: Math.min(lines.length, TAIL_LINES),
    potentiallyTruncated: lines.length >= TAIL_LINES,
    unstructuredLines,
    otherStructuredLines,
    unstructuredCauseCodes: Object.fromEntries(codes),
    eventGroups: [...groups.values()],
    omittedEventGroups,
  };
}
