// Touch ID passkeys for the workspace window, through Electron's own platform authenticator.
// Credentials are created in the Secure Enclave under the signed app's keychain access group and
// scoped to this app's Chromium profile, so the grant belongs to the app that showed the prompt.

/** The resource file a signed release writes with the keychain access group it was signed for. */
export const WEBAUTHN_ACCESS_GROUP_RESOURCE = 'webauthn-keychain-access-group';

/** Local Hey Hey's passkey identity. The app never answers for any other relying party. */
export const LOCAL_RP_ID = 'localhost';

const ACCESS_GROUP = /^[A-Z0-9]{10}\.dev\.heyhey\.desktop\.webauthn$/;

export type TouchIdConfiguration =
  | {
      kind: 'touch-id';
      options: { touchID: { keychainAccessGroup: string; promptReason: string } };
    }
  | { kind: 'unavailable'; cause: 'unsigned_build' | 'invalid_access_group' };

/**
 * Touch ID needs the keychain access group the release signed into the app. Development and
 * ad-hoc test builds have none, so their passkey requests are reported unavailable at once.
 */
export function touchIdConfiguration(accessGroup: string | null): TouchIdConfiguration {
  if (accessGroup === null) {
    return { kind: 'unavailable', cause: 'unsigned_build' };
  }
  if (!ACCESS_GROUP.test(accessGroup)) {
    return { kind: 'unavailable', cause: 'invalid_access_group' };
  }
  return {
    kind: 'touch-id',
    options: {
      touchID: { keychainAccessGroup: accessGroup, promptReason: 'approve Hey Hey on this Mac' },
    },
  };
}

export interface PasskeyAccount {
  credentialId: string;
  name?: string;
  displayName?: string;
}

export type AccountChoice =
  | { kind: 'select'; credentialId: string }
  | { kind: 'ask'; accounts: PasskeyAccount[] }
  | { kind: 'refuse'; cause: 'wrong_frame' | 'wrong_rp' | 'no_accounts' };

/**
 * Which discoverable passkey a sign-in uses. Only the workspace window's own page on the ready
 * origin may sign in, only for the local relying party; several passkeys ask the person.
 */
export function chooseAccount(
  request: { relyingPartyId: string; accounts: PasskeyAccount[]; frameOrigin: string | null },
  workspaceOrigin: string | null,
): AccountChoice {
  if (workspaceOrigin === null || request.frameOrigin !== workspaceOrigin) {
    return { kind: 'refuse', cause: 'wrong_frame' };
  }
  if (request.relyingPartyId !== LOCAL_RP_ID) {
    return { kind: 'refuse', cause: 'wrong_rp' };
  }
  const [only, ...others] = request.accounts;
  if (!only) {
    return { kind: 'refuse', cause: 'no_accounts' };
  }
  return others.length === 0
    ? { kind: 'select', credentialId: only.credentialId }
    : { kind: 'ask', accounts: request.accounts };
}

const STAGES = ['create', 'get'] as const;
const OUTCOMES = ['succeeded', 'cancelled', 'unavailable', 'timed_out', 'failed'] as const;

export interface PasskeyOutcome {
  stage: (typeof STAGES)[number];
  outcome: (typeof OUTCOMES)[number];
  cause: string;
}

const CAUSE = /^(none|[A-Za-z]{1,35}Error)$/;

/**
 * The workspace page reports each passkey ceremony as one fixed-shape console line. Only that
 * shape is persisted, so no renderer text, challenge, credential or page address reaches the log.
 */
export function passkeyOutcome(message: string): PasskeyOutcome | null {
  const [prefix, stageWord, outcomeWord, cause, ...rest] = message.split(' ');
  const stage = STAGES.find((value) => value === stageWord);
  const outcome = OUTCOMES.find((value) => value === outcomeWord);
  if (prefix !== '[desktop-passkey]' || !stage || !outcome || !cause || !CAUSE.test(cause)) {
    return null;
  }
  return rest.length === 0 ? { stage, outcome, cause } : null;
}
