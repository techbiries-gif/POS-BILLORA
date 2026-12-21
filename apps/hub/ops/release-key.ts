/**
 * Public half of the release-signing ed25519 key, compiled into the updater.
 *
 * DEVELOPMENT PLACEHOLDER. The private half of this dev keypair was discarded.
 * Production builds must replace this with the public half of the CI signing
 * key (the private half lives only in CI secrets as POS_RELEASE_SIGNING_KEY).
 */
export const RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAWdqkPg32NM2ZQsSfOsvxmACOY4x7bTn0r4Pv+mBghwE=
-----END PUBLIC KEY-----
`;
