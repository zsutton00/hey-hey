import { GitHubOAuthService } from '../integrations/github-oauth.service';

describe('GitHubOAuthService', () => {
  let service: GitHubOAuthService;
  const originalFetch = global.fetch;

  beforeEach(() => {
    service = new GitHubOAuthService();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('exchanges OAuth code for tokens', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        expires_in: 3600,
        refresh_token_expires_in: 7200,
        scope: 'repo',
        token_type: 'bearer',
      }),
    } as Response);

    const result = await service.exchangeCodeForToken(
      'code-123',
      'http://api.test/callback',
      { clientId: 'app-client', clientSecret: 'app-secret' },
    );

    expect(result.accessToken).toBe('access-token');
    expect(result.refreshToken).toBe('refresh-token');
  });

  it('throws on failed token exchange', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        error: 'bad_verification_code',
        error_description: 'Invalid code',
      }),
    } as Response);

    await expect(
      service.exchangeCodeForToken('code-123', 'http://api.test/callback', {
        clientId: 'app-client',
        clientSecret: 'app-secret',
      }),
    ).rejects.toThrow('Invalid code');
  });
});
