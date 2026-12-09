import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ContainmentError,
  desktopPlatform,
  MAC_PLATFORM,
  WINDOWS_IDENTITY_TIMEOUT_MS,
  WINDOWS_PLATFORM,
  windowsContainChildren,
  windowsProcessStart,
  windowsTerminateIfSame,
  type PowerShellRunner,
} from '../src/platform.ts';

/** A realistic Windows 11 user environment, with Windows' own mixed-case variable names. */
const windowsUser = {
  SystemRoot: 'C:\\WINDOWS',
  SystemDrive: 'C:',
  windir: 'C:\\WINDOWS',
  ComSpec: 'C:\\WINDOWS\\system32\\cmd.exe',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  USERNAME: 'Zoë',
  USERPROFILE: 'C:\\Users\\Zoë Ng',
  APPDATA: 'C:\\Users\\Zoë Ng\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\Zoë Ng\\AppData\\Local',
  TEMP: 'C:\\Users\\Zoë Ng\\AppData\\Local\\Temp',
  TMP: 'C:\\Users\\Zoë Ng\\AppData\\Local\\Temp',
  Path: 'C:\\Program Files\\nodejs\\;relative\\bin;C:\\Users\\Zoë Ng\\.cargo\\bin',
  HEYHEY_API_URL: 'https://example.invalid',
} satisfies NodeJS.ProcessEnv;

test('each platform keeps the workspace in its own per-user folder, apart from the CLI', () => {
  assert.equal(desktopPlatform('win32'), WINDOWS_PLATFORM);
  assert.equal(desktopPlatform('darwin'), MAC_PLATFORM);

  // The CLI keeps its data in %APPDATA%\heyhey; NTFS ignores case, so only the folder root differs.
  assert.equal(
    WINDOWS_PLATFORM.defaultProfileDirectory(windowsUser),
    'C:\\Users\\Zoë Ng\\AppData\\Local\\HeyHey',
  );
  assert.equal(
    MAC_PLATFORM.defaultProfileDirectory(),
    join(homedir(), 'Library', 'Application Support', 'HeyHey Desktop'),
  );
});

test('Windows services run the bundled .exe files with only the system environment', () => {
  assert.equal(WINDOWS_PLATFORM.executable('postgres/bin/pg_ctl'), 'postgres/bin/pg_ctl.exe');
  assert.equal(WINDOWS_PLATFORM.postgresLaunch, 'pg_ctl');

  const service = WINDOWS_PLATFORM.serviceEnvironment(windowsUser);
  assert.equal(service['PATH'], 'C:\\WINDOWS\\System32;C:\\WINDOWS;C:\\WINDOWS\\System32\\Wbem');
  assert.equal(service['SystemRoot'], 'C:\\WINDOWS');
  assert.equal(service['LOCALAPPDATA'], windowsUser.LOCALAPPDATA);
  assert.equal(service['HEYHEY_API_URL'], undefined);
  assert.equal(service['Path'], undefined);

  // Only the bridge runs people's own tools, so only it also sees their install folders.
  const bridge = WINDOWS_PLATFORM.bridgeEnvironment(windowsUser)['PATH']?.split(';');
  assert.deepEqual(bridge, [
    'C:\\Program Files\\nodejs\\',
    'C:\\Users\\Zoë Ng\\.cargo\\bin',
    'C:\\Users\\Zoë Ng\\AppData\\Roaming\\npm',
    'C:\\Users\\Zoë Ng\\.local\\bin',
    'C:\\WINDOWS\\System32',
    'C:\\WINDOWS',
    'C:\\WINDOWS\\System32\\Wbem',
  ]);
});

/** A failure shaped like the one Node's execFile reports. */
function execFailure(code: string | number | null, killed: boolean): Error {
  return Object.assign(new Error('Command failed: powershell.exe\nsecret output'), {
    code,
    killed,
  });
}

test('Windows identifies a process by PID and creation time without blocking startup', async () => {
  const calls: { args: readonly string[]; timeoutMs: number }[] = [];
  const slowPowerShell: PowerShellRunner = async (args, timeoutMs) => {
    calls.push({ args, timeoutMs });
    await delay(30);
    return '133475328001234567\r\n';
  };

  const lookup = windowsProcessStart(slowPowerShell)(4242);
  const first = await Promise.race([
    lookup.then(() => 'lookup'),
    new Promise((resolve) => setImmediate(resolve, 'event loop')),
  ]);
  assert.equal(first, 'event loop', 'the event loop must keep running while PowerShell answers');

  assert.equal(await lookup, '133475328001234567');
  assert.equal(calls.length, 1);
  assert.match(calls[0]?.args.at(-1) ?? '', /Get-Process -Id 4242 /);
  assert.equal(calls[0]?.timeoutMs, WINDOWS_IDENTITY_TIMEOUT_MS);
  assert.ok(WINDOWS_IDENTITY_TIMEOUT_MS <= 10_000);

  assert.equal(await windowsProcessStart(async () => 'absent\r\n')(4242), undefined);
});

