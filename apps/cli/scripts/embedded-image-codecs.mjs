// Embeds the image codecs' WebAssembly in the bundle: the codec packages are
// not installed with the published CLI. Source runs read the files instead.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

/** @type {import('esbuild').Plugin} */
export const embeddedImageCodecs = {
  name: 'embedded-image-codecs',
  setup(build) {
    build.onLoad({ filter: /image-file[/\\]codec-wasm\.ts$/ }, async (args) => {
      const source = await readFile(args.path, 'utf8');
      const table = source.slice(
        source.indexOf('CODEC_WASM_FILES = {'),
        source.indexOf('} as const'),
      );
      const files = [...table.matchAll(/(\w+): '([^']+\.wasm)'/g)];
      const require = createRequire(args.path);
      return {
        contents: [
          ...files.map(
            ([, name, file]) => `import ${name} from ${JSON.stringify(require.resolve(file))};`,
          ),
          `const codecs = { ${files.map(([, name]) => name).join(', ')} };`,
          'export const readCodecWasm = async (name) => codecs[name];',
        ].join('\n'),
        loader: 'js',
        resolveDir: path.dirname(args.path),
      };
    });
    build.onLoad({ filter: /\.wasm$/ }, async (args) => ({
      contents: await readFile(args.path),
      loader: 'binary',
    }));
  },
};
