import fs from 'node:fs/promises';
import path from 'node:path';
import { isWithinRoot } from './canonical-path';
import type { SandboxWriteRules } from './write-rules';

const exists = (target: string): Promise<boolean> =>
  fs.access(target).then(
    () => true,
    () => false,
  );

/** Sockets through which a command could ask a program outside the sandbox to run something. */
const serviceManagerMasks = async (): Promise<string[]> => {
  const runtime = process.env['XDG_RUNTIME_DIR'] ?? `/run/user/${String(process.getuid?.() ?? 0)}`;
  const bus = path.join(runtime, 'bus');
  const systemd = path.join(runtime, 'systemd');
  return [
    ...((await exists(bus)) ? ['--ro-bind', '/dev/null', bus] : []),
    ...((await exists(systemd)) ? ['--tmpfs', systemd] : []),
  ];
};

const bind = (kind: '--bind' | '--ro-bind', target: string): string[] => [kind, target, target];

/**
 * Bubblewrap arguments for the rules: everything is mounted read-only, then the writable places
 * on top, then what stays protected. Later mounts cover earlier ones, and nothing that is itself
 * a mount can be moved or replaced. The protected files must already exist.
 *
 * Git's `packed-refs` files stay read-only here. Git replaces that file by renaming, which needs
 * the main `.git` folder itself to be writable, and a new `commondir` or `config.worktree` in it
 * would redirect the main checkout's Git configuration.
 */
export const linuxBubblewrapArguments = async (rules: SandboxWriteRules): Promise<string[]> => {
  const writable: string[] = [];
  for (const { path: target } of rules.extraWritable) {
    if (path.basename(target).startsWith('packed-refs')) {
      continue;
    }
    // A mount needs its folder to exist; the tool would otherwise have created it itself.
    await fs.mkdir(target, { recursive: true });
    writable.push(target);
  }
  // A folder mounted after one inside it would cover that one again.
  writable.sort((left, right) => left.length - right.length);

  const pinnedParents = rules.pinnedFolders.filter(
    (folder) => !rules.serviceRoots.includes(folder) && !rules.protectedFolders.includes(folder),
  );
  pinnedParents.sort((left, right) => left.length - right.length);
  const services = rules.serviceRoots.filter(
    (root) => !rules.serviceRoots.some((other) => other !== root && isWithinRoot(root, other)),
  );

  return [
    '--die-with-parent',
    // Keeps commands from reaching outside files through another process's /proc/<pid>/root.
    '--unshare-user',
    ...bind('--ro-bind', '/'),
    ...['--dev-bind', '/dev', '/dev'],
    ...bind('--bind', '/proc'),
    ...writable.flatMap((target) => bind('--bind', target)),
    ...pinnedParents.flatMap((folder) => bind('--bind', folder)),
    ...services.flatMap((root) => bind(rules.readOnly ? '--ro-bind' : '--bind', root)),
    ...(rules.readOnly ? [] : rules.settingsFolders.flatMap((folder) => bind('--bind', folder))),
    ...(rules.readOnly ? [] : rules.protectedFiles.flatMap((file) => bind('--ro-bind', file))),
    ...rules.protectedFolders.flatMap((folder) => bind('--ro-bind', folder)),
    ...(await serviceManagerMasks()),
  ];
};
