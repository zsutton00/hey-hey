import { createHash } from 'node:crypto';
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

const MAX_NAME = 64;

function shortName(name) {
  const digest = createHash('sha256').update(name).digest('hex').slice(0, 12);
  return `${name.slice(0, MAX_NAME - digest.length - 1)}-${digest}`;
}

/**
 * Renames CommonJS modules with very long file names and points their relative requires at the
 * new names. Generated contract names would otherwise exceed the Windows path limit.
 */
export async function shortenModuleNames(root) {
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => join(resolve(entry.parentPath), entry.name));
  const renamed = new Map(
    files
      .filter((file) => basename(file, '.js').length > MAX_NAME)
      .map((file) => [file, join(dirname(file), `${shortName(basename(file, '.js'))}.js`)]),
  );

  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const updated = source.replace(/require\((["'])(\.{1,2}\/[^"']+)\1\)/g, (match, quote, id) => {
      const target = resolve(dirname(file), id.endsWith('.js') ? id : `${id}.js`);
      const replacement = renamed.get(target);
      if (!replacement) {
        return match;
      }
      const path = relative(dirname(file), replacement).split(sep).join('/');
      return `require(${quote}${path.startsWith('.') ? path : `./${path}`}${quote})`;
    });
    if (updated !== source) {
      await writeFile(file, updated);
    }
  }

  for (const [file, replacement] of renamed) {
    await rename(file, replacement);
  }
  return renamed.size;
}
