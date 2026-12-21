import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { execSync } from 'child_process';

/**
 * Simple INI parser that handles systemd unit files.
 * Returns a map of section names to key-value pairs.
 * Allows repeated keys by storing values as strings or arrays.
 */
function parseIniFile(content: string): Record<string, Record<string, string | string[]>> {
  const sections: Record<string, Record<string, string | string[]>> = {};
  let currentSection: string | null = null;

  const lines = content.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();

    // Skip empty lines and comments
    if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) {
      continue;
    }

    // Detect section header
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      currentSection = trimmed.slice(1, -1);
      sections[currentSection] = {};
      continue;
    }

    // Parse key-value pairs
    if (currentSection !== null) {
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex > 0) {
        const key = trimmed.slice(0, eqIndex).trim();
        const value = trimmed.slice(eqIndex + 1).trim();
        const section = sections[currentSection];

        if (section === undefined) continue;

        if (section[key]) {
          // Handle repeated keys by converting to array
          const existing = section[key];
          if (Array.isArray(existing)) {
            existing.push(value);
          } else {
            section[key] = [existing as string, value];
          }
        } else {
          section[key] = value;
        }
      }
    }
  }

  return sections;
}

function readUnitFile(filename: string): Record<string, Record<string, string | string[]>> {
  const filePath = join(__dirname, '..', 'ops', 'systemd', filename);
  const content = readFileSync(filePath, 'utf-8');
  return parseIniFile(content);
}

