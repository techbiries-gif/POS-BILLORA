// Run: node --test apps/print-helper-android/ci/add-apk-to-manifest.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addApkToManifest, APK_FILE } from './add-apk-to-manifest.mjs';

function setup(version = '1.2.3') {
  const root = mkdtempSync(join(tmpdir(), 'apk-manifest-'));
  const distDir = join(root, 'dist');
  const packageJsonPath = join(root, 'package.json');
  writeFileSync(packageJsonPath, JSON.stringify({ version }));
  return { distDir, packageJsonPath };
}

function writeApk(distDir, content) {
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, APK_FILE), content);
}

const sha = (text) => createHash('sha256').update(text).digest('hex');

test('creates the manifest when missing', () => {
  const { distDir, packageJsonPath } = setup();
  writeApk(distDir, 'dummy apk');
  const { manifestPath, entry } = addApkToManifest({
    distDir,
    packageJsonPath,
    hubDomain: 'hub.example.ph',
  });
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.version, '1.2.3');
  assert.equal(manifest.hubDomain, 'hub.example.ph');
  assert.deepEqual(manifest.files, [entry]);
  assert.equal(entry.sha256, sha('dummy apk'));
  assert.equal(entry.size, 9);
  assert.equal(entry.platform, 'android');
  assert.equal(entry.file, 'pos-print-helper.apk');
});

test('replaces the android entry and keeps the others', () => {
  const { distDir, packageJsonPath } = setup();
  writeApk(distDir, 'v2 bigger');
  writeFileSync(
    join(distDir, 'manifest.json'),
    JSON.stringify({
      version: '1.2.3',
      hubDomain: 'h.ph',
      nodeVersion: 'v22.1.0',
      files: [
        { platform: 'linux-x64', file: 'pos-print-helper-linux-x64', sha256: 'aa', size: 1 },
        { platform: 'android', file: APK_FILE, sha256: 'stale', size: 0 },
      ],
    }),
  );
  const { manifestPath } = addApkToManifest({ distDir, packageJsonPath });
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.hubDomain, 'h.ph');
  assert.equal(manifest.nodeVersion, 'v22.1.0');
  assert.equal(manifest.files.length, 2);
  assert.equal(manifest.files[0].platform, 'linux-x64');
  const android = manifest.files.find((f) => f.platform === 'android');
  assert.equal(android.sha256, sha('v2 bigger'));
  assert.equal(android.size, 9);
});

test('refuses a manifest whose version differs from package.json', () => {
  const { distDir, packageJsonPath } = setup('2.0.0');
  writeApk(distDir, 'x');
  writeFileSync(join(distDir, 'manifest.json'), JSON.stringify({ version: '1.0.0', files: [] }));
  assert.throws(() => addApkToManifest({ distDir, packageJsonPath }), /differs/);
});

test('fails when the APK is missing', () => {
  const { distDir, packageJsonPath } = setup();
  assert.throws(() => addApkToManifest({ distDir, packageJsonPath }), /APK not found/);
});
