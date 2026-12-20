import { isAxiosError } from "axios";
import type { z } from "zod";
import { log } from "../../utils/logger";

/**
 * Shared parts of the outboxes that keep a started session's decision until it
 * is written: one localStorage item per session, guarded storage calls, and
 * retries. Storage can be full, blocked or missing; every failure is logged
 * with its cause and the outbox carries on in memory.
 */

/** Waits before each retry; there is one more attempt than delays. */
const RETRY_DELAYS_MS = [250, 1000, 3000];

/** A refusal (bad input, forbidden, missing) will not succeed on retry. */
export const isRetryable = (error: unknown): boolean => {
  const status = isAxiosError(error) ? error.response?.status : undefined;
  if (status === undefined) {
    return true;
  }

  return status >= 500 || status === 408 || status === 429;
};

export const describeError = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

export const errorStatus = (error: unknown) =>
  isAxiosError(error) ? error.response?.status : undefined;

export type Attempt<T> = { ok: true; value: T } | { ok: false };

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs a request, retrying retryable failures. `onFailure` logs each failed
 * attempt. Stops without another request once `isCurrent` says the work was
 * abandoned, as a reload abandons it.
 */
export async function attemptWithRetries<T>(
  request: () => Promise<T>,
  {
    onFailure,
    isCurrent,
  }: {
    onFailure: (error: unknown, attempt: number, retrying: boolean) => void;
    isCurrent: () => boolean;
  },
): Promise<Attempt<T>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { ok: true, value: await request() };
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      const retrying = isRetryable(error) && delay !== undefined;
      onFailure(error, attempt, retrying);
      if (!retrying) {
        return { ok: false };
      }

      await wait(delay);
      if (!isCurrent()) {
        return { ok: false };
      }
    }
  }
}

export interface PendingStorage<T extends { key: string }> {
  /** Where one pending entry is kept in localStorage. */
  storageKey: (key: string) => string;
  /** Every stored entry, each read and validated on its own. */
  readAll: () => T[];
  /** Writes one entry; other entries are never touched. */
  write: (entry: T) => void;
  remove: (key: string) => void;
}

/**
 * One localStorage item per pending entry under `prefix`. A stored entry that
 * is not JSON, fails `schema`, or sits under another entry's item is skipped
 * with a log naming its item; the others are read as usual.
 */
export function createPendingStorage<T extends { key: string }>({
  prefix,
  schema,
  logEvent,
  codePrefix,
}: {
  prefix: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  /** Log event prefix, e.g. `follow_up_discussion`. */
  logEvent: string;
  /** Error code prefix, e.g. `FOLLOW_UP_DISCUSSION`. */
  codePrefix: string;
}): PendingStorage<T> {
  const storageKey = (key: string) => `${prefix}${key}`;

  const guard = <R>(
    operation: "list" | "read" | "write" | "remove",
    item: string | null,
    call: (storage: Storage) => R,
  ): R | undefined => {
    try {
      return call(window.localStorage);
    } catch (error) {
      log.error("ui", `${logEvent}.storage_failed`, {
        code: `${codePrefix}_STORAGE_FAILED`,
        operation,
        storageKey: item,
        cause: describeError(error),
      });
      return undefined;
    }
  };

  const skip = (item: string, code: string, detail: object) => {
    log.error("ui", `${logEvent}.stored_entry_skipped`, {
      code: `${codePrefix}_STORED_ENTRY_${code}`,
      storageKey: item,
      ...detail,
    });
    return null;
  };

  const parse = (item: string, raw: string): T | null => {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (error) {
      return skip(item, "NOT_JSON", {
        cause: error instanceof Error ? error.message : String(error),
      });
    }

    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      return skip(item, "INVALID", {
        issues: parsed.error.issues.map(({ path, code }) => ({ path, code })),
      });
    }

    if (storageKey(parsed.data.key) !== item) {
      return skip(item, "MISPLACED", { key: parsed.data.key });
    }

    return parsed.data;
  };

  const readAll = (): T[] => {
    const items =
      guard("list", null, (storage) =>
        Array.from({ length: storage.length }, (_, index) =>
          storage.key(index),
        ),
      ) ?? [];

    return items.flatMap((item) => {
      if (!item?.startsWith(prefix)) {
        return [];
      }

      const raw = guard("read", item, (storage) => storage.getItem(item));
      const entry = raw ? parse(item, raw) : null;
      return entry ? [entry] : [];
    });
  };

  return {
    storageKey,
    readAll,
    write: (entry) => {
      const item = storageKey(entry.key);
      guard("write", item, (storage) =>
        storage.setItem(item, JSON.stringify(entry)),
      );
    },
    remove: (key) => {
      const item = storageKey(key);
      guard("remove", item, (storage) => storage.removeItem(item));
    },
  };
}
