import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChildRecord } from '../src/profile.ts';
import {
  ChildOwnershipError,
  killVerifiedProcess,
  signalVerifiedChild,
  type IdentityReader,
} from '../src/process-identity.ts';

// A live process, so a failed or mismatched lookup can never be excused as "already ended".
const record: ChildRecord = {
  service: 'ui',
  pid: process.pid,
  marker: 'marker',
  startedAt: 'Tue Dec  1 10:00:00 2026',
};

test('on the Mac, no other work runs between the identity check and the signal', async () => {
  const events: string[] = [];
  const mac: IdentityReader = {
    processStart: async () => assert.fail('the Mac path reads identity synchronously'),
    identity: {
      kind: 'synchronous',
      readNow: () => {
        events.push('check');
        return record.startedAt;
      },
    },
  };

  // Work queued just before the call, as an exit handler or timer callback would be.
  void Promise.resolve().then(() => events.push('queued promise'));
  queueMicrotask(() => events.push('queued microtask'));
  const signalled = signalVerifiedChild(record, () => events.push('signal'), mac);
  events.push('returned');

  assert.equal(await signalled, true);
  assert.deepEqual(events, ['check', 'signal', 'returned', 'queued promise', 'queued microtask']);
});

test('on the Mac, a different process at the recorded PID is never signalled', async () => {
  const events: string[] = [];
  const reused: IdentityReader = {
    processStart: async () => assert.fail('the Mac path reads identity synchronously'),
    identity: { kind: 'synchronous', readNow: () => 'Wed Dec  2 09:00:00 2026' },
  };

  await assert.rejects(
    signalVerifiedChild(record, () => events.push('signal'), reused),
    ChildOwnershipError,
  );
  assert.deepEqual(events, []);
});

test('on Windows, the time-limited lookup confirms identity before the signal', async () => {
  const events: string[] = [];
  let answer: (startedAt: string) => void = () => undefined;
  const windows: IdentityReader = {
    processStart: () => {
      events.push('lookup started');
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
    identity: { kind: 'handle', terminateIfSame: async () => assert.fail('not a leftover') },
  };

  const signalled = signalVerifiedChild(record, () => events.push('signal'), windows);
  await Promise.resolve();
  assert.deepEqual(events, ['lookup started']);

  answer(record.startedAt ?? '');
  assert.equal(await signalled, true);
  assert.deepEqual(events, ['lookup started', 'signal']);

  const failed: IdentityReader = {
    processStart: async () => {
      throw new Error('Windows did not report the process start time (TIMEOUT).');
    },
    identity: { kind: 'handle', terminateIfSame: async () => assert.fail('not a leftover') },
  };
  await assert.rejects(
    signalVerifiedChild(record, () => events.push('unconfirmed signal'), failed),
    ChildOwnershipError,
  );
  assert.ok(!events.includes('unconfirmed signal'));
});

/** A Windows reader whose check-and-terminate helper answers as given. */
function windowsLeftover(terminateIfSame: (pid: number, startedAt: string) => Promise<boolean>) {
  const reader: IdentityReader = {
    processStart: async () => assert.fail('the helper checks identity itself'),
    identity: { kind: 'handle', terminateIfSame },
  };
  return reader;
}

const windowsRecord: ChildRecord = { ...record, startedAt: '134089524000000000' };

test('a Windows leftover is ended only by the helper that checked it, never by PID', async (t) => {
  // process.kill(pid, 0) only asks whether the PID is in use; any other use would kill by PID.
  const kill = t.mock.method(process, 'kill');
  const asked: Array<[number, string]> = [];
  const killed = await killVerifiedProcess(
    windowsRecord,
    'SIGTERM',
    windowsLeftover(async (pid, startedAt) => {
      asked.push([pid, startedAt]);
      return true;
    }),
  );

  assert.equal(killed, true);
  assert.deepEqual(asked, [[windowsRecord.pid, windowsRecord.startedAt]]);
  assert.equal(kill.mock.callCount(), 0);
});

test('a mismatch, error or timeout in the Windows helper kills nothing', async (t) => {
  const kill = t.mock.method(process, 'kill');
  const failures = [
    new Error('The live process started at a different time.'),
    new Error('Windows could not end the process (-2147467259).'),
    new Error('Windows could not check the process (TIMEOUT).'),
  ];
  for (const failure of failures) {
    await assert.rejects(
      killVerifiedProcess(
        windowsRecord,
        'SIGKILL',
        windowsLeftover(async () => {
          throw failure;
        }),
      ),
      ChildOwnershipError,
    );
  }
  // Only the liveness probe ran; nothing was signalled by PID.
  assert.ok(kill.mock.calls.every((call) => call.arguments[1] === 0));
});
