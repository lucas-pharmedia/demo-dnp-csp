import { app } from 'electron';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { logError, logInfo, logWarn } from './logger';

const execFileAsync = promisify(execFile);

function getCsSourcePath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'DnpDriverPrint.cs')
    : path.join(process.cwd(), 'resources', 'DnpDriverPrint.cs');
}

function getHelperExePath(): string {
  return path.join(app.getPath('userData'), 'DnpDriverPrint.exe');
}

function findCscExe(): string | null {
  const winDir = process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * 確保 Windows 驅動列印輔助程式 (DnpDriverPrint.exe) 已編譯就緒
 */
async function ensureHelperCompiled(): Promise<string> {
  if (process.platform !== 'win32') {
    throw new Error('Windows 驅動程式列印僅支援 Windows 環境');
  }

  const csPath = getCsSourcePath();
  if (!fs.existsSync(csPath)) {
    throw new Error(`找不到驅動列印原始碼: ${csPath}`);
  }

  const exePath = getHelperExePath();
  let needCompile = !fs.existsSync(exePath);
  if (!needCompile) {
    const srcStat = fs.statSync(csPath);
    const exeStat = fs.statSync(exePath);
    if (srcStat.mtimeMs > exeStat.mtimeMs) {
      needCompile = true;
    }
  }

  if (needCompile) {
    const cscPath = findCscExe();
    if (!cscPath) {
      throw new Error('找不到 .NET Framework 4.x 編譯器 (csc.exe)，無法編譯驅動列印模組');
    }

    logInfo('WIN_DRIVER', '正在編譯 Windows 驅動列印模組', { csPath, exePath });
    const { stdout, stderr } = await execFileAsync(
      cscPath,
      [
        '/nologo',
        '/target:exe',
        '/platform:x64',
        `/out:${exePath}`,
        '/reference:System.dll',
        '/reference:System.Drawing.dll',
        csPath,
      ],
      { timeout: 30000 }
    );
    if (stdout.trim()) logInfo('WIN_DRIVER', `[csc stdout] ${stdout.trim()}`);
    if (stderr.trim()) logWarn('WIN_DRIVER', `[csc stderr] ${stderr.trim()}`);
    logInfo('WIN_DRIVER', 'DnpDriverPrint.exe 編譯完成');
  }

  return exePath;
}

/**
 * 取得電腦上所有已安裝的 Windows 印表機名稱
 */
export async function listWindowsPrinters(): Promise<{
  ok: boolean;
  printers: string[];
  recommended: string;
  message?: string;
}> {
  try {
    const exePath = await ensureHelperCompiled();
    const { stdout, stderr } = await execFileAsync(exePath, ['--list-printers'], {
      timeout: 15000,
    });
    if (stderr.trim()) logWarn('WIN_DRIVER', `[list-printers stderr] ${stderr.trim()}`);

    const printers = JSON.parse(stdout.trim() || '[]') as string[];
    const recommended =
      printers.find((p) => p.toLowerCase().includes('ds620')) ||
      printers.find((p) => p.toLowerCase().includes('dnp')) ||
      printers[0] ||
      '';

    logInfo('WIN_DRIVER', `偵測到 ${printers.length} 台 Windows 印表機`, { recommended });
    return { ok: true, printers, recommended };
  } catch (err) {
    logError('WIN_DRIVER', '讀取 Windows 印表機清單失敗', err);
    return {
      ok: false,
      printers: [],
      recommended: '',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface WinDriverPrintOptions {
  imageBytes: Uint8Array;
  ext?: string;
  printerName?: string;
  sizeKey: '4x6' | '3.5x5' | '5x7' | '5x5' | '2x6';
  matte?: boolean;
  icmEnabled?: boolean;
  dpi?: 300 | 600;
  copies?: number;
}

/**
 * 透過 Windows 印表機驅動程式 (DEVMODEW + ICM) 送印
 */
export async function printViaWindowsDriver(
  options: WinDriverPrintOptions
): Promise<{ ok: boolean; message: string }> {
  const start = Date.now();
  const safeExt = (options.ext || 'jpg').replace(/[^a-zA-Z0-9]/g, '') || 'jpg';
  const tempFile = path.join(os.tmpdir(), `dnp_print_${Date.now()}.${safeExt}`);

  try {
    const exePath = await ensureHelperCompiled();
    fs.writeFileSync(tempFile, Buffer.from(options.imageBytes));

    const args = [
      '--image', tempFile,
      '--size', options.sizeKey,
      '--matte', options.matte ? '1' : '0',
      '--icm', options.icmEnabled === false ? '1' : '2',
      '--dpi', String(options.dpi || 300),
      '--copies', String(options.copies || 1),
    ];
    if (options.printerName) {
      args.push('--printer', options.printerName);
    }

    logInfo('WIN_DRIVER', '開始執行 Windows 驅動列印', {
      size: options.sizeKey,
      matte: !!options.matte,
      icm: options.icmEnabled !== false,
      dpi: options.dpi || 300,
      printer: options.printerName || 'auto',
    });

    const { stdout, stderr } = await execFileAsync(exePath, args, { timeout: 30000 });
    if (stdout.trim()) logInfo('WIN_DRIVER', `[DnpDriverPrint] ${stdout.trim()}`);
    if (stderr.trim()) logWarn('WIN_DRIVER', `[DnpDriverPrint stderr] ${stderr.trim()}`);

    const elapsed = Date.now() - start;
    return {
      ok: true,
      message: `已透過 Windows 驅動程式送入列印佇列！（耗時 ${elapsed}ms，ICM ${options.icmEnabled !== false ? 'ON' : 'OFF'}）`,
    };
  } catch (err: unknown) {
    logError('WIN_DRIVER', 'Windows 驅動程式列印失敗', err);
    const msg =
      (err as { stderr?: string })?.stderr?.trim() ||
      (err instanceof Error ? err.message : String(err));
    return { ok: false, message: `驅動列印失敗: ${msg}` };
  } finally {
    try {
      if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
    } catch {
      // ignore cleanup error
    }
  }
}
