/**
 * What the desktop shell connects its workspace window to. Only `local-bundled` is wired up: it
 * runs the native supervisor from this app's bundle. `remote` keeps the shape a later remote mode
 * needs, so it can be added without changing the shell.
 */
export type ConnectionTarget = { kind: 'local-bundled' } | { kind: 'remote'; origin: string };

export const LOCAL_BUNDLED: ConnectionTarget = { kind: 'local-bundled' };
