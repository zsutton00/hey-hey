import fs from 'node:fs/promises';
import path from 'node:path';

export const isWithinRoot = (candidatePath: string, rootPath: string): boolean => {
  const relative = path.relative(rootPath, candidatePath);
  return relative.length === 0 || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

export const dedupe = (paths: readonly string[]): string[] => Array.from(new Set(paths));

/** The real location a path names or would name once created, following every link on the way. */
export const canonicalizePotentialPath = async (
  inputPath: string,
  visitedLinks: ReadonlySet<string> = new Set(),
): Promise<string> => {
  try {
    return await fs.realpath(inputPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  try {
    const stat = await fs.lstat(inputPath);
    if (stat.isSymbolicLink()) {
      if (visitedLinks.has(inputPath)) {
        throw new Error(`Symbolic-link cycle while resolving write target ${inputPath}.`);
      }
      const linkTarget = await fs.readlink(inputPath);
      const absoluteTarget = path.resolve(path.dirname(inputPath), linkTarget);
      return canonicalizePotentialPath(absoluteTarget, new Set([...visitedLinks, inputPath]));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  const parent = path.dirname(inputPath);
  if (parent === inputPath) {
    return inputPath;
  }
  const canonicalParent = await canonicalizePotentialPath(parent, visitedLinks);
  return path.join(canonicalParent, path.basename(inputPath));
};