function hasSystemdAnalyze(): boolean {
  try {
    execSync('which systemd-analyze', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('systemd unit files', () => {
  describe('pos-hub.service', () => {
    it('parses successfully', () => {
      const unit = readUnitFile('pos-hub.service');
      expect(unit).toBeDefined();
      expect(unit['Unit']).toBeDefined();
      expect(unit['Service']).toBeDefined();
      expect(unit['Install']).toBeDefined();
    });

    it('[Unit] section has required keys', () => {
      const unit = readUnitFile('pos-hub.service');
      const unitSection = unit['Unit'];
      expect(unitSection).toBeDefined();
      if (!unitSection) return;
      expect(unitSection['Description']).toBeDefined();
      expect(unitSection['After']).toBeDefined();
      expect(unitSection['Wants']).toBeDefined();
      expect(unitSection['StartLimitIntervalSec']).toBeDefined();
    });

    it('[Service] section has required keys', () => {
      const unit = readUnitFile('pos-hub.service');
      const serviceSection = unit['Service'];
      expect(serviceSection).toBeDefined();
      if (!serviceSection) return;
      expect(serviceSection['Type']).toBe('simple');
      expect(serviceSection['User']).toBe('poshub');
      expect(serviceSection['Group']).toBe('poshub');
      expect(serviceSection['ExecStart']).toBeDefined();
      expect(serviceSection['Restart']).toBe('always');
      expect(serviceSection['RestartSec']).toBe('2');
      expect(serviceSection['RestartPreventExitStatus']).toBe('78');
      expect(serviceSection['TimeoutStopSec']).toBe('15');
      expect(serviceSection['AmbientCapabilities']).toBe('CAP_NET_BIND_SERVICE');
      expect(serviceSection['ProtectSystem']).toBe('strict');
      expect(serviceSection['ProtectHome']).toBe('yes');
      expect(serviceSection['PrivateTmp']).toBe('yes');
      expect(serviceSection['ReadWritePaths']).toBeDefined();
      expect(serviceSection['NoNewPrivileges']).toBe('yes');
      expect(serviceSection['Environment']).toBeDefined();
    });

    it('[Install] section has WantedBy', () => {
      const unit = readUnitFile('pos-hub.service');
      const installSection = unit['Install'];
      expect(installSection).toBeDefined();
      if (!installSection) return;
      expect(installSection['WantedBy']).toBe('multi-user.target');
    });

    it('ExecStart points to correct binary', () => {
      const unit = readUnitFile('pos-hub.service');
      const serviceSection = unit['Service'];
      expect(serviceSection?.['ExecStart']).toBe('/opt/pos-hub/current/bin/pos-hub');
    });

    it('Environment variable is set correctly', () => {
      const unit = readUnitFile('pos-hub.service');
      const serviceSection = unit['Service'];
      expect(serviceSection?.['Environment']).toBe('POS_HUB_CONFIG=/etc/pos-hub/hub.json');
    });

    it('ReadWritePaths includes required directories', () => {
      const unit = readUnitFile('pos-hub.service');
      const serviceSection = unit['Service'];
      const rwPaths = serviceSection?.['ReadWritePaths'];
      expect(rwPaths).toBeDefined();
      if (!rwPaths) return;
      const pathStr = typeof rwPaths === 'string' ? rwPaths : rwPaths.join(' ');
      expect(pathStr).toContain('/var/lib/pos-hub');
      expect(pathStr).toContain('/etc/pos-hub');
    });
  });

  describe('pos-hub-updater.service', () => {
    it('parses successfully', () => {
      const unit = readUnitFile('pos-hub-updater.service');
      expect(unit).toBeDefined();
      expect(unit['Unit']).toBeDefined();
      expect(unit['Service']).toBeDefined();
    });

    it('[Unit] section has Description', () => {
      const unit = readUnitFile('pos-hub-updater.service');
      const unitSection = unit['Unit'];
      expect(unitSection?.['Description']).toBeDefined();
    });

    it('[Service] section is oneshot type', () => {
      const unit = readUnitFile('pos-hub-updater.service');
      const serviceSection = unit['Service'];
      expect(serviceSection).toBeDefined();
      if (!serviceSection) return;
      expect(serviceSection['Type']).toBe('oneshot');
    });

    it('[Service] ExecStart is correct', () => {
      const unit = readUnitFile('pos-hub-updater.service');
      const serviceSection = unit['Service'];
      expect(serviceSection?.['ExecStart']).toBe('/opt/pos-hub/current/bin/pos-hub-updater check');
    });

    it('runs as root (no User directive)', () => {
      const unit = readUnitFile('pos-hub-updater.service');
      const serviceSection = unit['Service'];
      expect(serviceSection?.['User']).toBeUndefined();
    });
  });

  describe('pos-hub-updater.timer', () => {
    it('parses successfully', () => {
      const unit = readUnitFile('pos-hub-updater.timer');
      expect(unit).toBeDefined();
      expect(unit['Unit']).toBeDefined();
      expect(unit['Timer']).toBeDefined();
      expect(unit['Install']).toBeDefined();
    });

    it('[Unit] section has Description', () => {
      const unit = readUnitFile('pos-hub-updater.timer');
      const unitSection = unit['Unit'];
      expect(unitSection?.['Description']).toBeDefined();
    });

    it('[Timer] section has correct schedule', () => {
      const unit = readUnitFile('pos-hub-updater.timer');
      const timerSection = unit['Timer'];
      expect(timerSection).toBeDefined();
      if (!timerSection) return;
      expect(timerSection['OnCalendar']).toBe('hourly');
      expect(timerSection['RandomizedDelaySec']).toBe('15m');
      expect(timerSection['Persistent']).toBe('true');
    });

    it('[Install] WantedBy is timers.target', () => {
      const unit = readUnitFile('pos-hub-updater.timer');
      const installSection = unit['Install'];
      expect(installSection).toBeDefined();
      if (!installSection) return;
      expect(installSection['WantedBy']).toBe('timers.target');
    });
  });

  describe('systemd-analyze verification', () => {
    it.skipIf(!hasSystemdAnalyze())('systemd-analyze verify pos-hub.service passes', () => {
      const filePath = join(__dirname, '..', 'ops', 'systemd', 'pos-hub.service');
      const result = execSync(`systemd-analyze verify ${filePath}`, {
        encoding: 'utf-8',
        stdio: 'pipe',
      });
      expect(result).toBeDefined();
    });

    it.skipIf(!hasSystemdAnalyze())('systemd-analyze verify pos-hub-updater.service passes', () => {
      const filePath = join(__dirname, '..', 'ops', 'systemd', 'pos-hub-updater.service');
      const result = execSync(`systemd-analyze verify ${filePath}`, {
        encoding: 'utf-8',
        stdio: 'pipe',
      });
      expect(result).toBeDefined();
    });

    it.skipIf(!hasSystemdAnalyze())('systemd-analyze verify pos-hub-updater.timer passes', () => {
      const filePath = join(__dirname, '..', 'ops', 'systemd', 'pos-hub-updater.timer');
      const result = execSync(`systemd-analyze verify ${filePath}`, {
        encoding: 'utf-8',
        stdio: 'pipe',
      });
      expect(result).toBeDefined();
    });
  });
});
