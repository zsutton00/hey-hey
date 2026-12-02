import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseAccount, passkeyOutcome, touchIdConfiguration } from '../src/passkeys.ts';

const origin = 'http://localhost:3850';
const account = { credentialId: 'Y3JlZGVudGlhbA', name: 'Ada' };

test('only a signed release with its own keychain access group turns on Touch ID passkeys', () => {
  assert.deepEqual(touchIdConfiguration('ABCDE12345.dev.heyhey.desktop.webauthn'), {
    kind: 'touch-id',
    options: {
      touchID: {
        keychainAccessGroup: 'ABCDE12345.dev.heyhey.desktop.webauthn',
        promptReason: 'approve Hey Hey on this Mac',
      },
    },
  });
  assert.deepEqual(touchIdConfiguration(null), { kind: 'unavailable', cause: 'unsigned_build' });
  for (const group of ['', 'ABCDE12345.com.example.other.webauthn', 'ABCDE12345.*']) {
    assert.deepEqual(
      touchIdConfiguration(group),
      { kind: 'unavailable', cause: 'invalid_access_group' },
      group,
    );
  }
});

test('passkey sign-in answers only the ready workspace page for the local relying party', () => {
  const request = { relyingPartyId: 'localhost', accounts: [account], frameOrigin: origin };
  assert.deepEqual(chooseAccount(request, origin), {
    kind: 'select',
    credentialId: account.credentialId,
  });

  const second = { credentialId: 'b3RoZXI', name: 'Grace' };
  assert.deepEqual(chooseAccount({ ...request, accounts: [account, second] }, origin), {
    kind: 'ask',
    accounts: [account, second],
  });

  assert.deepEqual(chooseAccount({ ...request, frameOrigin: null }, origin), {
    kind: 'refuse',
    cause: 'wrong_frame',
  });
  assert.deepEqual(chooseAccount({ ...request, frameOrigin: 'https://example.com' }, origin), {
    kind: 'refuse',
    cause: 'wrong_frame',
  });
  assert.deepEqual(chooseAccount(request, null), { kind: 'refuse', cause: 'wrong_frame' });
  assert.deepEqual(chooseAccount({ ...request, relyingPartyId: 'example.com' }, origin), {
    kind: 'refuse',
    cause: 'wrong_rp',
  });
  assert.deepEqual(chooseAccount({ ...request, accounts: [] }, origin), {
    kind: 'refuse',
    cause: 'no_accounts',
  });
});

test('the shell logs a passkey ceremony only from its fixed-shape report', () => {
  assert.deepEqual(passkeyOutcome('[desktop-passkey] create timed_out AbortError'), {
    stage: 'create',
    outcome: 'timed_out',
    cause: 'AbortError',
  });
  assert.deepEqual(passkeyOutcome('[desktop-passkey] get succeeded none'), {
    stage: 'get',
    outcome: 'succeeded',
    cause: 'none',
  });

  for (const message of [
    '[desktop-passkey] create cancelled NotAllowedError http://localhost:3850/local#approval=secret',
    '[desktop-passkey] create cancelled Y2hhbGxlbmdl',
    '[desktop-passkey] sign succeeded none',
    '[desktop-passkey] create approved none',
    'create cancelled NotAllowedError',
  ]) {
    assert.equal(passkeyOutcome(message), null, message);
  }
});
