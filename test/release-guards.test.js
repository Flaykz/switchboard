const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VERSION = '1.2.3';

// A complete, consistent dist/ folder, as the three builds leave it.
async function makeDist(t) {
  const release = await import('../.github/release/check-assets.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-dist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of release.expectedAssets(VERSION)) fs.writeFileSync(path.join(dir, name), `content of ${name}`);
  for (const [manifest, main] of [
    ['latest.yml', `Switchboard-Setup-${VERSION}.exe`],
    ['latest-linux.yml', `Switchboard-${VERSION}.AppImage`],
    ['latest-linux-arm64.yml', `Switchboard-${VERSION}-arm64.AppImage`],
  ]) {
    const data = fs.readFileSync(path.join(dir, main));
    const sha512 = crypto.createHash('sha512').update(data).digest('base64');
    fs.writeFileSync(path.join(dir, manifest),
      `version: ${VERSION}\nfiles:\n  - url: ${main}\n    sha512: ${sha512}\n    size: ${data.length}\npath: ${main}\n`);
  }
  return { dir, ...release };
}

function edit(file, from, to) {
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from));
  fs.writeFileSync(file, text.replaceAll(from, to));
}

test('a complete set of packages is accepted', async (t) => {
  const { dir, checkAssets } = await makeDist(t);
  assert.deepEqual(checkAssets(dir, VERSION), []);
});

test('each expected package is required', async (t) => {
  const { dir, checkAssets, expectedAssets } = await makeDist(t);
  for (const name of expectedAssets(VERSION)) {
    const file = path.join(dir, name);
    const content = fs.readFileSync(file);
    fs.rmSync(file);
    assert.ok(checkAssets(dir, VERSION).includes(`missing ${name}`), name);
    fs.writeFileSync(file, content);
  }
});

test('update metadata that does not match the packages is refused', async (t) => {
  const { dir, checkAssets } = await makeDist(t);
  const manifest = path.join(dir, 'latest.yml');
  const original = fs.readFileSync(manifest, 'utf8');
  const exe = `Switchboard-Setup-${VERSION}.exe`;
  for (const [from, to, expected] of [
    [`version: ${VERSION}`, 'version: 1.1.0', /version 1\.1\.0/],
    // GitHub would publish this name with dots, as happened in 1.1.0.
    [`url: ${exe}`, `url: Switchboard Setup ${VERSION}.exe`, /GitHub would rename/],
    [`url: ${exe}`, 'url: other.exe', /other\.exe is not among/],
  ]) {
    edit(manifest, from, to);
    assert.match(checkAssets(dir, VERSION).join('\n'), expected);
    fs.writeFileSync(manifest, original);
  }
  fs.appendFileSync(path.join(dir, exe), 'rebuilt');
  assert.match(checkAssets(dir, VERSION).join('\n'), /size or sha512/);
});

test('only the version and commit that were built can be published', async () => {
  const { verifyRelease } = await import('../.github/release/verify-release.mjs');
  const context = (over) => ({
    env: { BUILT_VERSION: VERSION, GITHUB_SHA: 'abc' },
    options: { dryRun: false },
    nextRelease: { version: VERSION, gitHead: 'abc' },
    ...over,
  });
  assert.doesNotThrow(() => verifyRelease({}, context()));
  assert.throws(() => verifyRelease({}, context({ nextRelease: { version: '1.3.0', gitHead: 'abc' } })), /built as 1\.2\.3/);
  assert.throws(() => verifyRelease({}, context({ nextRelease: { version: VERSION, gitHead: 'def' } })), /built from abc/);
  assert.throws(() => verifyRelease({}, context({ env: {} })), /\(unset\)/);
  assert.doesNotThrow(() => verifyRelease({}, context({ env: {}, options: { dryRun: true } })));
});
