#!/usr/bin/env node
/* global process, console */
// Adds (or replaces) the Android APK entry in apps/print-helper/dist/manifest.json.
// Manifest format (Task 6): { version, hubDomain, nodeVersion, files: [{ platform, file, sha256, size }] }.
// Usage: node add-apk-to-manifest.mjs [distDir]      (default: ../../print-helper/dist)
// Env:   POS_HUB_DOMAIN  hub domain recorded when this script has to create the manifest.
// No dependencies; plain Node >= 18.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APK_FILE = 'pos-print-helper.apk';

/** Insert or replace the android entry, keeping every other file entry and field. */
export function upsertAndroidEntry(manifest, entry) {
  const files = (manifest.files ?? []).filter((f) => f.platform !== 'android');
  files.push(entry);
  return { ...manifest, files };
}

export function addApkToManifest({ distDir, packageJsonPath, hubDomain }) {
  const apkPath = join(distDir, APK_FILE);
  if (!existsSync(apkPath)) throw new Error(`APK not found: ${apkPath}`);
  const bytes = readFileSync(apkPath);
  const entry = {
    platform: 'android',
    file: APK_FILE,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: statSync(apkPath).size,
  };

  const version = JSON.parse(readFileSync(packageJsonPath, 'utf8')).version;
  if (typeof version !== 'string' || version === '')
    throw new Error(`No version in ${packageJsonPath}`);

  const manifestPath = join(distDir, 'manifest.json');
  let manifest;
  if (existsSync(manifestPath)) {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (manifest.version !== version) {
      throw new Error(
        `manifest.json version ${manifest.version} differs from package.json ${version}`,
      );
    }
  } else {
    manifest = { version, hubDomain: hubDomain ?? null, nodeVersion: null, files: [] };
  }
  const updated = upsertAndroidEntry(manifest, entry);
  mkdirSync(distDir, { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(updated, null, 2)}\n`);
  return { manifestPath, entry };
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const here = dirname(fileURLToPath(import.meta.url));
  const printHelperDir = resolve(here, '../../print-helper');
  const distDir = resolve(process.argv[2] ?? join(printHelperDir, 'dist'));
  try {
    const { manifestPath, entry } = addApkToManifest({
      distDir,
      packageJsonPath: join(printHelperDir, 'package.json'),
      hubDomain: process.env.POS_HUB_DOMAIN || undefined,
    });
    console.log(`${manifestPath}: android ${entry.file} sha256=${entry.sha256} size=${entry.size}`);
  } catch (error) {
    console.error(`add-apk-to-manifest: ${error.message}`);
    process.exit(1);
  }
}
