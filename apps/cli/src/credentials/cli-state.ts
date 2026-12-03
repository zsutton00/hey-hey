import { join } from 'node:path';
import { KeyPairStore } from './keypair';
import { ControllerRegistryStore } from './controller-registry';
import { CredentialStore } from './store';
import { EncryptedCredentialFileStore } from './fallback';
import { OAuthClient } from '../auth/oauth-client';
import { signInInstruction } from '../auth/sign-in-instruction';
import { resolveActiveProfile, resolveEnvironmentHost } from '../session/paths';
import { ExecutionGrantStore } from '../server/controller-authorization/execution-grant-store';
import { AuthorizationReplayStore } from '../server/controller-authorization/authorization-replay-store';

/** Storage collaborators selected together by the command composition root. */
export class CliState {
  readonly credentials: CredentialStore;
  readonly oauthClient: OAuthClient;
  readonly controllerRegistryStore: ControllerRegistryStore;
  readonly executionGrantStore: ExecutionGrantStore;
  readonly authorizationReplayStore: AuthorizationReplayStore;

  constructor(
    readonly keyPairStore = new KeyPairStore(),
    readonly directory?: string,
    readonly credentialKey?: string,
    apiBaseUrl?: string,
    credentials?: CredentialStore,
    authorityDirectory = directory,
  ) {
    this.credentials =
      credentials ??
      (directory
        ? new CredentialStore(new EncryptedCredentialFileStore(join(directory, 'credentials')))
        : new CredentialStore());
    this.oauthClient = new OAuthClient({
      credentialStore: this.credentials,
      ...(apiBaseUrl ? { config: { baseUrl: apiBaseUrl } } : {}),
      ...(credentialKey ? { credentialKey } : {}),
    });
    this.controllerRegistryStore = new ControllerRegistryStore({
      keyPairStore,
      ...(authorityDirectory ? { directory: join(authorityDirectory, 'controllers') } : {}),
    });
    this.executionGrantStore = new ExecutionGrantStore({
      keyPairStore,
      ...(authorityDirectory ? { directory: join(authorityDirectory, 'authorization') } : {}),
    });
    this.authorizationReplayStore = new AuthorizationReplayStore({
      keyPairStore,
      ...(authorityDirectory ? { directory: join(authorityDirectory, 'authorization') } : {}),
    });
  }

  /** What a person does to sign this CLI in again. */
  signInInstruction(): string {
    return signInInstruction({
      profile: resolveActiveProfile(),
      environment: resolveEnvironmentHost(),
    });
  }
}
