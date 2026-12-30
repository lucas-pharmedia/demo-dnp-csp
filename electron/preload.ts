import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('dnpApi', {
  getStatus: () => ipcRenderer.invoke('dnp:get-status'),
  printImage: (payload: {
    rgbBuffer: Uint8Array;
    width: number;
    height: number;
    sizeKey: '4x6' | '3.5x5' | '5x7' | '5x5' | '2x6';
    matte?: boolean;
    copies?: number;
  }) => ipcRenderer.invoke('dnp:print-image', payload),
  listWinPrinters: () => ipcRenderer.invoke('dnp:list-win-printers'),
  printWinDriver: (payload: {
    imageBytes: Uint8Array;
    ext?: string;
    printerName?: string;
    sizeKey: '4x6' | '3.5x5' | '5x7' | '5x5' | '2x6';
    matte?: boolean;
    icmEnabled?: boolean;
    dpi?: 300 | 600;
    copies?: number;
  }) => ipcRenderer.invoke('dnp:print-win-driver', payload),
  getLogs: () => ipcRenderer.invoke('dnp:get-logs'),
  openLogFolder: () => ipcRenderer.invoke('dnp:open-log-folder'),
  logRenderer: (level: 'INFO' | 'WARN' | 'ERROR', message: string, detail?: unknown) =>
    ipcRenderer.send('dnp:renderer-log', level, message, detail),
});
