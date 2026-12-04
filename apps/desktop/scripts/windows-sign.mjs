import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function signTool(args) {
  const tool = process.env.HEYHEY_WINDOWS_SIGNTOOL;
  if (!tool) {
    throw new Error('Set HEYHEY_WINDOWS_SIGNTOOL to the Windows SDK SignTool executable.');
  }
  execFileSync(tool, args, { stdio: 'inherit' });
}

export function signWindows(files) {
  const thumbprint = process.env.HEYHEY_WINDOWS_CERT_THUMBPRINT;
  const timestamp = process.env.HEYHEY_WINDOWS_TIMESTAMP_URL;
  if (!/^[a-f0-9]{40}$/i.test(thumbprint ?? '') || !timestamp) {
    throw new Error(
      'Configure the Windows signing certificate thumbprint and RFC 3161 timestamp URL.',
    );
  }
  signTool([
    'sign',
    '/sha1',
    thumbprint,
    '/fd',
    'SHA256',
    '/tr',
    timestamp,
    '/td',
    'SHA256',
    ...files,
  ]);
}

// NSIS calls this after writing the embedded uninstaller and before sealing the installer.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  signWindows(process.argv.slice(2));
}
