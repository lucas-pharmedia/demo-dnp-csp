import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import { getPrinterStatus, printRgbImage, PrintJobOptions } from './dnpPrinter';
import { listWindowsPrinters, printViaWindowsDriver, WinDriverPrintOptions } from './winDriverPrinter';
import { getLogFilePath, getRecentLogs, logError, logInfo, logWarn } from './logger';

let mainWindow: BrowserWindow | null = null;
const MAX_DEV_LOAD_RETRIES = 20;

process.on('uncaughtException', (err) => {
  logError('PROCESS', '主程序發生未捕捉例外 (uncaughtException)', err);
});

process.on('unhandledRejection', (reason) => {
  logError('PROCESS', '主程序發生未處理 Promise 拒絕 (unhandledRejection)', reason);
});

function createWindow() {
  const preloadPath = path.join(__dirname, 'preload.js');
  const preloadExists = fs.existsSync(preloadPath);
  logInfo('WINDOW', '建立主視窗', { preloadPath, preloadExists });

  mainWindow = new BrowserWindow({
    width: 900,
    height: 840,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const wc = mainWindow.webContents;
  let retryCount = 0;

  wc.on('did-start-loading', () => {
    logInfo('RENDERER', '開始載入頁面');
  });

  wc.on('did-finish-load', () => {
    retryCount = 0;
    logInfo('RENDERER', '頁面載入完成', { url: wc.getURL() });
  });

  wc.on('console-message', (_event, level, message, line, sourceId) => {
    if (level >= 3) {
      logError('RENDERER_CONSOLE', message, { sourceId, line });
    } else if (level === 2) {
      logWarn('RENDERER_CONSOLE', message, { sourceId, line });
    }
  });

  wc.on('render-process-gone', (_event, details) => {
    logError('RENDERER', '渲染程序異常終止 (render-process-gone)', details);
  });

  mainWindow.on('unresponsive', () => {
    logWarn('WINDOW', '視窗無回應 (unresponsive)');
  });

  mainWindow.on('responsive', () => {
    logInfo('WINDOW', '視窗恢復回應 (responsive)');
  });

  if (process.env.VITE_DEV_SERVER_URL || !app.isPackaged) {
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
    logInfo('WINDOW', `以開發模式載入 URL: ${devUrl}`);

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      logWarn('RENDERER', '頁面載入失敗 (did-fail-load)', {
        errorCode,
        errorDescription,
        validatedURL,
        isMainFrame,
        retryCount,
      });

      if ((errorCode === -102 || errorCode === -6) && retryCount < MAX_DEV_LOAD_RETRIES) {
        retryCount += 1;
        logInfo('RENDERER', `等待 Vite 啟動，500ms 後進行第 ${retryCount} 次重試...`);
        setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.loadURL(devUrl);
          }
        }, 500);
      } else if (retryCount >= MAX_DEV_LOAD_RETRIES) {
        logError('RENDERER', `已重試 ${MAX_DEV_LOAD_RETRIES} 次仍無法連線至 ${devUrl}`);
      }
    });

    mainWindow.loadURL(devUrl);
  } else {
    const indexPath = path.join(__dirname, '../dist/index.html');
    const indexExists = fs.existsSync(indexPath);
    logInfo('WINDOW', '以打包模式載入本機檔案', { indexPath, indexExists });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      logError('RENDERER', '打包頁面載入失敗 (did-fail-load)', {
        errorCode,
        errorDescription,
        validatedURL,
        isMainFrame,
      });
    });

    mainWindow.loadFile(indexPath);
  }
}

app.whenReady().then(() => {
  logInfo('APP', '應用程式啟動', {
    electron: process.versions.electron,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    cwd: process.cwd(),
    resourcesPath: process.resourcesPath,
    logFile: getLogFilePath(),
  });

  ipcMain.handle('dnp:get-status', () => {
    try {
      return getPrinterStatus();
    } catch (err) {
      logError('IPC', 'dnp:get-status 執行失敗', err);
      throw err;
    }
  });

  ipcMain.handle('dnp:print-image', (_event, payload: PrintJobOptions) => {
    try {
      return printRgbImage(payload);
    } catch (err) {
      logError('IPC', 'dnp:print-image 執行失敗', err);
      throw err;
    }
  });

  ipcMain.handle('dnp:list-win-printers', async () => {
    try {
      return await listWindowsPrinters();
    } catch (err) {
      logError('IPC', 'dnp:list-win-printers 執行失敗', err);
      throw err;
    }
  });

  ipcMain.handle('dnp:print-win-driver', async (_event, payload: WinDriverPrintOptions) => {
    try {
      return await printViaWindowsDriver(payload);
    } catch (err) {
      logError('IPC', 'dnp:print-win-driver 執行失敗', err);
      throw err;
    }
  });

  ipcMain.handle('dnp:get-logs', () => {
    return {
      logFilePath: getLogFilePath(),
      lines: getRecentLogs(),
    };
  });

  ipcMain.handle('dnp:open-log-folder', async () => {
    const logPath = getLogFilePath();
    const dir = path.dirname(logPath);
    logInfo('APP', '使用者開啟 Log 資料夾', { dir });
    const errMsg = await shell.openPath(dir);
    return { ok: !errMsg, path: dir, error: errMsg || undefined };
  });

  ipcMain.on('dnp:renderer-log', (_event, level: 'INFO' | 'WARN' | 'ERROR', msg: string, detail?: unknown) => {
    if (level === 'ERROR') logError('UI', msg, detail);
    else if (level === 'WARN') logWarn('UI', msg, detail);
    else logInfo('UI', msg, detail);
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  logInfo('APP', '所有視窗已關閉，準備結束程式');
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
