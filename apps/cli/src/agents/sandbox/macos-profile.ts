import type { SandboxWriteRules } from './write-rules';

const quote = (value: string): string => JSON.stringify(value);

/**
 * A pattern for this path in any letter case, because macOS treats those as the same file. A
 * character the pattern language cannot name safely matches anything, which only blocks more.
 */
const anyCase = (file: string): string =>
  [...file]
    .map((char) => {
      if (/[sS]/u.test(char)) {
        return '(s|S|\u017f)';
      }
      if (/[kK]/u.test(char)) {
        return '(k|K|\u212a)';
      }
      if (/[a-zA-Z]/u.test(char)) {
        return `[${char.toLowerCase()}${char.toUpperCase()}]`;
      }
      if (/[\w/ -]/u.test(char)) {
        return char;
      }
      return char === '.' ? '[.]' : '.*';
    })
    .join('');

const subpaths = (paths: readonly string[]): string =>
  paths.map((entry) => `(subpath ${quote(entry)})`).join(' ');

const denyExactly = (file: string): string => `(deny file-write* (regex #"^${anyCase(file)}$"))`;

/** Limits writes and nothing else. The last matching rule wins. */
export const macosSandboxProfile = (rules: SandboxWriteRules): string => {
  const services = subpaths(rules.serviceRoots);
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${subpaths(rules.extraWritable.map((entry) => entry.path))})`,
    `(${rules.readOnly ? 'deny' : 'allow'} file-write* ${services})`,
    ...rules.pinnedFolders.map((folder) => `(deny file-write-unlink (literal ${quote(folder)}))`),
    ...rules.settingsFolders.map(denyExactly),
    ...rules.protectedFiles.map(denyExactly),
    ...rules.protectedFolders.map((folder) => `(deny file-write* (subpath ${quote(folder)}))`),
    '; Terminals and the standard device files.',
    '(allow file-write* (literal "/dev/null") (literal "/dev/ptmx")',
    '  (regex #"^/dev/(tty|fd/|stdout|stderr|dtracehelper)"))',
    '; ps runs as root, which macOS refuses inside a sandbox. It only reads.',
    '(allow process-exec* (with no-sandbox) (literal "/bin/ps"))',
    '; These would have a program outside the sandbox do the writing.',
    '(deny job-creation)',
    '(deny lsopen)',
    '(deny appleevent-send)',
    '; These change a file through a read-only handle.',
    '(deny system-fcntl (fcntl-command 80 110))',
    '',
  ].join('\n');
};
