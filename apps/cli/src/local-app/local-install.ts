/**
 * Whether this bridge serves a local Hey Hey, which differs from the hosted app in a few
 * limits. Its launchers mark the process with the same variable its API reads.
 */
export const LOCAL_APPLICATION_VARIABLE = 'HEYHEY_LOCAL_APPLICATION';

export const isLocalInstall = (): boolean => process.env[LOCAL_APPLICATION_VARIABLE] === 'true';
