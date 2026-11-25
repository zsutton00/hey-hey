import { isAxiosError } from "axios";

/**
 * Where a request failed: with a server response, after being sent with no
 * response, while being set up, or outside HTTP entirely.
 */
export type RequestFailureCategory =
  "RESPONSE" | "NO_RESPONSE" | "REQUEST_SETUP" | "NON_HTTP";

/** The reason a read failed, without any request or response content. */
export interface RequestFailureCause {
  status: number | undefined;
  code: string | undefined;
  category: RequestFailureCategory;
  errorName: string;
}

const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

const readServerCode = (data: unknown): string | undefined => {
  if (typeof data !== "object" || data === null || !("code" in data)) {
    return undefined;
  }
  const { code } = data;
  return typeof code === "string" && ERROR_CODE.test(code) ? code : undefined;
};

const safeCode = (code: string | undefined): string | undefined =>
  code && ERROR_CODE.test(code) ? code : undefined;

/**
 * Describes a failed request for a log line. Messages, URLs and bodies can
 * echo request values (search text, labels), so only the status, a
 * well-formed error code, the transport category and the error class are kept.
 */
export function describeRequestFailure(error: unknown): RequestFailureCause {
  if (!isAxiosError(error)) {
    return {
      status: undefined,
      code: undefined,
      category: "NON_HTTP",
      errorName: error instanceof Error ? error.name : typeof error,
    };
  }

  if (error.response) {
    return {
      status: error.response.status,
      code: readServerCode(error.response.data) ?? safeCode(error.code),
      category: "RESPONSE",
      errorName: error.name,
    };
  }

  // Axios sets `request` once the request was sent; without it the failure
  // happened while the request was being built.
  return {
    status: undefined,
    code: safeCode(error.code),
    category: error.request ? "NO_RESPONSE" : "REQUEST_SETUP",
    errorName: error.name,
  };
}

const REFUSED_OR_MISSING = new Set([401, 403, 404]);

/**
 * True when the server refused the read or said the resource is gone. Content
 * from an earlier read must not stay on screen after such an answer.
 */
export function isRefusedOrMissing(error: unknown): boolean {
  const status = isAxiosError(error) ? error.response?.status : undefined;
  return status !== undefined && REFUSED_OR_MISSING.has(status);
}

export function isMissing(error: unknown): boolean {
  return isAxiosError(error) && error.response?.status === 404;
}
