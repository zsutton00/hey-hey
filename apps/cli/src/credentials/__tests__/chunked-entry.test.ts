import { expect, it } from 'vitest';
import { chunkedEntryFactory } from '../platforms/chunked-entry';

it('round-trips and removes a value longer than one Windows credential can hold', () => {
  const stored = new Map<string, string>();
  const entry = chunkedEntryFactory((_, account) => ({
    getPassword: () => stored.get(account) ?? null,
    setPassword: (value) => {
      // The platform limit: 2560 bytes of UTF-16.
      if (value.length > 1280) {
        throw new Error('longer than the platform limit');
      }
      stored.set(account, value);
    },
    deletePassword: () => stored.delete(account),
  }))('service', 'account');
  const long = `${'a'.repeat(1279)}😀${'b'.repeat(3000)}`;

  entry.setPassword(long);
  expect(entry.getPassword()).toBe(long);

  entry.setPassword(`${long}!`);
  expect(entry.getPassword()).toBe(`${long}!`);
  expect(stored.size).toBe(5);

  entry.deletePassword();
  expect(stored.size).toBe(0);
});
