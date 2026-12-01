import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installAppIcon } from '../scripts/app-icon.mjs';

// The standard macOS icon set: each iconset file name and its pixel size, at 1x and 2x.
const standardIconSet: Record<string, number> = {
  'icon_16x16.png': 16,
  'icon_16x16@2x.png': 32,
  'icon_32x32.png': 32,
  'icon_32x32@2x.png': 64,
  'icon_128x128.png': 128,
  'icon_128x128@2x.png': 256,
  'icon_256x256.png': 256,
  'icon_256x256@2x.png': 512,
  'icon_512x512.png': 512,
  'icon_512x512@2x.png': 1024,
};

const electronInfoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIconFile</key>
  <string>electron.icns</string>
  <key>CFBundleName</key>
  <string>Electron</string>
</dict>
</plist>
`;

function plistValue(path: string, key: string): string {
  return execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', path], {
    encoding: 'utf8',
  }).trim();
}

// A PNG stores its width and height as big-endian integers at byte offsets 16 and 20.
function pngDimensions(bytes: Buffer): [number, number] {
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

// sips and iconutil only exist on macOS.
test(
  'the app icon carries every standard macOS size and replaces the stock Electron icon',
  { skip: process.platform !== 'darwin' && 'requires macOS sips and iconutil' },
  async (t) => {
    const work = await realpath(await mkdtemp(join(tmpdir(), 'heyhey-app-icon-')));
    t.after(() => rm(work, { recursive: true, force: true }));
    const contents = join(work, 'Contents');
    const resources = join(contents, 'Resources');
    const plist = join(contents, 'Info.plist');
    await mkdir(resources, { recursive: true });
    await writeFile(join(resources, 'electron.icns'), 'stock Electron icon');
    await writeFile(plist, electronInfoPlist);

    await installAppIcon({ contents, staging: work });

    assert.deepEqual(await readdir(resources), ['HeyHey.icns']);
    assert.equal(plistValue(plist, 'CFBundleIconFile'), 'HeyHey.icns');

    const unpacked = join(work, 'unpacked.iconset');
    execFileSync('/usr/bin/iconutil', [
      '-c',
      'iconset',
      '-o',
      unpacked,
      join(resources, 'HeyHey.icns'),
    ]);
    assert.deepEqual((await readdir(unpacked)).sort(), Object.keys(standardIconSet).sort());
    for (const [name, pixels] of Object.entries(standardIconSet)) {
      const png = await readFile(join(unpacked, name));
      assert.deepEqual(pngDimensions(png), [pixels, pixels], name);
    }
  },
);
