import { join } from 'node:path';
import { localApplicationSignInInstruction } from '../auth/sign-in-instruction';
import { CliState } from '../credentials/cli-state';
import type { CredentialStore } from '../credentials/store';
import { LocalKeyPairStore } from './local-key-pair-store';

/** The installation owns local CLI state independently of hosted configuration. */
export class LocalCliState extends CliState {
  constructor(
    installationDirectory: string,
    readonly localKeyPairStore = new LocalKeyPairStore(),
    apiOrigin = 'http://localhost:3000',
    credentials?: CredentialStore,
    authorityDirectory?: string,
  ) {
    super(
      localKeyPairStore,
      join(installationDirectory, 'cli'),
      'heyhey:oauth:local-application',
      apiOrigin,
      credentials,
      authorityDirectory,
    );
  }

  override signInInstruction(): string {
    return localApplicationSignInInstruction('heyhey local stop', 'heyhey local');
  }
}
