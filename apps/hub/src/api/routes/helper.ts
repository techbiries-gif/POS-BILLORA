import type { FastifyInstance } from 'fastify';
import type { HelperInfo } from '../../../contract/index.js';
import type { ReleaseManifest } from '../../release/manifest.js';
import { helperInfo as transformHelperInfo } from '../../release/manifest.js';

export interface HelperRouteDeps {
  getManifest: () => ReleaseManifest | null;
}

export const registerHelperRoute = (app: FastifyInstance, deps: HelperRouteDeps): void => {
  app.get('/v1/helper', async (): Promise<HelperInfo> => {
    const manifest = deps.getManifest();
    if (!manifest) {
      return {
        minVersion: '0.0.0',
        downloads: [],
      };
    }
    return transformHelperInfo(manifest);
  });
};
