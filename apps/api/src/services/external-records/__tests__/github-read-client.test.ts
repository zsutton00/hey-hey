import { execFileSync } from 'node:child_process';

// @octokit/rest is ESM-only and Jest maps it to a stub, so the shipped factory runs in a real
// Node process. That process stubs only the transport (global fetch) and records every write
// to console and the Nest logger.
const CHILD_SCRIPT = `
const calls = [];
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  console[level] = (...args) => calls.push({ sink: 'console.' + level, args });
}
const { Logger } = require('@nestjs/common');
for (const level of ['log', 'warn', 'error', 'debug', 'verbose']) {
  Logger.prototype[level] = (...args) => calls.push({ sink: 'logger.' + level, args });
  Logger[level] = (...args) => calls.push({ sink: 'Logger.' + level, args });
}
const failure = JSON.parse(process.env.TRANSPORT_FAILURE);
globalThis.fetch = async () =>
  failure.reject
    ? Promise.reject(new Error(failure.message))
    : new Response(JSON.stringify({ message: failure.message }), {
        status: 500,
        headers: { 'content-type': 'application/json', 'x-github-request-id': failure.requestId },
      });
const { defaultGitHubPullRequestReadClientFactory } = require(process.cwd() + '/src/services/external-records/github-read-client');
defaultGitHubPullRequestReadClientFactory('token-value').rest.pulls
  .get({ owner: 'acme', repo: 'widgets', pull_number: 7 })
  .then(() => ({ rejected: false }), (e) => ({ rejected: true, status: e.status }))
  .then((outcome) => process.stdout.write(JSON.stringify({ outcome, calls })));
`;

function runShippedClient(failure: {
  reject: boolean;
  message: string;
  requestId: string;
}) {
  const stdout = execFileSync(
    process.execPath,
    ['-r', 'ts-node/register/transpile-only', '-e', CHILD_SCRIPT],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, TRANSPORT_FAILURE: JSON.stringify(failure) },
    },
  );

  return JSON.parse(stdout) as {
    outcome: { rejected: boolean; status?: number };
    calls: unknown[];
  };
}

describe('shipped GitHub read client', () => {
  const sentinel = 'SENTINEL-gh-request-id-4c9a';

  it('writes nothing to console or the Nest logger when the provider answers with an error', () => {
    const { outcome, calls } = runShippedClient({
      reject: false,
      message: sentinel,
      requestId: sentinel,
    });

    expect(outcome).toEqual({ rejected: true, status: 500 });
    expect(calls).toEqual([]);
  });

  it('writes nothing to console or the Nest logger when the transport itself fails', () => {
    const { outcome, calls } = runShippedClient({
      reject: true,
      message: sentinel,
      requestId: sentinel,
    });

    expect(outcome.rejected).toBe(true);
    expect(JSON.stringify(calls)).not.toContain(sentinel);
    expect(calls).toEqual([]);
  });
});
