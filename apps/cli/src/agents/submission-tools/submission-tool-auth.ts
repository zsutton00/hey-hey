import type { OAuthClient } from '../../auth/oauth-client';
import { accessTokenFailure } from '../../run/preparation-failure';

/** Resolves a fresh platform bearer token for submission-tool owners. */
export class SubmissionToolAuth {
  public constructor(
    private readonly oauthClient: OAuthClient,
    /** How a person signs this CLI in again. */
    public readonly signInInstruction: string,
  ) {}

  public async getAccessToken(): Promise<string> {
    const result = await this.oauthClient.getAccessToken({});
    if (!result.success) {
      throw accessTokenFailure(result, this.signInInstruction);
    }
    return result.data;
  }
}
