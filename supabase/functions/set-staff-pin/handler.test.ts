import { describe, expect, it } from 'vitest';
import { verifyPin } from '@pos-base/core';
import { verifyPin as verifySharedPin } from '../_shared/pin.ts';
import { createHandler, type Deps } from './handler.ts';
import { checkPin } from './pin-rules.ts';

const STAFF_A = '11111111-1111-4111-8111-111111111111';

interface Recorded {
  writes: { staffId: string; hash: string }[];
  authChecks: { jwt: string; staffId: string }[];
}

const setup = (allowed: (jwt: string, staffId: string) => boolean = () => true) => {
  const rec: Recorded = { writes: [], authChecks: [] };
  const deps: Deps = {
    canSetPin: (jwt, staffId) => {
      rec.authChecks.push({ jwt, staffId });
      return Promise.resolve(allowed(jwt, staffId));
    },
    writePinHash: (staffId, hash) => {
      rec.writes.push({ staffId, hash });
      return Promise.resolve();
    },
    randomSalt: () => Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i),
  };
  return { rec, handle: createHandler(deps) };
};

const post = (body: unknown, token: string | null = 'jwt-owner-a'): Request =>
  new Request('http://localhost/set-staff-pin', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('checkPin', () => {
  it.each([
    ['2580', 'ok'],
    ['1357', 'ok'],
    ['135790', 'ok'],
    ['12a4', 'pin_invalid'],
    ['123', 'pin_invalid'],
    ['1234567', 'pin_invalid'],
    ['', 'pin_invalid'],
    ['1111', 'pin_weak'],
    ['000000', 'pin_weak'],
    ['1234', 'pin_weak'],
    ['4321', 'pin_weak'],
    ['9876', 'pin_weak'],
    ['123456', 'pin_weak'],
    ['654321', 'pin_weak'],
  ])('%s -> %s', (pin, expected) => {
    expect(checkPin(pin)).toBe(expected);
  });
});

describe('set-staff-pin handler', () => {
  it('stores a pbkdf2 hash that core and shared verifyPin accept', async () => {
    const { rec, handle } = setup();
    const res = await handle(post({ staffId: STAFF_A, pin: '2580' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(rec.writes).toHaveLength(1);
    expect(rec.writes[0]?.staffId).toBe(STAFF_A);
    const hash = rec.writes[0]?.hash ?? '';
    expect(hash.startsWith('pbkdf2-sha256$210000$')).toBe(true);
    expect(await verifyPin('2580', hash)).toBe(true);
    expect(await verifySharedPin('2580', hash)).toBe(true);
    expect(await verifyPin('2581', hash)).toBe(false);
    expect(rec.authChecks).toEqual([{ jwt: 'jwt-owner-a', staffId: STAFF_A }]);
  });

  it('accepts 1357', async () => {
    const { handle } = setup();
    expect((await handle(post({ staffId: STAFF_A, pin: '1357' }))).status).toBe(200);
  });

  it.each(['12a4', '1234567', '123'])('rejects %s as pin_invalid', async (pin) => {
    const { rec, handle } = setup();
    const res = await handle(post({ staffId: STAFF_A, pin }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'pin_invalid' });
    expect(rec.writes).toHaveLength(0);
  });

  it.each(['1111', '1234', '4321', '9876'])('rejects %s as pin_weak', async (pin) => {
    const { rec, handle } = setup();
    const res = await handle(post({ staffId: STAFF_A, pin }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'pin_weak' });
    expect(rec.writes).toHaveLength(0);
  });

  it("returns 403 when the caller cannot set a PIN on that staff (owner B on A's staff)", async () => {
    const { rec, handle } = setup((jwt) => jwt === 'jwt-owner-a');
    const res = await handle(post({ staffId: STAFF_A, pin: '2580' }, 'jwt-owner-b'));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect(rec.writes).toHaveLength(0);
  });

  it('checks authorization before PIN validity', async () => {
    const { handle } = setup(() => false);
    const res = await handle(post({ staffId: STAFF_A, pin: '12a4' }));
    expect(res.status).toBe(403);
  });

  it('returns 401 without a Bearer token', async () => {
    const { handle } = setup();
    const res = await handle(post({ staffId: STAFF_A, pin: '2580' }, null));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it.each([
    ['not json', 'nope'],
    ['missing pin', { staffId: STAFF_A }],
    ['missing staffId', { pin: '2580' }],
    ['numeric pin', { staffId: STAFF_A, pin: 2580 }],
    ['non-uuid staffId', { staffId: 'abc', pin: '2580' }],
    ['array body', []],
  ])('returns 400 bad_request for %s', async (_name, body) => {
    const { handle } = setup();
    const res = await handle(post(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_request' });
  });

  it('returns 405 for non-POST and answers OPTIONS with CORS headers', async () => {
    const { handle } = setup();
    const get = await handle(new Request('http://localhost/set-staff-pin', { method: 'GET' }));
    expect(get.status).toBe(405);
    const opt = await handle(new Request('http://localhost/set-staff-pin', { method: 'OPTIONS' }));
    expect(opt.status).toBe(204);
    expect(opt.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const ok = await handle(post({ staffId: STAFF_A, pin: '2580' }));
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });
});
