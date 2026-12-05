/**
 * Driver and database codes are fixed-format identifiers (Prisma `P2010`,
 * SQLSTATE `42P01`, Node `ECONNREFUSED`), unlike messages, which can embed
 * connection strings or payloads. Anything else is dropped.
 */
const SAFE_CODE_PATTERN = /^(P\d{4}|[0-9A-Z]{5}|E[A-Z]{2,24})$/;

interface CodedError {
  code?: unknown;
  errorCode?: unknown;
  meta?: { code?: unknown };
}

export interface SafeErrorCauses {
  errorCode?: string;
  databaseCode?: string;
}

export interface SafeErrorDescription extends SafeErrorCauses {
  errorName: string;
}

function isCodedError(error: unknown): error is CodedError {
  return error instanceof Error;
}

function safeCode(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_CODE_PATTERN.test(value)
    ? value
    : undefined;
}

/** Allowlisted, bounded cause identifiers; never the error message. */
export function readSafeErrorCauses(error: unknown): SafeErrorCauses {
  if (!isCodedError(error)) {
    return {};
  }
  return {
    errorCode: safeCode(error.code) ?? safeCode(error.errorCode),
    databaseCode: safeCode(error.meta?.code),
  };
}

/**
 * The error class plus its cause identifiers, for a log line. A wrapper such as
 * fetch's `TypeError` carries its code on `cause`, so that is read as a fallback.
 */
export function describeSafeError(error: unknown): SafeErrorDescription {
  if (!(error instanceof Error)) {
    return { errorName: typeof error };
  }

  const own = readSafeErrorCauses(error);

  return {
    errorName: error.constructor.name,
    errorCode: own.errorCode ?? readSafeErrorCauses(error.cause).errorCode,
    databaseCode: own.databaseCode,
  };
}
