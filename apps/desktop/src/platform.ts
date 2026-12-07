import { execFile, execFileSync } from 'node:child_process';
import { homedir, tmpdir, userInfo } from 'node:os';
import { delimiter, isAbsolute, join, win32 } from 'node:path';

/**
 * The desktop platform boundary. Everything that differs between the Mac and Windows apps is
 * decided here; the supervisor, startup view, splash, quit checkpoint, Connection Target and
 * workspace bridge stay shared and ask this boundary instead of checking the operating system.
 *
 * Release packaging is per platform too: scripts/release.mjs builds the signed Mac app and
 * scripts/release-windows.mjs the signed Windows installer. Both read one release channel shape
 * (release-channel.ts).
 */
export interface DesktopPlatform {
  /** The runtime manifest's platform; the app accepts only a runtime staged for it. */
  readonly id: 'darwin-arm64' | 'win32-x64';
  /** The per-user data folder, kept apart from the `heyhey` CLI's own data. */
  defaultProfileDirectory(environment?: NodeJS.ProcessEnv): string;
  /** A runtime executable's path relative to the runtime directory. */
  executable(relative: string): string;
  /** The fixed environment native services run with: system locations only, nothing inherited. */
  serviceEnvironment(environment?: NodeJS.ProcessEnv): Record<string, string>;
  /** The Agent Bridge runs people's provider CLIs, so it also gets their usual install folders. */
  bridgeEnvironment(environment?: NodeJS.ProcessEnv): Record<string, string>;
  /**
   * `direct`: the supervisor runs `postgres` as its own child. `pg_ctl`: postgres.exe refuses to
   * run with administrator rights, so `pg_ctl start` drops them and starts the server detached.
   */
  readonly postgresLaunch: 'direct' | 'pg_ctl';
  /**
   * A live process's start time, after proving it carries the launch marker where the platform
   * can read it. Undefined when the process has ended. Rejects when identity cannot be read, so
   * a failed or timed-out lookup never counts as the same process.
   */
  processStart(pid: number, marker: string | undefined): Promise<string | undefined>;
  /** How a recorded process is checked and signalled; see ProcessIdentity. */
  readonly identity: ProcessIdentity;
  /** The longest one identity lookup can take, for budgeting the stops that need one. */
  readonly identityLookupMs: number;
  /**
   * Ties every process the app starts from now on to the app's own lifetime, so none outlives a
   * crash. Called before the first long-lived service starts. Rejects with the specific cause when
   * containment could not be set up; the Mac has no such mechanism and recovers leftovers instead.
   */
  containChildren(pid?: number): Promise<void>;
  /** How the passkey authenticator is provided to the workspace window. */
  readonly passkeys: 'touch-id' | 'windows-hello';
  /**
   * `squirrel-mac`: Electron's updater replaces the app bundle from the feed's update archive.
   * `windows-installer`: the app verifies the feed's signed installer and runs it in update mode.
   */
  readonly updater: 'squirrel-mac' | 'windows-installer';
  /** The Mac startup window draws its own title area; Windows keeps its frame and controls. */
  readonly hiddenTitleBar: boolean;
  /** Where the person reopens the app from, for messages that ask them to. */
  readonly reopenFrom: string;
  /** Why the bridge's protected credential storage could not be used. */
  credentialStorageFailure(kind: 'locked' | 'denied' | 'unavailable'): string;
}

/**
 * How a process recorded by PID is confirmed and ended.
 *
 * `synchronous` (the Mac): the start time is read with synchronous `ps`, so a caller can check it
 * and signal in one synchronous call. macOS offers no process handle to end instead.
 *
 * `handle` (Windows): one helper call opens the process, compares its exact creation time and
 * terminates that same process object, so the check and the kill cannot reach different processes.
 */
export type ProcessIdentity =
  | {
      kind: 'synchronous';
      readNow: (pid: number, marker: string | undefined) => string | undefined;
    }
  | {
      kind: 'handle';
      /** Resolves true once ended, false if it had already ended; rejects on mismatch or error. */
      terminateIfSame: (pid: number, startedAt: string) => Promise<boolean>;
    };

