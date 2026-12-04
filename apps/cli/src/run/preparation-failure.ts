import { isAxiosError } from 'axios';
import { z } from 'zod';
import type { SignedOutCause } from '../auth/types';

const SEND_AGAIN = 'then send your message again.';

export const REPORT_RECOVERY = 'Report the reference.';
export const UNSUPPORTED_ITEM_RECOVERY = 'Start a new session from a supported item.';
export const UNUSABLE_DATA_RECOVERY = 'Update the CLI; if it persists, report the reference.';

export interface PreparationFailureOptions extends ErrorOptions {
  signedOutCause?: SignedOutCause | undefined;
}

/**
 * Why a session's preparation failed. `message` and `recovery` are authored sentences that are
 * safe to show; the original error stays on `cause` for the log.
 */
export class SessionPreparationError extends Error {
  public readonly signedOutCause: SignedOutCause | undefined;

  public constructor(
    message: string,
    public readonly recovery: string = REPORT_RECOVERY,
    options: PreparationFailureOptions = {},
  ) {
    super(message, options);
    this.name = 'SessionPreparationError';
    this.signedOutCause = options.signedOutCause;
  }
}

export const signInRecovery = (signInInstruction: string): string =>
  `${signInInstruction} Then send your message again.`;

export const unusableData = (subject: string, cause?: unknown): SessionPreparationError =>
  new SessionPreparationError(
    `The platform returned ${subject} data this CLI cannot use.`,
    UNUSABLE_DATA_RECOVERY,
    { cause },
  );

const signedOutSentence = (cause: SignedOutCause): string => {
  if (cause === 'unreadable') {
    return 'The saved login could not be read.';
  }
  if (cause === 'expired') {
    return 'This CLI is signed out of your account because its login expired.';
  }
  return 'This CLI is signed out of your account.';
};

/** The failure for an access token that could not be obtained. */
export const accessTokenFailure = (
  result: { error: string; signedOutCause?: SignedOutCause },
  signInInstruction: string,
): SessionPreparationError => {
  const cause = new Error(result.error);
  if (!result.signedOutCause) {
    return new SessionPreparationError(
      'The login could not be refreshed.',
      `Check your connection, ${SEND_AGAIN}`,
      { cause },
    );
  }
  return new SessionPreparationError(
    signedOutSentence(result.signedOutCause),
    signInRecovery(signInInstruction),
    { cause, signedOutCause: result.signedOutCause },
  );
};

const retryAfterRecovery = (header: unknown): string => {
  const value = typeof header === 'string' ? header.trim() : '';
  if (/^\d+$/u.test(value)) {
    return `Wait ${value} seconds, ${SEND_AGAIN}`;
  }
  const retryAt = Date.parse(value);
  if (!Number.isNaN(retryAt)) {
    return `Wait until ${new Date(retryAt).toUTCString()}, ${SEND_AGAIN}`;
  }
  return `Wait a moment, ${SEND_AGAIN}`;
};

/**
 * Explains a failed platform read of `subject` from structured evidence only: an HTTP status,
 * a missing response or the error type. A failure already explained is returned unchanged.
 */
export const readFailure = (
  error: unknown,
  subject: string,
  signInInstruction: string,
): SessionPreparationError => {
  if (error instanceof SessionPreparationError) {
    return error;
  }

  const options = { cause: error };
  if (!isAxiosError(error)) {
    const errorType = error instanceof Error ? error.name : typeof error;
    return new SessionPreparationError(
      `Reading ${subject} failed (${errorType}).`,
      REPORT_RECOVERY,
      options,
    );
  }

  const status = error.response?.status;
  if (status === undefined) {
    return new SessionPreparationError(
      `The platform could not be reached while reading ${subject}.`,
      `Check your network, ${SEND_AGAIN}`,
      options,
    );
  }
  if (status === 401) {
    return new SessionPreparationError(
      "The platform rejected this CLI's login.",
      signInRecovery(signInInstruction),
      options,
    );
  }
  if (status === 403) {
    return new SessionPreparationError(
      `Access to ${subject} was refused.`,
      `Check your access to the project, ${SEND_AGAIN}`,
      options,
    );
  }
  if (status === 404) {
    return new SessionPreparationError(
      `${subject.charAt(0).toUpperCase()}${subject.slice(1)} was not found.`,
      'Check that it still exists, then start from an existing item.',
      options,
    );
  }
  if (status === 429) {
    return new SessionPreparationError(
      'The platform is limiting requests.',
      retryAfterRecovery(error.response?.headers['retry-after']),
      options,
    );
  }
  if (status >= 500) {
    return new SessionPreparationError(
      `The platform failed while reading ${subject} (HTTP ${String(status)}).`,
      `Wait a moment, ${SEND_AGAIN}`,
      options,
    );
  }
  return new SessionPreparationError(
    `Reading ${subject} failed (HTTP ${String(status)}).`,
    REPORT_RECOVERY,
    options,
  );
};

export interface CauseDescription {
  causeName: string;
  causeMessage: string;
  signedOutCause?: SignedOutCause;
  httpStatus?: number;
  apiMessage?: string;
}

/**
 * The failure's cause for the log line: error type and message, signed-out cause, or HTTP status
 * and the API's own reason; never template or Context content.
 */
export const describeCause = (error: unknown): CauseDescription => {
  if (error instanceof SessionPreparationError) {
    const original =
      error.cause === undefined
        ? { causeName: error.name, causeMessage: error.message }
        : describeCause(error.cause);
    return {
      ...original,
      ...(error.signedOutCause ? { signedOutCause: error.signedOutCause } : {}),
    };
  }

  if (isAxiosError(error)) {
    const body: unknown = error.response?.data;
    const apiMessage = z.object({ message: z.string() }).safeParse(body);

    return {
      causeName: error.name,
      causeMessage: error.message,
      ...(error.response ? { httpStatus: error.response.status } : {}),
      ...(apiMessage.success ? { apiMessage: apiMessage.data.message } : {}),
    };
  }

  if (error instanceof Error) {
    return { causeName: error.name, causeMessage: error.message };
  }

  return { causeName: typeof error, causeMessage: String(error) };
};
