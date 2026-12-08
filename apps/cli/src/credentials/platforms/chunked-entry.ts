import { randomUUID } from 'node:crypto';

import type { KeyringEntryFactory } from './keyring';

/**
 * Windows Credential Manager holds at most 2560 bytes per credential, stored as UTF-16. A longer
 * value is split over numbered part entries, and the entry itself then records where they are.
 */
const MAX_UNITS = 1280;
const HEADER = /^heyhey-parts:([0-9a-f-]{36}):(\d+)$/;

function split(value: string): string[] {
  const parts: string[] = [];
  for (let start = 0; start < value.length; ) {
    let end = Math.min(start + MAX_UNITS, value.length);
    // Never cut a surrogate pair: each half alone is not valid text.
    const last = value.charCodeAt(end - 1);
    if (end < value.length && last >= 0xd800 && last <= 0xdbff) {
      end -= 1;
    }
    parts.push(value.slice(start, end));
    start = end;
  }
  return parts;
}

export function chunkedEntryFactory(factory: KeyringEntryFactory): KeyringEntryFactory {
  return (service, account) => {
    const main = factory(service, account);
    const part = (generation: string, index: number) =>
      factory(service, `${account}#part/${generation}/${String(index)}`);

    const readMain = (): string | null => {
      try {
        return main.getPassword();
      } catch (error) {
        const message = error instanceof Error ? error.message.toLowerCase() : '';
        if (message.includes('no matching entry') || message.includes('no entry')) {
          return null;
        }
        throw error;
      }
    };

    const partsOf = (value: string | null) => {
      const header = value === null ? null : HEADER.exec(value);
      if (!header) {
        return [];
      }
      return Array.from({ length: Number(header[2]) }, (_, index) => part(header[1]!, index));
    };

    return {
      getPassword: () => {
        const value = main.getPassword();
        const parts = partsOf(value);
        if (parts.length === 0) {
          return value;
        }
        return parts
          .map((entry) => {
            const text = entry.getPassword();
            if (text === null) {
              throw new Error('A part of a stored credential is missing.');
            }
            return text;
          })
          .join('');
      },
      setPassword: (value) => {
        const previous = partsOf(readMain());
        if (value.length <= MAX_UNITS) {
          main.setPassword(value);
        } else {
          // New parts first, so the old value stays readable until the entry switches over.
          const generation = randomUUID();
          const chunks = split(value);
          chunks.forEach((chunk, index) => part(generation, index).setPassword(chunk));
          main.setPassword(`heyhey-parts:${generation}:${String(chunks.length)}`);
        }
        previous.forEach((entry) => entry.deletePassword());
      },
      deletePassword: () => {
        partsOf(readMain()).forEach((entry) => entry.deletePassword());
        return main.deletePassword();
      },
    };
  };
}