/** The environment variable carrying each child's launch marker. */
export const NATIVE_CHILD_MARKER = 'HEYHEY_NATIVE_CHILD';

/** Bounds each of the two `ps` reads in a Mac identity lookup. */
const MAC_PS_TIMEOUT_MS = 2_000;

/** Reads `ps` synchronously, so an ownership check and its signal can share one synchronous call. */
function macProcessStartNow(pid: number, marker: string | undefined): string | undefined {
  const identity = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'state=', '-o', 'lstart='], {
    encoding: 'utf8',
    env: { LC_ALL: 'C' },
    timeout: MAC_PS_TIMEOUT_MS,
  }).trim();

  if (identity.startsWith('Z')) {
    return undefined;
  }

  if (!marker) {
    throw new Error('The saved record has no launch marker.');
  }

  let command: string;
  try {
    command = execFileSync('/bin/ps', ['eww', '-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: MAC_PS_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    }).trimEnd();
  } catch (error) {
    // execFileSync's error can include the captured environment.
    const code = error instanceof Error && 'code' in error ? error.code : 'PS_FAILED';
    throw new Error(`Could not read the process launch marker (${String(code)}).`);
  }
  // Read only the marker from the output. The remaining environment can contain secrets.
  const token = ` ${NATIVE_CHILD_MARKER}=${marker}`;
  const offset = command.lastIndexOf(token);
  if (offset < 0 || !/^(?:\s|$)/.test(command.slice(offset + token.length))) {
    throw new Error('The live process does not have the recorded launch marker.');
  }
  return identity.replace(/^\S+\s+/, '');
}

/** Runs Windows PowerShell with the given arguments and resolves with its standard output. */
export type PowerShellRunner = (args: readonly string[], timeoutMs: number) => Promise<string>;

/** Bounds each identity lookup; PowerShell normally answers in well under a second. */
export const WINDOWS_IDENTITY_TIMEOUT_MS = 10_000;

export const runPowerShell: PowerShellRunner = (args, timeoutMs) => {
  const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';
  const powershell = win32.join(
    systemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  return new Promise((resolve, reject) => {
    execFile(
      powershell,
      [...args],
      { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
};

/** Keeps only the failure's code: the error text of a failed launch can carry its output. */
export function powerShellFailureCode(error: unknown): string {
  const killed = error instanceof Error && 'killed' in error && error.killed === true;
  return killed
    ? 'TIMEOUT'
    : error instanceof Error && 'code' in error
      ? String(error.code)
      : 'POWERSHELL_FAILED';
}

function identityFailure(error: unknown): Error {
  return new Error(
    `Windows did not report the process start time (${powerShellFailureCode(error)}).`,
  );
}

/**
 * Windows cannot read another process's environment, so the marker is not checked there. The
 * process creation time, read to 100 ns, together with the PID identifies exactly one process.
 * The lookup runs asynchronously so the main process keeps drawing the startup window meanwhile.
 */
export function windowsProcessStart(
  run: PowerShellRunner = runPowerShell,
): (pid: number) => Promise<string | undefined> {
  return async (pid) => {
    let output: string;
    try {
      output = (
        await run(
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `$p = Get-Process -Id ${String(pid)} -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToFileTimeUtc() } else { 'absent' }`,
          ],
          WINDOWS_IDENTITY_TIMEOUT_MS,
        )
      ).trim();
    } catch (error) {
      throw identityFailure(error);
    }
    if (output === 'absent') {
      return undefined;
    }
    if (!/^\d{1,20}$/.test(output)) {
      throw new Error('Windows did not report the process start time (UNREADABLE).');
    }
    return output;
  };
}

/** Bounds the check-and-terminate helper, which starts one PowerShell like an identity lookup. */
export const WINDOWS_TERMINATE_TIMEOUT_MS = WINDOWS_IDENTITY_TIMEOUT_MS;

/**
 * Ends a process left by an earlier run, only if it is still the recorded one, all in one helper
 * call: it opens the process once (taking its handle), compares that process's exact creation time
 * with the record and terminates the same object. A PID reused at any point fails the comparison,
 * so nothing is killed. A mismatch, an error or a timeout rejects; the caller never kills by PID.
 */
export function windowsTerminateIfSame(
  run: PowerShellRunner = runPowerShell,
): (pid: number, startedAt: string) => Promise<boolean> {
  return async (pid, startedAt) => {
    if (!/^\d{1,20}$/.test(startedAt)) {
      throw new Error('The recorded start time is not a Windows creation time (UNREADABLE).');
    }
    const script = [
      `$p = Get-Process -Id ${String(pid)} -ErrorAction SilentlyContinue`,
      "if (-not $p) { 'absent' } else { try {",
      // Taking the handle first makes the comparison and Kill() use this one process object.
      '$null = $p.Handle',
      `if ([string]$p.StartTime.ToFileTimeUtc() -ne '${startedAt}') { 'mismatch' }`,
      "else { $p.Kill(); 'killed' }",
      "} catch { 'failed ' + $_.Exception.HResult } }",
    ].join('; ');
    let output: string;
    try {
      output = (
        await run(
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
          WINDOWS_TERMINATE_TIMEOUT_MS,
        )
      ).trim();
    } catch (error) {
      throw new Error(`Windows could not check the process (${powerShellFailureCode(error)}).`);
    }
    if (output === 'killed') {
      return true;
    }
    if (output === 'absent') {
      return false;
    }
    if (output === 'mismatch') {
      throw new Error('The live process started at a different time.');
    }
    const failed = /^failed (-?\d+)$/.exec(output)?.[1];
    throw new Error(`Windows could not end the process (${failed ?? 'UNREADABLE'}).`);
  };
}

/**
 * Creates a kill-on-close Job Object and places the given process (the app) in it. Processes start
 * in their creator's job, so every service and tool the app launches afterwards is contained from
 * creation, along with their own children (PostgreSQL's backends, provider CLIs run by the
 * bridge). Only the app holds the job handle: PowerShell duplicates it into the app before the
 * assignment and then exits, so the job closes, and Windows ends what is left, when the app ends.
 * Breakaway stays allowed for processes that explicitly ask for it, as Chromium's sandboxed helpers
 * may; the app's own services never do.
 */
const WINDOWS_CONTAINMENT_SOURCE = `
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class HeyHeyJob {
  [StructLayout(LayoutKind.Sequential)]
  struct BasicLimits {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct IoCounters {
    public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
    public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct ExtendedLimits {
    public BasicLimits Basic;
    public IoCounters Io;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }

  const int ExtendedLimitInformation = 9;
  const uint KillOnJobClose = 0x2000;
  const uint BreakawayOk = 0x800;
  const uint ProcessTerminate = 0x1;
  const uint ProcessDupHandle = 0x40;
  const uint ProcessSetQuota = 0x100;
  const uint DuplicateSameAccess = 0x2;

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits info, uint length);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess, out IntPtr target, uint access, bool inherit, uint options);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")]
  static extern IntPtr GetCurrentProcess();

  static Exception Failure(string step) {
    return new Exception(step + ":" + Marshal.GetLastWin32Error());
  }

  public static void Contain(uint pid) {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) { throw Failure("CREATE_JOB"); }
    ExtendedLimits limits = new ExtendedLimits();
    limits.Basic.LimitFlags = KillOnJobClose | BreakawayOk;
    if (!SetInformationJobObject(job, ExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits)))) {
      throw Failure("SET_LIMITS");
    }
    IntPtr app = OpenProcess(ProcessTerminate | ProcessDupHandle | ProcessSetQuota, false, pid);
    if (app == IntPtr.Zero) { throw Failure("OPEN_APP"); }
    IntPtr held;
    // The app holds the job before it joins, so this script exiting can never close the job on it.
    if (!DuplicateHandle(GetCurrentProcess(), job, app, out held, 0, false, DuplicateSameAccess)) {
      throw Failure("SHARE_JOB");
    }
    if (!AssignProcessToJobObject(job, app)) { throw Failure("ASSIGN_APP"); }
  }
}
`;

/** Bounds containment setup; compiling the helper normally takes a second or two. */
export const WINDOWS_CONTAINMENT_TIMEOUT_MS = 30_000;

/** Where containment setup failed: a Win32 call in the helper, or PowerShell itself. */
export const CONTAINMENT_STEPS = [
  'CREATE_JOB',
  'SET_LIMITS',
  'OPEN_APP',
  'SHARE_JOB',
  'ASSIGN_APP',
  /** The helper could not be compiled or run (policy, missing .NET); the error is its HRESULT. */
  'POWERSHELL',
  /** PowerShell itself could not be started or failed; the error is its exit code, if any. */
  'LAUNCH',
  'TIMEOUT',
  'UNREADABLE',
] as const;
export type ContainmentStep = (typeof CONTAINMENT_STEPS)[number];

function isContainmentStep(value: string): value is ContainmentStep {
  return (CONTAINMENT_STEPS as readonly string[]).includes(value);
}

/** Why containment failed: the failed step and its Windows error code, never PowerShell output. */
export class ContainmentError extends Error {
  readonly code = 'CHILD_CONTAINMENT_UNAVAILABLE';
  readonly step: ContainmentStep;
  readonly windowsError: number | undefined;

  constructor(step: ContainmentStep, windowsError?: number) {
    const detail = windowsError === undefined ? step : `${step}:${String(windowsError)}`;
    super(`Windows could not contain the app's processes (${detail}).`);
    this.step = step;
    this.windowsError = windowsError;
  }
}

function launchFailure(error: unknown): ContainmentError {
  const code = powerShellFailureCode(error);
  if (code === 'TIMEOUT') {
    return new ContainmentError('TIMEOUT');
  }
  const exitCode = Number(code);
  return new ContainmentError('LAUNCH', Number.isSafeInteger(exitCode) ? exitCode : undefined);
}

export function windowsContainChildren(
  run: PowerShellRunner = runPowerShell,
): (pid?: number) => Promise<void> {
  return async (pid = process.pid) => {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      `  Add-Type -TypeDefinition @'\n${WINDOWS_CONTAINMENT_SOURCE}\n'@`,
      `  [HeyHeyJob]::Contain(${String(pid)})`,
      "  'contained'",
      '} catch {',
      '  $inner = $_.Exception; while ($inner.InnerException) { $inner = $inner.InnerException }',
      // A failed step reports STEP:win32error; anything else (compiling, policy) only its HRESULT.
      "  if ($inner.Message -match '^[A-Z_]+:\\d+$') { 'failed ' + $inner.Message }",
      "  else { 'failed POWERSHELL:' + $inner.HResult }",
      '}',
    ].join('\n');
    let output: string;
    try {
      output = (
        await run(
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-EncodedCommand',
            Buffer.from(script, 'utf16le').toString('base64'),
          ],
          WINDOWS_CONTAINMENT_TIMEOUT_MS,
        )
      ).trim();
    } catch (error) {
      throw launchFailure(error);
    }
    if (output === 'contained') {
      return;
    }
    const failed = /^failed ([A-Z_]+):(-?\d+)$/.exec(output);
    const step = failed?.[1];
    if (failed === null || step === undefined || !isContainmentStep(step)) {
      throw new ContainmentError('UNREADABLE');
    }
    throw new ContainmentError(step, Number(failed[2]));
  };
}

/**
 * Starts a program outside the app's kill-on-close job, so it keeps running after the app exits.
 * The job allows breakaway only for a process created with CREATE_BREAKAWAY_FROM_JOB, which Node's
 * own `spawn` never sets. Used for the update installer, which must outlive the app it replaces.
 */
const WINDOWS_BREAKAWAY_SOURCE = `
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class HeyHeyBreakaway {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb;
    public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2;
    public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInformation {
    public IntPtr hProcess, hThread;
    public int dwProcessId, dwThreadId;
  }

  const uint CreateBreakawayFromJob = 0x01000000;

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string application, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInformation info);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);

  public static int Start(string application, string commandLine, string directory) {
    StartupInfo startup = new StartupInfo();
    startup.cb = Marshal.SizeOf(typeof(StartupInfo));
    ProcessInformation info;
    if (!CreateProcessW(application, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, false, CreateBreakawayFromJob, IntPtr.Zero, directory, ref startup, out info)) {
      throw new Exception("CREATE_PROCESS:" + Marshal.GetLastWin32Error());
    }
    CloseHandle(info.hThread);
    CloseHandle(info.hProcess);
    return info.dwProcessId;
  }
}
`;

/** A PowerShell single-quoted string, which expands nothing. */
export function powerShellLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Quotes one argument for a Windows command line; the arguments used here never end in `\`. */
function windowsArgument(value: string): string {
  return /[\s"]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}

/** Resolves with the started process's ID; rejects with the failed Win32 step and error code. */
export function windowsStartOutsideJob(
  run: PowerShellRunner = runPowerShell,
): (executable: string, args: readonly string[]) => Promise<number> {
  return async (executable, args) => {
    const commandLine = [executable, ...args].map(windowsArgument).join(' ');
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      `  Add-Type -TypeDefinition @'\n${WINDOWS_BREAKAWAY_SOURCE}\n'@`,
      `  'started ' + [HeyHeyBreakaway]::Start(${powerShellLiteral(executable)}, ${powerShellLiteral(commandLine)}, ${powerShellLiteral(win32.dirname(executable))})`,
      '} catch {',
      '  $inner = $_.Exception; while ($inner.InnerException) { $inner = $inner.InnerException }',
      "  if ($inner.Message -match '^[A-Z_]+:\\d+$') { 'failed ' + $inner.Message }",
      "  else { 'failed POWERSHELL:' + $inner.HResult }",
      '}',
    ].join('\n');
    let output: string;
    try {
      output = (
        await run(
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-EncodedCommand',
            Buffer.from(script, 'utf16le').toString('base64'),
          ],
          WINDOWS_CONTAINMENT_TIMEOUT_MS,
        )
      ).trim();
    } catch (error) {
      throw Object.assign(new Error('Windows could not start the update installer.'), {
        code: 'UPDATE_INSTALLER_NOT_STARTED',
        step: powerShellFailureCode(error),
      });
    }
    const started = /^started (\d+)$/.exec(output)?.[1];
    if (started !== undefined) {
      return Number(started);
    }
    throw Object.assign(new Error('Windows could not start the update installer.'), {
      code: 'UPDATE_INSTALLER_NOT_STARTED',
      step: /^failed ([A-Z_]+:-?\d+)$/.exec(output)?.[1] ?? 'UNREADABLE',
    });
  };
}

/** Copies the named variables from the environment, matching names case-insensitively. */
function pick(environment: NodeJS.ProcessEnv, names: readonly string[]): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of names) {
    const key = Object.keys(environment).find((item) => item.toUpperCase() === name.toUpperCase());
    const value = key === undefined ? undefined : environment[key];
    if (value) {
      picked[name] = value;
    }
  }
  return picked;
}

function joinPath(entries: readonly string[], separator: string): string {
  return [...new Set(entries)].join(separator);
}

export const MAC_PLATFORM: DesktopPlatform = {
  id: 'darwin-arm64',
  // macOS volumes ignore case, so `HeyHey` would be the CLI's `heyhey` folder.
  defaultProfileDirectory: () =>
    join(homedir(), 'Library', 'Application Support', 'HeyHey Desktop'),
  executable: (relative) => relative,
  serviceEnvironment: () => ({
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: homedir(),
    TMPDIR: tmpdir(),
    LANG: 'C',
  }),
  bridgeEnvironment(environment = process.env) {
    // Finder's PATH omits common provider install locations.
    const inherited = (environment['PATH'] ?? '').split(delimiter).filter(isAbsolute);
    return {
      ...this.serviceEnvironment(environment),
      // Provider CLIs use the Mac account name when looking up their credentials.
      USER: userInfo().username,
      PATH: joinPath(
        [
          ...inherited,
          join(homedir(), '.local', 'bin'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          '/usr/bin',
          '/bin',
          '/usr/sbin',
          '/sbin',
        ],
        ':',
      ),
    };
  },
  postgresLaunch: 'direct',
  processStart: async (pid, marker) => macProcessStartNow(pid, marker),
  identity: { kind: 'synchronous', readNow: macProcessStartNow },
  identityLookupMs: 2 * MAC_PS_TIMEOUT_MS,
  // No equivalent exists; the next launch stops verified leftovers before starting anything.
  containChildren: async () => undefined,
  passkeys: 'touch-id',
  updater: 'squirrel-mac',
  hiddenTitleBar: true,
  reopenFrom: 'the Dock',
  credentialStorageFailure: (kind) =>
    kind === 'locked'
      ? 'Mac credential storage is locked.'
      : kind === 'denied'
        ? 'macOS denied Hey Hey access to its protected credentials.'
        : 'Hey Hey could not open or use protected credential storage on this computer.',
};

/** Variables Windows programs and their DLLs expect, plus the person's own folders. */
const WINDOWS_SYSTEM_VARIABLES = [
  'SystemRoot',
  'SystemDrive',
  'windir',
  'ComSpec',
  'PATHEXT',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'CommonProgramFiles',
  'USERNAME',
  'USERDOMAIN',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
] as const;

function windowsLocalAppData(environment: NodeJS.ProcessEnv): string {
  return (
    pick(environment, ['LOCALAPPDATA'])['LOCALAPPDATA'] ?? win32.join(homedir(), 'AppData', 'Local')
  );
}

export const WINDOWS_PLATFORM: DesktopPlatform = {
  id: 'win32-x64',
  // The CLI keeps its data in %APPDATA%\heyhey, so the app's local folder never meets it.
  defaultProfileDirectory: (environment = process.env) =>
    win32.join(windowsLocalAppData(environment), 'HeyHey'),
  executable: (relative) => `${relative}.exe`,
  serviceEnvironment(environment = process.env) {
    const system = pick(environment, WINDOWS_SYSTEM_VARIABLES);
    const systemRoot = system['SystemRoot'] ?? 'C:\\Windows';
    return {
      ...system,
      SystemRoot: systemRoot,
      TEMP: system['TEMP'] ?? tmpdir(),
      TMP: system['TMP'] ?? tmpdir(),
      PATH: joinPath(
        [
          win32.join(systemRoot, 'System32'),
          systemRoot,
          win32.join(systemRoot, 'System32', 'Wbem'),
        ],
        ';',
      ),
    };
  },
  bridgeEnvironment(environment = process.env) {
    const service = this.serviceEnvironment(environment);
    const inherited = (pick(environment, ['PATH'])['PATH'] ?? '')
      .split(';')
      .filter((entry) => win32.isAbsolute(entry));
    const profile = service['USERPROFILE'] ?? homedir();
    const roaming = service['APPDATA'] ?? win32.join(profile, 'AppData', 'Roaming');
    return {
      ...service,
      PATH: joinPath(
        [
          ...inherited,
          win32.join(roaming, 'npm'),
          win32.join(profile, '.local', 'bin'),
          ...(service['PATH'] ?? '').split(';'),
        ],
        ';',
      ),
    };
  },
  postgresLaunch: 'pg_ctl',
  processStart: windowsProcessStart(),
  identity: { kind: 'handle', terminateIfSame: windowsTerminateIfSame() },
  identityLookupMs: WINDOWS_IDENTITY_TIMEOUT_MS,
  containChildren: windowsContainChildren(),
  passkeys: 'windows-hello',
  updater: 'windows-installer',
  hiddenTitleBar: false,
  reopenFrom: 'the Start menu',
  credentialStorageFailure: (kind) =>
    kind === 'locked'
      ? 'Windows Credential Manager is locked.'
      : kind === 'denied'
        ? 'Windows denied Hey Hey access to its protected credentials.'
        : 'Hey Hey could not open or use Windows Credential Manager on this PC.',
};

/**
 * The running platform's implementation. Anything other than Windows takes the Mac one, whose
 * POSIX process handling also serves tests on other systems; the runtime manifest still refuses a
 * runtime staged for another platform (RUNTIME_PLATFORM_MISMATCH) before any service starts.
 */
export function desktopPlatform(platform: NodeJS.Platform = process.platform): DesktopPlatform {
  return platform === 'win32' ? WINDOWS_PLATFORM : MAC_PLATFORM;
}
