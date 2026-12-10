GitHub connections

GitHub App (what Connect uses)

- One GitHub App per environment. Every project returns through GET /api/v1/integrations/github/callback.
- POST .../projects/:projectId/integrations/github/app/setup-attempts records a one-use, 10 minute attempt (Redis) and returns the GitHub URL.
- The public callback writes nothing to a project. It exchanges the code and redirects to the project with a new attempt ID that only the returning browser receives.
- GET .../setup-attempts/:attemptId/repositories and POST .../complete require the signed-in user and project to match the attempt. Only complete binds repositories, after re-checking them with GitHub.
- Config fields connectionKind, installationId, installationAccount, repositories, githubUser, pendingReason and setupUserId are server-written.
- Reads use installation tokens limited to the connection's repositories (GitHubCredentialService).
- Environment: GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET, GITHUB_APP_SLUG, API_BASE_URL, APP_BASE_URL.
