import fs from 'fs';
import path from 'path';
import { app } from 'electron';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

const MAX_MEMORY_LOGS = 300;
const MAX_LOG_FILE_BYTES = 2 * 1024 * 1024; // 2 MB
const memoryLogs: string[] = [];

let resolvedLogPath: string | null = null;

function formatTimestamp(date = new Date()): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const mi = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  const ms = pad(date.getMilliseconds(), 3);
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}.${ms}`;
}

export function getLogFilePath(): string {
  if (resolvedLogPath) return resolvedLogPath;
  try {
    const logDir = app.isReady()
      ? path.join(app.getPath('userData'), 'logs')
      : path.join(process.cwd(), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    resolvedLogPath = path.join(logDir, 'app.log');
  } catch {
    resolvedLogPath = path.join(process.cwd(), 'app.log');
  }
  return resolvedLogPath;
}

function rotateIfNeeded(filePath: string) {
  try {
    if (!fs.existsSync(filePath)) return;
    const stats = fs.statSync(filePath);
    if (stats.size >= MAX_LOG_FILE_BYTES) {
      const backupPath = `${filePath}.old`;
      if (fs.existsSync(backupPath)) {
        fs.unlinkSync(backupPath);
      }
      fs.renameSync(filePath, backupPath);
    }
  } catch {
    // 忽略輪替錯誤，避免影響主流程
  }
}

export function writeLog(level: LogLevel, scope: string, message: string, detail?: unknown) {
  let detailStr = '';
  if (detail !== undefined) {
    if (detail instanceof Error) {
      detailStr = ` | ${detail.stack || detail.message}`;
    } else if (typeof detail === 'object') {
      try {
        detailStr = ` | ${JSON.stringify(detail)}`;
      } catch {
        detailStr = ` | ${String(detail)}`;
      }
    } else {
      detailStr = ` | ${String(detail)}`;
    }
  }

  const line = `[${formatTimestamp()}] [${level}] [${scope}] ${message}${detailStr}`;

  memoryLogs.push(line);
  if (memoryLogs.length > MAX_MEMORY_LOGS) {
    memoryLogs.shift();
  }

  if (level === 'ERROR') {
    console.error(line);
  } else if (level === 'WARN') {
    console.warn(line);
  } else {
    console.log(line);
  }

  try {
    const filePath = getLogFilePath();
    rotateIfNeeded(filePath);
    fs.appendFileSync(filePath, line + '\n', 'utf8');
  } catch {
    // 若檔案寫入失敗不中斷主程式
  }
}

export const logInfo = (scope: string, message: string, detail?: unknown) =>
  writeLog('INFO', scope, message, detail);

export const logWarn = (scope: string, message: string, detail?: unknown) =>
  writeLog('WARN', scope, message, detail);

export const logError = (scope: string, message: string, detail?: unknown) =>
  writeLog('ERROR', scope, message, detail);

export function getRecentLogs(): string[] {
  return [...memoryLogs];
}
