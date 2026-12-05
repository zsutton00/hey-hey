import { HttpException } from '@nestjs/common';
import {
  describeSafeError,
  SafeErrorDescription,
} from 'src/common/errors/safe-error-cause';
import {
  IntegrationFailureCause,
  IntegrationUnavailableException,
} from 'src/services/integrations/integration-unavailable.exception';

/**
 * Allowlisted reasons a current-source retrieval can fail. Only these categories, HTTP
 * statuses, fixed codes and the underlying error's class are ever logged for a failure: a
 * provider's message, stack and response body can carry credentials or private content and
 * are never serialized.
 */
export type ExternalRecordRetrievalCategory =
  | 'authentication'
  | 'absence'
  | 'rate_limit'
  | 'provider_other'
  | 'transport'
  | 'identity_mismatch'
  | 'malformed_identity'
  | 'malformed_response'
  | 'malformed_locator'
  | 'unsupported_record'
  | 'integration_unavailable'
  | 'integration_unconfigured';

export interface ExternalRecordRetrievalDiagnostic
  extends Partial<SafeErrorDescription>,
    Partial<IntegrationFailureCause> {
  category: ExternalRecordRetrievalCategory;
  /** Stable, fixed code derived from the category, e.g. `GITHUB_READ_RATE_LIMIT`. */
  code: string;
  /** HTTP status of the provider or integration lookup, when there was one. */
  status?: number;
}

/** A retrieval failure that already carries its safe diagnostic; the cause is not retained. */
export class ExternalRecordRetrievalFailure extends Error {
  readonly diagnostic: ExternalRecordRetrievalDiagnostic;

  /** `reason` is a fixed identifier (never provider text) that refines the category's code. */
  constructor(
    category: ExternalRecordRetrievalCategory,
    status?: number,
    reason?: string,
    cause?: IntegrationFailureCause,
  ) {
    const code = `EXTERNAL_RECORD_${(reason ?? category).toUpperCase()}`;
    super(`External Record retrieval failed: ${code}`);
    this.name = 'ExternalRecordRetrievalFailure';
    this.diagnostic = {
      category,
      code,
      ...(status === undefined ? {} : { status }),
      ...cause,
    };
  }
}

function numericStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;

  return typeof status === 'number' ? status : undefined;
}

function responseHeaders(error: unknown): Record<string, unknown> {
  const headers = (
    error as { response?: { headers?: Record<string, unknown> } } | null
  )?.response?.headers;

  return headers ?? {};
}

/** Header names are case-insensitive. Only presence and the value of the one named header are read. */
function headerValue(headers: Record<string, unknown>, name: string): unknown {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);

  return key === undefined ? undefined : headers[key];
}

/**
 * GitHub's documented rate-limit signals: a 429, or a 403 carrying `retry-after` or
 * `x-ratelimit-remaining: 0`. Decided from status and headers alone, never the message or body.
 */
function isRateLimited(status: number | undefined, error: unknown): boolean {
  if (status === 429) {
    return true;
  }
  if (status !== 403) {
    return false;
  }

  const headers = responseHeaders(error);
  const remaining = headerValue(headers, 'x-ratelimit-remaining');

  return (
    headerValue(headers, 'retry-after') !== undefined ||
    String(remaining).trim() === '0'
  );
}

const SYSTEM_ERROR_CODE = /^(?:E[A-Z0-9_]{1,30}|UND_ERR_[A-Z_]{1,30})$/;
const TRANSPORT_ERROR_NAMES = new Set(['AbortError', 'TimeoutError']);

/**
 * Octokit reports a request that never got a response (DNS, connection, TLS, timeout, abort) as
 * status 500 with no `response`, keeping the fetch error as `cause`. Returns a fixed identifier for
 * it, taken only from a Node or undici error code or a known error name in the cause chain.
 */
function transportFailureReason(error: unknown): string | undefined {
  if ((error as { response?: unknown } | null)?.response !== undefined) {
    return undefined;
  }

  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && SYSTEM_ERROR_CODE.test(code)) {
      return `transport_${code}`;
    }
    if (TRANSPORT_ERROR_NAMES.has(current.name)) {
      return `transport_${current.name}`;
    }
    current = current.cause;
  }

  return 'transport_unknown';
}

/** Classifies a thrown provider error by status and rate-limit headers only, never by message. */
export function classifyProviderReadFailure(
  error: unknown,
): ExternalRecordRetrievalFailure {
  const transportReason = transportFailureReason(error);
  if (transportReason !== undefined) {
    // The 500 status here is Octokit's placeholder, not GitHub's, so it is not reported.
    return new ExternalRecordRetrievalFailure(
      'transport',
      undefined,
      transportReason,
    );
  }

  const status = numericStatus(error);
  const rateLimited = isRateLimited(status, error);

  if (rateLimited) {
    return new ExternalRecordRetrievalFailure('rate_limit', status);
  }
  if (status === 401 || status === 403) {
    return new ExternalRecordRetrievalFailure('authentication', status);
  }
  if (status === 404) {
    return new ExternalRecordRetrievalFailure('absence', status);
  }

  return new ExternalRecordRetrievalFailure('provider_other', status);
}

/**
 * Translates a failed scoped integration lookup into a typed failure carrying a fixed reason,
 * a status and the underlying error's class and codes. The error's text is never kept.
 */
export function translateIntegrationLookupFailure(
  error: unknown,
): ExternalRecordRetrievalFailure {
  if (error instanceof IntegrationUnavailableException) {
    return new ExternalRecordRetrievalFailure(
      'integration_unavailable',
      error.getStatus(),
      `integration_${error.reason}`,
      error.failureCause,
    );
  }

  return new ExternalRecordRetrievalFailure(
    'integration_unavailable',
    error instanceof HttpException ? error.getStatus() : undefined,
    'integration_lookup_failed',
    describeSafeError(error),
  );
}
