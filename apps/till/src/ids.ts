/** UUIDv7: 48-bit unix-ms timestamp, version 7, RFC 4122 variant, 74 random bits. */
export const uuidv7 = (): string => {
  const ts = BigInt(Date.now()).toString(16).padStart(12, '0').slice(-12);
  const rnd = new Uint8Array(10);
  crypto.getRandomValues(rnd);
  const hex = Array.from(rnd, (b) => b.toString(16).padStart(2, '0')).join('');
  // hex is 20 chars: 3 for rand_a, 1 variant nibble, 3 more variant/rand_b, then 12
  const variant = ['8', '9', 'a', 'b'][(rnd[2] ?? 0) & 3] ?? '8';
  return [
    ts.slice(0, 8),
    ts.slice(8, 12),
    `7${hex.slice(0, 3)}`,
    `${variant}${hex.slice(4, 7)}`,
    hex.slice(8, 20),
  ].join('-');
};
