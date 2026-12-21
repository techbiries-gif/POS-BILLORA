// Printer-host rule shared by the print helper (answers 400 printer_not_private), the back office
// printer form and, in SQL, app.is_private_printer_host (migration 20261209000100). Keep the three in
// step; packages/core/test/private-host.test.ts checks them against the same case table.

function isPrivateIPv4(host: string): boolean | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts: number[] = [];
  for (const p of m.slice(1)) {
    if (p.length > 1 && p.startsWith('0')) return false;
    const n = Number(p);
    if (n > 255) return false;
    parts.push(n);
  }
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

function isPrivateIPv6(host: string): boolean {
  let h = host.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (!/^[0-9a-f:]+$/.test(h) || !h.includes(':')) return false;
  const groups = h.split(':');
  if (groups.length > 8 || groups.some((g) => g.length > 4)) return false;
  const first = groups[0] ?? '';
  if (first === '') return false; // "::" forms (loopback, unspecified, mapped) are not private
  const v = parseInt(first, 16);
  if (Number.isNaN(v)) return false;
  return (v >= 0xfe80 && v <= 0xfebf) || (v >= 0xfc00 && v <= 0xfdff);
}

/** RFC 1918, link-local, `.local` names, IPv6 link-local and ULA. Never loopback or public. */
export function isPrivateHost(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  const v4 = isPrivateIPv4(host);
  if (v4 !== null) return v4;
  if (host.includes(':')) return isPrivateIPv6(host);
  const lower = host.toLowerCase();
  if (!lower.endsWith('.local')) return false;
  const labels = lower.slice(0, -'.local'.length).split('.');
  return labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
}
