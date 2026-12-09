import { engines } from '../../package.json';

const majorAndMinor = (version: string): [number, number] => {
  const [major = 0, minor = 0] = version.split('.').map(Number);

  return [major, minor];
};

/**
 * What to tell someone whose Node release is older than the package requires, or
 * null when it is new enough. Short enough to fit one row of the terminal menu.
 */
export const unsupportedNodeWarning = (
  nodeVersion: string = process.versions.node,
): string | null => {
  const minimum = engines.node.replace('>=', '');
  const [requiredMajor, requiredMinor] = majorAndMinor(minimum);
  const [major, minor] = majorAndMinor(nodeVersion);
  if (major > requiredMajor || (major === requiredMajor && minor >= requiredMinor)) {
    return null;
  }

  return `Hey Hey needs Node ${minimum} or newer. You have ${nodeVersion}.`;
};
