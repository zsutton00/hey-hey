import {
  useQueryClient,
  type Query,
  type QueryKey,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { logger } from "../../utils/logger";
import { describeRequestFailure } from "./requestFailure";

/**
 * The failure each live query last logged, held weakly so a removed query
 * (and the filters in its key) is not retained by the log bookkeeping.
 */
const loggedFailures = new WeakMap<
  Query,
  { error?: number; refusal?: number }
>();

export interface SettledFailure {
  queryKey: QueryKey;
  /** The failure the query settled to, or null when it has none. */
  error: Error | null;
  /**
   * "error" for a thrown failure; "refusal" for a refused answer cached as
   * the query's result.
   */
  settledAs: "error" | "refusal";
  /**
   * Changes whenever the query settles again (its error count, or when its
   * data was last written); only re-runs the check, the count decides.
   */
  settledRevision: number;
  message: string;
  operation: string;
  scope: Record<string, string | undefined>;
}

/**
 * Logs a query's settled failure once, however many observers or renders see
 * it. Each later failure of the same query logs again.
 */
export function useSettledFailureLog({
  queryKey,
  error,
  settledAs,
  settledRevision,
  message,
  operation,
  scope,
}: SettledFailure): void {
  const client = useQueryClient();

  useEffect(() => {
    if (!error) {
      return;
    }
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (!query) {
      return;
    }
    // Counts, not timestamps, so two failures in one millisecond both log.
    // Refusals and thrown errors keep separate counts so neither overwrites
    // the other.
    const count =
      settledAs === "error"
        ? query.state.errorUpdateCount
        : query.state.dataUpdateCount;
    const logged = loggedFailures.get(query) ?? {};
    if (logged[settledAs] === count) {
      return;
    }
    loggedFailures.set(query, { ...logged, [settledAs]: count });
    logger.warn("data_hooks", message, {
      operation,
      ...scope,
      ...describeRequestFailure(error),
    });
    // Each settled failure is a new Error; key, wording and scope follow it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, error, settledAs, settledRevision]);
}
