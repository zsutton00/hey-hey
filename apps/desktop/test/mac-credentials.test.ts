import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

// Run against a packaged, Developer ID signed release. Each child is the real bridge host,
// with a new process per operation so in-memory caching cannot pass the reopen check.
const bundle = process.env['HEYHEY_TEST_SIGNED_APP'];
test(
  'signed bridge preserves a readable legacy connection and reopens with its old keychain locked',
  {
    skip: !bundle && 'requires HEYHEY_TEST_SIGNED_APP',
  },
  async (t) => {
    const home = await mkdtemp(join(await realpath(tmpdir()), 'heyhey-keychain-test-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const env = { ...process.env, HOME: home, CFFIXED_USER_HOME: home, ELECTRON_RUN_AS_NODE: '1' };
    const keychain = join(home, 'fixture.keychain-db');
    const login = join(home, 'Library/Keychains/login.keychain-db');
    const password = randomBytes(32).toString('hex');
    await mkdir(dirname(login), { recursive: true });
    const security = (...args: string[]) =>
      execFileSync('/usr/bin/security', args, { env, encoding: 'utf8' });
    security('create-keychain', '-p', password, keychain);
    await symlink(keychain, login);
    assert.equal(
      await realpath(security('default-keychain', '-d', 'user').trim().replaceAll('"', '')),
      await realpath(keychain),
    );
    security('unlock-keychain', '-p', password, keychain);

    const script = join(home, 'check.cjs');
    await writeFile(
      script,
      `
    const assert = require('node:assert/strict');
    const [worker, service, mode] = process.argv.slice(2);
    const operate = mode === 'seed' ? undefined : require(worker + '/dist/credentials.node');
    const { Entry } = require(worker + '/node_modules/@napi-rs/keyring');
    const account = 'current/machine_id';
    const privateAccount = 'existing-machine/private_key';
    const { generateKeyPairSync, sign, verify, randomBytes } = require('node:crypto');
    const fs = require('node:fs');
    const publicFile = require('node:path').join(process.env.HOME, service + '.pub');
    if (mode === 'seed') {
      const keys = generateKeyPairSync('ed25519');
      new Entry(service, privateAccount).setPassword(keys.privateKey.export({type:'pkcs8',format:'pem'}));
      fs.writeFileSync(publicFile, keys.publicKey.export({type:'spki',format:'pem'}));
      new Entry(service, account).setPassword('existing-machine');
    } else if (mode === 'clean') {
      const active = operate('initialize', service, '');
      operate('delete', active, account);
      operate('delete', active, privateAccount);
      operate('delete', service, 'active-store');
    } else {
      const active = operate('initialize', service, '');
      if (mode === 'locked-first' || mode === 'reconnected') {
        assert.equal(operate('get', active, privateAccount), null);
        assert.equal(operate('get', active, account), mode === 'locked-first' ? null : 'new-machine');
        operate('set', active, account, 'new-machine');
      } else {
        assert.equal(operate('get', active, account), 'existing-machine');
        const challenge = randomBytes(32);
        const proof = sign(null, challenge, operate('get', active, privateAccount));
        assert.ok(verify(null, challenge, fs.readFileSync(publicFile), proof));
      }
      operate('set', active, 'diagnostic/test', 'marker');
      assert.equal(operate('get', active, 'diagnostic/test'), 'marker');
      operate('delete', active, 'diagnostic/test');
    }
  `,
    );
    const readable = 'heyhey-desktop-test-' + randomUUID();
    const locked = 'heyhey-desktop-test-' + randomUUID();
    const run = (service: string, mode: string) => {
      const app = (mode === 'seed' && process.env['HEYHEY_TEST_PREVIOUS_SIGNED_APP']) || bundle!;
      const executable = join(app, 'Contents/MacOS/Hey Hey');
      const worker = join(app, 'Contents/Resources/runtime/workers/cli');
      execFileSync(executable, [script, worker, service, mode], { env, timeout: 15000 });
    };
    try {
      run(readable, 'seed');
      run(locked, 'seed');
      run(readable, 'migrate');
      security('lock-keychain', keychain);
      run(readable, 'reopen');
      run(locked, 'locked-first');
      security('unlock-keychain', '-p', password, keychain);
      run(locked, 'reconnected');
    } finally {
      security('unlock-keychain', '-p', password, keychain);
      run(readable, 'clean');
      run(locked, 'clean');
      security('delete-keychain', keychain);
    }
  },
);
