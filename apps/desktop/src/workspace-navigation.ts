export function workspaceNavigation(
  target: string,
  workspaceOrigin: string,
): 'workspace' | 'external' | 'deny' {
  const parsed = URL.parse(target);
  if (!parsed || parsed.username || parsed.password) {
    return 'deny';
  }
  if (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.origin === workspaceOrigin
  ) {
    return 'workspace';
  }
  return parsed.protocol === 'https:' ? 'external' : 'deny';
}
