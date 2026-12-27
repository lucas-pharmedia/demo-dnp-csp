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
});
