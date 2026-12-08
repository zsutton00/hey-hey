import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ResEdit from 'resedit';

// Hattie on the splash background, as one 1024 px square. Every size below is cut from it.
export const appIconMaster = fileURLToPath(
  new URL('../assets/icon/hey-hey-icon-1024.png', import.meta.url),
);
export const appIconFile = 'HeyHey.icns';
// The same master at 16 to 256 px, for the Windows executable, installer and uninstaller.
export const windowsIcon = fileURLToPath(new URL('../assets/icon/hey-hey.ico', import.meta.url));

// File name and pixel size of each entry in a macOS .iconset folder.
export const iconSetEntries = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];

function run(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    throw new Error(`${basename(command)} failed: ${String(error.stderr).trim() || error.message}`);
  }
}

/**
 * Cuts the iconset from the master with sips, then packs it into one .icns with iconutil.
 * The iconset folder must end in .iconset, which iconutil requires.
 */
async function buildIcns(iconset, icns) {
  await mkdir(iconset, { recursive: true });
  for (const [name, pixels] of iconSetEntries) {
    const size = String(pixels);
    run('/usr/bin/sips', ['-z', size, size, appIconMaster, '--out', join(iconset, name)]);
  }
  run('/usr/bin/iconutil', ['-c', 'icns', '-o', icns, iconset]);
}

/**
 * Gives an assembled app bundle the Hey Hey icon. It deletes the stock Electron icon the bundle
 * names, writes the new .icns into Resources, and points CFBundleIconFile at it. Call before the
 * bundle is signed, so the signature covers the icon.
 */
export async function installAppIcon({ contents, staging }) {
  const resources = join(contents, 'Resources');
  const plist = join(contents, 'Info.plist');
  const stockIcon = run('/usr/bin/plutil', ['-extract', 'CFBundleIconFile', 'raw', plist]).trim();
  await rm(join(resources, stockIcon), { force: true });
  await buildIcns(join(staging, 'HeyHey.iconset'), join(resources, appIconFile));
  run('/usr/bin/plutil', ['-replace', 'CFBundleIconFile', '-string', appIconFile, plist]);
}

/**
 * Replaces the stock Electron icon and file details inside the Windows executable, which Explorer,
 * the taskbar and Task Manager show. Call before the executable is signed, because rewriting its
 * resources invalidates a signature.
 */
export async function brandExecutable(executable, version) {
  const binary = ResEdit.NtExecutable.from(await readFile(executable), { ignoreCert: true });
  const resources = ResEdit.NtExecutableResource.from(binary);

  const [group] = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
  const icon = ResEdit.Data.IconFile.from(await readFile(windowsIcon));
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    group.id,
    group.lang,
    icon.icons.map((item) => item.data),
  );

  const [details] = ResEdit.Resource.VersionInfo.fromEntries(resources.entries);
  const [language] = details.getAllLanguagesForStringValues();
  details.setFileVersion(version, language.lang);
  details.setProductVersion(version, language.lang);
  details.setStringValues(language, {
    CompanyName: 'Hey Hey',
    FileDescription: 'Hey Hey',
    InternalName: 'Hey Hey',
    LegalCopyright: 'Copyright Hey Hey',
    OriginalFilename: 'Hey Hey.exe',
    ProductName: 'Hey Hey',
  });
  details.outputToResourceEntries(resources.entries);

  resources.outputResource(binary);
  await writeFile(executable, Buffer.from(binary.generate()));
}
