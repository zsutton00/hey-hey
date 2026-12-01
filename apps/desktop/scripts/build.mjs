// Bundles the Electron main process, the sandboxed startup preload and the startup window.
// The main process bundles the shared local supervisor core (@hey-hey/cli/local-supervisor),
// the canonical SQL migrator and the runtime manifest checks.
import * as esbuild from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const nodeBuiltins = [...builtinModules, ...builtinModules.map((name) => `node:${name}`)];

await mkdir(dist, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, 'src/main.ts')],
  outfile: path.join(dist, 'main.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // Bundled CommonJS dependencies (pg) still call require for Node builtins.
  banner: {
    js: [
      "import { createRequire as __desktopCreateRequire } from 'node:module';",
      'const require = __desktopCreateRequire(import.meta.url);',
    ].join('\n'),
  },
  // pg-native is an optional addon pg only loads when asked to.
  external: ['electron', 'pg-native', ...nodeBuiltins],
  logLevel: 'info',
});

// Sandboxed preloads must be CommonJS.
await esbuild.build({
  entryPoints: {
    preload: path.join(root, 'src/preload.ts'),
    'workspace-preload': path.join(root, 'src/workspace-preload.ts'),
  },
  outdir: dist,
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  target: 'chrome120',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'info',
});

await esbuild.build({
  entryPoints: [path.join(root, 'src/renderer/startup.ts')],
  outfile: path.join(dist, 'startup.js'),
  bundle: true,
  platform: 'browser',
  target: 'chrome120',
  format: 'iife',
  logLevel: 'info',
});

for (const file of ['startup.html', 'startup.css', 'monoton.woff2', 'monoton-LICENSE.txt']) {
  await copyFile(path.join(root, 'src/renderer', file), path.join(dist, file));
}

await copyFile(
  path.join(root, '../../packages/ui-common/hattie/coffee.gif'),
  path.join(dist, 'coffee.gif'),
);
