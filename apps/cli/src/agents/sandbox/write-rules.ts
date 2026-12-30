import path from 'node:path';
import { canonicalizePotentialPath, dedupe, isWithinRoot } from './canonical-path';
import {
  systemTempFolders,
  toolCacheFolders,
  worktreeGitPaths,
  type ExtraWritablePath,
} from './extra-writable-paths';
import type { SandboxedProvider } from './rollout';

/**
 * What one session may write, on every system and for every provider. Each system only translates
 * these rules into its own mechanism. Later fields win over earlier ones.
 */
export interface SandboxWriteRules {
  readonly serviceRoots: readonly string[];
  readonly extraWritable: readonly ExtraWritablePath[];
  /** Read-only sessions cannot write their Services, even one inside a temp folder. */
  readonly readOnly: boolean;
  /** Nothing in these folders may change. */
  readonly protectedFolders: readonly string[];
  /** Files that may not be changed, created or replaced, in any letter case. */
  readonly protectedFiles: readonly string[];
  /** Folders holding protected files. They must exist, and may not be moved or replaced. */
  readonly settingsFolders: readonly string[];
  /** Writable folders that may not be moved, or a prepared copy could take their place. */
  readonly pinnedFolders: readonly string[];
}

export interface SandboxWriteRulesInput {
  readonly provider: SandboxedProvider;
  readonly serviceRoots: readonly string[];
  readonly readOnly: boolean;
  /** Coding evaluations may write only their bound workspace, never its source repository. */
  readonly evaluationWorkspace: boolean;
  /** The provider's own private folders, when its whole process runs in the sandbox. */
  readonly providerFolders: readonly string[];
  readonly readOnlyDirectories: readonly string[];
  /** Holds the rules and the launcher, which run or are read outside the sandbox. */
  readonly controlDirectory: string;
  /** Test seam: real temp folders contain every test fixture. */
  readonly tempFolders?: readonly string[] | undefined;
}

/**
 * Project files that make a provider run programs outside the sandbox. Only providers whose own
 * process stays outside need them protected.
 */
const PROJECT_SETTINGS: Readonly<
  Partial<Record<SandboxedProvider, { folder: string; files: readonly string[] }>>
> = {
  claude: { folder: '.claude', files: ['settings.json', 'settings.local.json'] },
  codex: { folder: '.codex', files: ['config.toml', 'hooks.json'] },
};

export const protectedProjectFiles = (
  provider: SandboxedProvider,
  serviceRoots: readonly string[],
): string[] => {
  const settings = PROJECT_SETTINGS[provider];
  return settings
    ? serviceRoots.flatMap((root) =>
        settings.files.map((name) => path.join(root, settings.folder, name)),
      )
    : [];
};

/** Every folder above `target` that a command could otherwise move, taking `target` with it. */
const movableFoldersAbove = (target: string, writableRoots: readonly string[]): string[] => {
  const folders: string[] = [];
  for (
    let folder = path.dirname(target);
    writableRoots.some((root) => folder !== root && isWithinRoot(folder, root));
    folder = path.dirname(folder)
  ) {
    folders.push(folder);
  }
  return folders;
};

export const createSandboxWriteRules = async (
  input: SandboxWriteRulesInput,
): Promise<SandboxWriteRules> => {
  const { provider, readOnly } = input;
  const serviceRoots = dedupe(await Promise.all(input.serviceRoots.map(canonicalPath)));
  const gitData =
    readOnly || input.evaluationWorkspace
      ? []
      : (await Promise.all(serviceRoots.map(worktreeGitPaths))).flat();
  const extraWritable = await Promise.all(
    [
      ...(input.tempFolders ?? systemTempFolders()).map((folder) => ({
        path: folder,
        reason: 'the system temp folder',
      })),
      ...toolCacheFolders(),
      ...gitData,
      ...input.providerFolders.map((folder) => ({
        path: folder,
        reason: "the provider's own data for this session",
      })),
    ].map(async (entry) => ({ ...entry, path: await canonicalPath(entry.path) })),
  );

  const controlDirectory = await canonicalPath(input.controlDirectory);
  const writableRoots = [
    ...extraWritable.map((entry) => entry.path),
    ...(readOnly ? [] : serviceRoots),
  ];
  const exposedBy = writableRoots.find((root) => isWithinRoot(controlDirectory, root));
  if (exposedBy) {
    throw new Error(
      `Hey Hey's sandbox files in ${controlDirectory} would be writable, because the session may write ${exposedBy}.`,
    );
  }

  const protectedFiles = protectedProjectFiles(provider, serviceRoots);
  const settingsFolders = dedupe(protectedFiles.map((file) => path.dirname(file)));
  const protectedFolders = await Promise.all(input.readOnlyDirectories.map(canonicalPath));
  const pinned = [...serviceRoots, ...protectedFolders];
  return {
    serviceRoots,
    extraWritable,
    readOnly,
    protectedFolders,
    protectedFiles,
    settingsFolders,
    pinnedFolders: dedupe([
      ...pinned,
      ...pinned.flatMap((folder) => movableFoldersAbove(folder, writableRoots)),
    ]),
  };
};

const canonicalPath = (target: string): Promise<string> =>
  canonicalizePotentialPath(path.resolve(target));
