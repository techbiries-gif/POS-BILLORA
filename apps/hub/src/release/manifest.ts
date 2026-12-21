import * as fs from 'node:fs';
import * as path from 'node:path';
import type { HelperInfo } from '../../contract/index.js';

import type { ReleaseManifest } from '../../ops/verify-release.js';

export type { ReleaseManifest };

/**
 * Load the release manifest from the given directory.
 * Returns null if the manifest doesn't exist or is invalid JSON.
 */
export const loadReleaseManifest = (releaseDir: string): ReleaseManifest | null => {
  const manifestPath = path.join(releaseDir, 'manifest.json');
  try {
    if (!fs.existsSync(manifestPath)) return null;
    const content = fs.readFileSync(manifestPath, 'utf8');
    const data = JSON.parse(content) as unknown;
    if (!isValidManifest(data)) return null;
    return data as ReleaseManifest;
  } catch {
    return null;
  }
};

/**
 * Check if data looks like a valid ReleaseManifest (basic structure validation).
 */
const isValidManifest = (data: unknown): boolean => {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as Record<string, unknown>;
  return (
    typeof m.version === 'string' &&
    typeof m.nodeVersion === 'string' &&
    typeof m.minHelperVersion === 'string' &&
    Array.isArray(m.helpers) &&
    typeof m.files === 'object' &&
    typeof m.symlinks === 'object'
  );
};

/**
 * Transform a ReleaseManifest into HelperInfo for the /v1/helper endpoint.
 * Assumes the base URL path for downloads is '/downloads/'.
 */
export const helperInfo = (manifest: ReleaseManifest): HelperInfo => {
  return {
    minVersion: manifest.minHelperVersion,
    downloads: manifest.helpers.map((h) => ({
      platform: h.platform,
      version: h.version,
      url: '/downloads/' + encodeURIComponent(h.file),
      sha256: h.sha256,
    })),
  };
};