test('a failed or timed-out Windows lookup leaves the process unconfirmed, with its cause', async () => {
  const cases: [string, PowerShellRunner, RegExp][] = [
    ['timeout', async () => Promise.reject(execFailure(null, true)), /\(TIMEOUT\)/],
    ['missing PowerShell', async () => Promise.reject(execFailure('ENOENT', false)), /\(ENOENT\)/],
    ['PowerShell error', async () => Promise.reject(execFailure(1, false)), /\(1\)/],
    ['unreadable answer', async () => 'Get-Process : Access is denied.', /\(UNREADABLE\)/],
    ['empty answer', async () => '', /\(UNREADABLE\)/],
  ];
  for (const [name, run, cause] of cases) {
    await assert.rejects(windowsProcessStart(run)(4242), (error: Error) => {
      assert.match(error.message, cause, name);
      assert.doesNotMatch(error.message, /secret output/, name);
      return true;
    });
  }
});

test('a Windows leftover is checked and terminated as one process object in one helper call', async () => {
  const scripts: string[] = [];
  const answering =
    (answer: string): PowerShellRunner =>
    async (args) => {
      scripts.push(args.at(-1) ?? '');
      return `${answer}\r\n`;
    };

  assert.equal(await windowsTerminateIfSame(answering('killed'))(4242, '133475328001234567'), true);
  const [script = ''] = scripts;
  // The handle is taken first, so the comparison and the kill reach the same process.
  const handle = script.indexOf('$p.Handle');
  const compare = script.indexOf("-ne '133475328001234567'");
  const kill = script.indexOf('$p.Kill()');
  assert.ok(script.includes('Get-Process -Id 4242'));
  assert.ok(handle >= 0 && handle < compare && compare < kill, script);
  assert.equal(scripts.length, 1);

  assert.equal(
    await windowsTerminateIfSame(answering('absent'))(4242, '133475328001234567'),
    false,
  );
});

test('a mismatch, failure or timeout in the Windows helper is reported and kills nothing', async () => {
  const cases: [string, PowerShellRunner, RegExp][] = [
    ['mismatch', async () => 'mismatch', /different time/],
    ['kill failed', async () => 'failed -2147467259', /\(-2147467259\)/],
    ['timeout', async () => Promise.reject(execFailure(null, true)), /\(TIMEOUT\)/],
    ['unreadable answer', async () => 'secret output', /\(UNREADABLE\)/],
  ];
  for (const [name, run, cause] of cases) {
    await assert.rejects(
      windowsTerminateIfSame(run)(4242, '133475328001234567'),
      (error: Error) => {
        assert.match(error.message, cause, name);
        assert.doesNotMatch(error.message, /secret output/, name);
        return true;
      },
    );
  }

  // A record whose start time is not a creation time never reaches PowerShell.
  let ran = false;
  await assert.rejects(
    windowsTerminateIfSame(async () => {
      ran = true;
      return 'killed';
    })(4242, "1'; Stop-Process -Id 1; '"),
    /UNREADABLE/,
  );
  assert.equal(ran, false);
});

test('a failed Windows containment reports its step and Win32 error, never PowerShell output', async () => {
  const cases: [string, PowerShellRunner, RegExp, string, number | undefined][] = [
    ['failed step', async () => 'failed ASSIGN_APP:5\r\n', /\(ASSIGN_APP:5\)/, 'ASSIGN_APP', 5],
    [
      'blocked compile',
      async () => 'failed POWERSHELL:-2146233087',
      /\(POWERSHELL:-2146233087\)/,
      'POWERSHELL',
      -2146233087,
    ],
    [
      'timeout',
      async () => Promise.reject(execFailure(null, true)),
      /\(TIMEOUT\)/,
      'TIMEOUT',
      undefined,
    ],
    ['unreadable answer', async () => 'secret output', /\(UNREADABLE\)/, 'UNREADABLE', undefined],
  ];
  for (const [name, run, cause, step, windowsError] of cases) {
    await assert.rejects(windowsContainChildren(run)(4242), (error: Error) => {
      assert.ok(error instanceof ContainmentError, name);
      assert.equal(error.code, 'CHILD_CONTAINMENT_UNAVAILABLE', name);
      assert.equal(error.step, step, name);
      assert.equal(error.windowsError, windowsError, name);
      assert.match(error.message, cause, name);
      assert.doesNotMatch(error.message, /secret output/, name);
      return true;
    });
  }
  await windowsContainChildren(async () => 'contained\r\n')(4242);
});

/** An app stand-in: contains itself, starts a long-lived service, reports its PID, then waits. */
const containedApp = `
const { windowsContainChildren } = await import(${JSON.stringify(new URL('../src/platform.ts', import.meta.url).href)});
const { spawn } = await import('node:child_process');
await windowsContainChildren()();
const service = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore' });
console.log(String(service.pid));
setInterval(() => {}, 60000);
`;

test(
  'a service started after containment ends when the Windows app is killed',
  { skip: process.platform !== 'win32' && 'needs Windows', timeout: 120_000 },
  async (t) => {
    const app = spawn(process.execPath, ['--input-type=module', '-e', containedApp], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    t.after(() => app.kill('SIGKILL'));
    assert.ok(app.stdout);
    const [line] = (await once(createInterface({ input: app.stdout }), 'line')) as [string];
    const service = Number(line);
    assert.ok(Number.isSafeInteger(service) && service > 0, line);
    t.after(() => {
      try {
        process.kill(service, 'SIGKILL');
      } catch {
        // Already ended, as the test requires.
      }
    });

    // TerminateProcess, as when the app crashes: nothing in the app gets to clean up.
    app.kill('SIGKILL');
    await once(app, 'exit');
    const deadline = Date.now() + 10_000;
    let alive = true;
    while (alive && Date.now() < deadline) {
      try {
        process.kill(service, 0);
        await delay(100);
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, 'the service outlived the app');
  },
);
