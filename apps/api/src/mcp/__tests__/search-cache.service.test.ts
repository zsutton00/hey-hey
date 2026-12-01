import { SearchCacheService } from '../tools/search-cache.service';

interface FakeResult {
  results: { id: string }[];
  total: number;
}

describe('SearchCacheService', () => {
  let cache: SearchCacheService;

  beforeEach(() => {
    cache = new SearchCacheService();
  });

  describe('generateKey', () => {
    it('produces deterministic keys regardless of insertion order', () => {
      const key1 = cache.generateKey({ b: 2, a: 1 });
      const key2 = cache.generateKey({ a: 1, b: 2 });
      expect(key1).toBe(key2);
    });

    it('excludes undefined and null values', () => {
      const key1 = cache.generateKey({ query: 'test', status: undefined });
      const key2 = cache.generateKey({ query: 'test' });
      expect(key1).toBe(key2);
    });

    it('differentiates by filter values', () => {
      const key1 = cache.generateKey({ query: 'q', status: 'DONE' });
      const key2 = cache.generateKey({ query: 'q', status: 'ACTIVE' });
      expect(key1).not.toBe(key2);
    });

    it('normalizes query text to lowercase', () => {
      const key1 = cache.generateKey({ query: 'Auth Flow' });
      const key2 = cache.generateKey({ query: 'auth flow' });
      expect(key1).toBe(key2);
    });

    it('isolates authorized Service scope in the cache key', () => {
      const key1 = cache.generateKey({
        tool: 'search_implementation_hints',
        serviceIds: ['service-a', 'service-b'],
      });
      const key2 = cache.generateKey({
        tool: 'search_implementation_hints',
        serviceIds: ['service-a', 'service-b'],
      });
      const key3 = cache.generateKey({
        tool: 'search_implementation_hints',
        serviceIds: ['service-a'],
      });

      expect(key1).toBe(key2);
      expect(key1).not.toBe(key3);
    });
  });

  describe('get / set', () => {
    it('returns stored result on exact-match', () => {
      const result: FakeResult = { results: [{ id: 'r1' }], total: 1 };
      cache.set('key-1', result);

      expect(cache.get<FakeResult>('key-1')).toEqual(result);
    });

    it('returns undefined on cache miss', () => {
      expect(cache.get('nonexistent')).toBeUndefined();
    });

    it('overwrites existing entries for the same key', () => {
      cache.set('key-1', { v: 1 });
      cache.set('key-1', { v: 2 });

      expect(cache.get('key-1')).toEqual({ v: 2 });
    });

    it('evicts expired entries on get', () => {
      cache.set('key-1', { v: 1 });

      jest.spyOn(Date, 'now').mockReturnValueOnce(Date.now() + 61_000);

      expect(cache.get('key-1')).toBeUndefined();
    });

    it('evicts oldest entry when max size is reached', () => {
      // Fill cache to capacity (500)
      for (let i = 0; i < 500; i++) {
        cache.set(`key-${i}`, { v: i });
      }

      // Adding one more should evict the oldest (key-0)
      cache.set('key-new', { v: 'new' });

      expect(cache.get('key-0')).toBeUndefined();
      expect(cache.get('key-new')).toEqual({ v: 'new' });
      expect(cache.get('key-1')).toEqual({ v: 1 });
    });
  });
});
