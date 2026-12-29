// Refuses an incomplete or inconsistent set of packages before publication.
// Usage: node check-assets.mjs <dist directory> <version>
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

// Update metadata read by electron-updater, and the package each one must list.
const manifests = (v) => ({
  'latest.yml': `Switchboard-Setup-${v}.exe`,
  'latest-linux.yml': `Switchboard-${v}.AppImage`,
  'latest-linux-arm64.yml': `Switchboard-${v}-arm64.AppImage`,
});

export const expectedAssets = (v) => [
  ...Object.keys(manifests(v)),
  ...Object.values(manifests(v)),
  `Switchboard-Setup-${v}.exe.blockmap`,
  `switchboard_${v}_amd64.deb`,
  `switchboard_${v}_arm64.deb`,
  `switchboard-doctly-${v}-x64.pacman`,
  `switchboard-doctly-${v}-aarch64.pacman`,
];

export function checkAssets(dir, version) {
  const errors = expectedAssets(version)
    .filter((name) => !existsSync(join(dir, name)))
    .map((name) => `missing ${name}`);

  for (const [manifest, main] of Object.entries(manifests(version))) {
    if (!existsSync(join(dir, manifest))) continue;
    const data = yaml.load(readFileSync(join(dir, manifest), 'utf8'));
    if (String(data?.version) !== version) errors.push(`${manifest}: version ${data?.version}, expected ${version}`);
    const files = data?.files ?? [];
    // On Linux `path` is whichever package finished first; electron-updater
    // picks from `files` by extension there.
    if (manifest === 'latest.yml' && data?.path !== main) errors.push(`${manifest}: path is ${data?.path}, expected ${main}`);
    if (!files.some((f) => f.url === main)) errors.push(`${manifest}: ${main} is not listed`);
    for (const { url, size, sha512 } of files) {
      // GitHub renames assets holding spaces or other characters, which would
      // leave this URL pointing at nothing.
      if (!/^[A-Za-z0-9._-]+$/.test(url)) errors.push(`${manifest}: GitHub would rename "${url}"`);
      else if (!existsSync(join(dir, url))) errors.push(`${manifest}: ${url} is not among the packages`);
      else if (statSync(join(dir, url)).size !== size
        || createHash('sha512').update(readFileSync(join(dir, url))).digest('base64') !== sha512) {
        errors.push(`${manifest}: size or sha512 of ${url} does not match the file`);
      }
    }
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, version] = process.argv.slice(2);
  if (!dir || !version) throw new Error('Usage: node check-assets.mjs <dist directory> <version>');
  const errors = checkAssets(dir, version);
  for (const error of errors) console.log(`::error::${error}`);
  if (errors.length) process.exitCode = 1;
  else console.log(`All packages of ${version} are present and consistent`);
}
