import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import * as path from 'node:path';
import type { LogLevel } from './config.js';

export type LogFields = Record<string, string | number | boolean | null | undefined>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}

export interface MemoryLogger extends Logger {
  readonly lines: string[];
}

export interface FileLogger extends Logger {
  close(): void;
}

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
/** Never logged, whatever the caller passes: print payloads and bodies. */
const DROPPED = new Set(['bytesBase64', 'body', 'bytes']);
const MAX_STRING = 200;
export const LOG_ROTATE_BYTES = 1024 * 1024;
export const LOG_KEEP_FILES = 3;

function formatLine(level: LogLevel, msg: string, fields?: LogFields): string {
  const out: Record<string, unknown> = {
    t: new Date().toISOString(),
    level,
    msg: msg.length > MAX_STRING ? msg.slice(0, MAX_STRING) : msg,
  };
  if (fields) {
    for (const [k, v] of Object.entries(fields)) {
      if (DROPPED.has(k) || v === undefined) continue;
      out[k] = typeof v === 'string' && v.length > MAX_STRING ? v.slice(0, MAX_STRING) : v;
    }
  }
  return JSON.stringify(out);
}

function makeLogger(level: LogLevel, sink: (line: string) => void): Logger {
  const emit = (l: LogLevel) => (msg: string, fields?: LogFields) => {
    if (ORDER[l] >= ORDER[level]) sink(formatLine(l, msg, fields));
  };
  return { debug: emit('debug'), info: emit('info'), warn: emit('warn'), error: emit('error') };
}

export function memoryLogger(level: LogLevel = 'debug'): MemoryLogger {
  const lines: string[] = [];
  return { ...makeLogger(level, (l) => lines.push(l)), lines };
}

/** Rotating file log at `<dataDir>/logs/helper.log`: 1 MiB per file, 3 files kept. */
export function fileLogger(dataDir: string, level: LogLevel): FileLogger {
  const dir = path.join(dataDir, 'logs');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'helper.log');
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    size = 0;
  }
  const rotate = () => {
    rmSync(`${file}.${LOG_KEEP_FILES - 1}`, { force: true });
    for (let i = LOG_KEEP_FILES - 2; i >= 1; i--) {
      try {
        renameSync(`${file}.${i}`, `${file}.${i + 1}`);
      } catch {
        /* missing */
      }
    }
    try {
      renameSync(file, `${file}.1`);
    } catch {
      /* missing */
    }
    size = 0;
  };
  const sink = (line: string) => {
    const data = line + '\n';
    if (size + data.length > LOG_ROTATE_BYTES) rotate();
    try {
      appendFileSync(file, data);
      size += data.length;
    } catch {
      /* logging must never take the helper down */
    }
  };
  return { ...makeLogger(level, sink), close: () => undefined };
}
