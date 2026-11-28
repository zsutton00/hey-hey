/**
 * In-memory search result cache for MCP tool calls.
 *
 * Intercepts at the tool provider layer (not inside UnifiedSearchService) so
 * caching is scoped to MCP tool invocations without affecting REST API
 * callers.
 *
 * A page is reused only for an identical request: same tool, query, filters,
 * pagination and read policy. A similar wording is a different search, so it
 * is never answered from another query's page.
 *
 * "Conversation turn" scoping is achieved via TTL expiration (60s) rather than
 * an explicit turn/session ID, because the MCP transport does not expose a
 * conversation turn identifier.
 */
import { Injectable } from '@nestjs/common';
import { ReadPolicyContext } from '../../read-restriction/read-policy';

interface CacheEntry<T = unknown> {
  result: T;
  storedAt: number;
}

const DEFAULT_TTL_MS = 60_000;
const MAX_ENTRIES = 500;

@Injectable()
export class SearchCacheService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly ttlMs = DEFAULT_TTL_MS;

  /**
   * Build a deterministic cache key from search parameters.
   * Sorts keys and normalizes query text to ensure consistent matching.
   */
  generateKey(params: Record<string, unknown>): string {
    // A result found under one read policy must never answer a caller under another.
    const scoped: Record<string, unknown> = {
      ...params,
      readPolicy: ReadPolicyContext.current().scope,
    };
    const sorted = Object.keys(scoped)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        let value = scoped[key];
        if (value === undefined || value === null) return acc;
        if (key === 'query' && typeof value === 'string') {
          value = value.toLowerCase().trim();
        }
        acc[key] = value;
        return acc;
      }, {});
    return JSON.stringify(sorted);
  }

  /**
   * Exact-match lookup by cache key. Returns undefined on miss or expiry.
   */
  get<T = unknown>(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) {
      return undefined;
    }

    if (this.isExpired(entry)) {
      this.cache.delete(key);
      return undefined;
    }

    return entry.result as T;
  }

  /**
   * Store a search result in the cache.
   */
  set<T = unknown>(key: string, result: T): void {
    if (this.cache.size >= MAX_ENTRIES && !this.cache.has(key)) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) {
        this.cache.delete(oldestKey);
      }
    }

    this.cache.set(key, { result, storedAt: Date.now() });
  }

  private isExpired(entry: CacheEntry): boolean {
    return Date.now() - entry.storedAt > this.ttlMs;
  }
}
