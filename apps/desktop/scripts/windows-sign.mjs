import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function signTool(args) {
  const tool = process.env.HEYHEY_WINDOWS_SIGNTOOL;
  if (!tool) {
    throw new Error('Set HEYHEY_WINDOWS_SIGNTOOL to the Windows SDK SignTool executable.');
  }
  execFileSync(tool, args, { stdio: 'inherit' });
}

// A GitHub OIDC token is short-lived, and a release build signs for longer than one token lasts.
// Each SignTool run gets a fresh token, which the Artifact Signing dlib exchanges for Azure access.
async function refreshFederatedToken() {
  const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const tokenFile = process.env.AZURE_FEDERATED_TOKEN_FILE;
  if (!requestUrl || !requestToken || !tokenFile) {
    return;
  }

  const url = new URL(requestUrl);
  url.searchParams.set('audience', 'api://AzureADTokenExchange');
  const response = await fetch(url, { headers: { Authorization: `bearer ${requestToken}` } });
  if (!response.ok) {
    throw new Error(
      `OIDC_TOKEN_REQUEST_FAILED: GitHub returned HTTP ${response.status} for the Azure federated token`,
    );
  }

  const { value } = await response.json();
  if (!value) {
    throw new Error('OIDC_TOKEN_REQUEST_FAILED: GitHub returned no token value');
  }
  await writeFile(tokenFile, value, { mode: 0o600 });
}

// Artifact Signing when its dlib is configured; otherwise a certificate in the user's store,
// which only the self-signed test build uses.
async function signerArguments() {
  const dlib = process.env.HEYHEY_WINDOWS_SIGNING_DLIB;
  if (dlib) {
    const metadata = process.env.HEYHEY_WINDOWS_SIGNING_METADATA;
    if (!metadata) {
      throw new Error('Set HEYHEY_WINDOWS_SIGNING_METADATA to the Artifact Signing metadata file.');
    }
    await refreshFederatedToken();
    return ['/dlib', dlib, '/dmdf', metadata];
  }

  const thumbprint = process.env.HEYHEY_WINDOWS_CERT_THUMBPRINT;
  if (!/^[a-f0-9]{40}$/i.test(thumbprint ?? '')) {
    throw new Error(
      'Configure Artifact Signing (HEYHEY_WINDOWS_SIGNING_DLIB) or a test certificate thumbprint (HEYHEY_WINDOWS_CERT_THUMBPRINT).',
    );
  }
  return ['/sha1', thumbprint];
}

export async function signWindows(files) {
  const timestamp = process.env.HEYHEY_WINDOWS_TIMESTAMP_URL;
  if (!timestamp) {
    throw new Error('Configure the RFC 3161 timestamp URL in HEYHEY_WINDOWS_TIMESTAMP_URL.');
  }

  const signer = await signerArguments();
  signTool(['sign', ...signer, '/fd', 'SHA256', '/tr', timestamp, '/td', 'SHA256', ...files]);
}

// NSIS calls this after writing the embedded uninstaller and before sealing the installer.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await signWindows(process.argv.slice(2));
}
