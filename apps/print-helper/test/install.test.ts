import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const linuxDir = fileURLToPath(new URL('../install/linux/', import.meta.url));
const windowsDir = fileURLToPath(new URL('../install/windows/', import.meta.url));

function run(script: string, home: string, args: string[]): { status: number | null; out: string } {
  const r = spawnSync('bash', [join(linuxDir, script), ...args], {
    env: { PATH: process.env['PATH'] ?? '', HOME: home },
    encoding: 'utf8',
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function sha(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe.skipIf(process.platform === 'win32')('Linux installer (--no-systemd dry run)', () => {
  let home: string;
  let dummy: string;
  const bin = () => join(home, '.local/bin/pos-print-helper');
  const unit = () => join(home, '.config/systemd/user/pos-print-helper.service');

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'pph-install-'));
    dummy = join(home, 'dummy-helper');
    writeFileSync(dummy, '#!/bin/sh\necho dummy\n', { mode: 0o755 });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('installs the binary and the user unit', () => {
    const r = run('install.sh', home, ['--no-systemd', '--binary', dummy]);
    expect(r.status, r.out).toBe(0);
    expect(existsSync(bin())).toBe(true);
    expect(statSync(bin()).mode & 0o111).not.toBe(0);
    expect(sha(bin())).toBe(sha(dummy));
    const text = readFileSync(unit(), 'utf8');
    expect(text).toContain('Type=simple');
    expect(text).toContain('ExecStart=%h/.local/bin/pos-print-helper');
    expect(text).toContain('Restart=always');
    expect(text).toContain('RestartSec=2');
    expect(text).toContain('NoNewPrivileges=yes');
    expect(text).toContain('WantedBy=default.target');
    expect(text).not.toMatch(/^User=/m);
  });

  it('a second install changes nothing (hash and mtime)', () => {
    expect(run('install.sh', home, ['--no-systemd', '--binary', dummy]).status).toBe(0);
    const snap = () => [bin(), unit()].map((p) => ({ sha: sha(p), mtime: statSync(p).mtimeMs }));
    const before = snap();
    const r = run('install.sh', home, ['--no-systemd', '--binary', dummy]);
    expect(r.status, r.out).toBe(0);
    expect(snap()).toEqual(before);
  });

  it('replaces the binary when it changed', () => {
    run('install.sh', home, ['--no-systemd', '--binary', dummy]);
    writeFileSync(dummy, '#!/bin/sh\necho v2\n', { mode: 0o755 });
    expect(run('install.sh', home, ['--no-systemd', '--binary', dummy]).status).toBe(0);
    expect(sha(bin())).toBe(sha(dummy));
  });

  it('fails with a clear message when the binary is missing', () => {
    const r = run('install.sh', home, ['--no-systemd', '--binary', join(home, 'nope')]);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('not found');
  });

  it('uninstall removes binary and unit and keeps logs', () => {
    run('install.sh', home, ['--no-systemd', '--binary', dummy]);
    const logs = join(home, '.local/state/pos-print-helper/logs');
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, 'helper.log'), 'keep me');
    const r = run('uninstall.sh', home, ['--no-systemd']);
    expect(r.status, r.out).toBe(0);
    expect(existsSync(bin())).toBe(false);
    expect(existsSync(unit())).toBe(false);
    expect(readFileSync(join(logs, 'helper.log'), 'utf8')).toBe('keep me');
    expect(run('uninstall.sh', home, ['--no-systemd']).status).toBe(0);
  });
});

describe('installer scripts', () => {
  it.skipIf(process.platform === 'win32')('pass bash -n', () => {
    for (const s of ['install.sh', 'uninstall.sh']) {
      const r = spawnSync('bash', ['-n', join(linuxDir, s)], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
    }
  });

  it('Windows scripts have the required pieces', () => {
    const inst = readFileSync(join(windowsDir, 'install.ps1'), 'utf8');
    for (const needle of [
      'POS Print Helper',
      'Register-ScheduledTask',
      'New-ScheduledTaskTrigger -AtLogOn',
      '-RestartCount 3',
      'Get-FileHash',
      '/v1/hello',
      'wscript.exe',
      '-RunLevel Limited',
    ]) {
      expect(inst, needle).toContain(needle);
    }
    const un = readFileSync(join(windowsDir, 'uninstall.ps1'), 'utf8');
    expect(un).toContain('Unregister-ScheduledTask');
    expect(un).toContain('logs');
  });
});
