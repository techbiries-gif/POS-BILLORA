// Deterministic JSON: object keys sorted by UTF-16 code unit, no whitespace.
// Throws TypeError on anything that cannot round-trip faithfully (undefined, NaN, Infinity,
// bigint, symbols, functions, Maps, Dates, class instances). Callers must OMIT optional keys
// rather than set them to undefined.
export const canonicalJson = (v: unknown): string => write(v, '$');

const write = (v: unknown, path: string): string => {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string':
      return JSON.stringify(v);
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(v)) {
        throw new TypeError(`canonicalJson: non-finite number at ${path}`);
      }
      return JSON.stringify(v);
    case 'object': {
      if (Array.isArray(v)) {
        return `[${v.map((x, i) => write(x, `${path}[${String(i)}]`)).join(',')}]`;
      }
      const proto: unknown = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError(`canonicalJson: unsupported object type at ${path}`);
      }
      const rec = v as Record<string, unknown>;
      const parts = Object.keys(rec)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${write(rec[k], `${path}.${k}`)}`);
      return `{${parts.join(',')}}`;
    }
    default:
      throw new TypeError(`canonicalJson: unsupported value (${typeof v}) at ${path}`);
  }
};
