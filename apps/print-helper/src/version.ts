import pkg from '../package.json' with { type: 'json' };

/** Helper version, taken from package.json (esbuild bundles the JSON in). */
export const HELPER_VERSION: string = pkg.version;
