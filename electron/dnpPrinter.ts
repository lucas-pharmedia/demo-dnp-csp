import koffi from 'koffi';
import path from 'path';
import { app } from 'electron';

// 已對齊 CspStat.h 實際定義
export const CSP_CONSTANTS = {
  // 機型代碼
  DS620_DEF: 20,

  // 解析度
  RESOLUTION300: 300,
  RESOLUTION334: 334,
  RESOLUTION600: 600,

  // SetMediaSize 紙張代碼
  CSP_L: 1,     // 3.5x5
  CSP_2L: 2,    // 5x7
  CSP_PC: 3,    // 4x6 (6x4)
  CSP_A5: 4,    // 6x8
  CSP_5x5: 10,  // 5x5

  // SetOvercoatFinish 保護膜效果
  OVERCOAT_FINISH_GLOSSY: 0,
  OVERCOAT_FINISH_MATTE1: 1,
  OVERCOAT_FINISH_FINEMATTE: 21,
  OVERCOAT_FINISH_LUSTER: 22,

  // SetCutterMode 裁切模式
  CUTTER_MODE_STANDARD: 0x00000000,   // 0
  CUTTER_MODE_NONSCRAP: 0x00000001,   // 1
  CUTTER_MODE_2INCHCUT: 0x00000078,   // 120

  // GetStatus 群組遮罩
  GROUP_USUALLY: 0x00010000,
  GROUP_SETTING: 0x00020000,
  GROUP_HARDWARE: 0x00040000,
  GROUP_SYSTEM: 0x00080000,
  GROUP_FLSHPROG: 0x00100000,

  // GetStatus 錯誤 / 逾時
  STATUS_ERROR: 0x80000000,
  CSPSTATUS_TIMEOUT: 0x80000001,

  // GetStatus 一般狀態 (GROUP_USUALLY)
  STATUS_USUALLY_IDLE: 0x00010001,
  STATUS_USUALLY_PRINTING: 0x00010002,
  STATUS_USUALLY_STANDSTILL: 0x00010004,
  STATUS_USUALLY_PAPER_END: 0x00010008,
  STATUS_USUALLY_RIBBON_END: 0x00010010,
  STATUS_USUALLY_COOLING: 0x00010020,
  STATUS_USUALLY_MOTCOOLING: 0x00010040,
  STATUS_USUALLY_STANDBY_MODE: 0x00010080,

  // GetStatus 設定與耗材異常 (GROUP_SETTING)
  STATUS_SETTING_COVER_OPEN: 0x00020001,
  STATUS_SETTING_PAPER_JAM: 0x00020002,
  STATUS_SETTING_RIBBON_ERR: 0x00020004,
  STATUS_SETTING_PAPER_ERR: 0x00020008,
  STATUS_SETTING_DATA_ERR: 0x00020010,
  STATUS_SETTING_SCRAPBOX_ERR: 0x00020020,
} as const;

const dllPath = app.isPackaged
  ? path.join(process.resourcesPath, 'CSPStat64.Dll')
  : path.join(process.cwd(), 'resources', 'CSPStat64.Dll');

const lib = koffi.load(dllPath);

// 函式原型已依 CspStat.h (APIENTRY = __stdcall) 校正
// Windows 64-bit 下 C 的 long 與 int 皆為 32-bit (int32)
const GetPrinterPortNum = lib.func('__stdcall', 'GetPrinterPortNum', 'int32', ['uint8 *', 'int32']);
const GetStatus = lib.func('__stdcall', 'GetStatus', 'int32', ['int32']);
const GetMediaCounter = lib.func('__stdcall', 'GetMediaCounter', 'int32', ['int32']);
const GetFreeBuffer = lib.func('__stdcall', 'GetFreeBuffer', 'int32', ['int32']);
const SetResolution = lib.func('__stdcall', 'SetResolution', 'int32', ['int32', 'int32']);
const SetMediaSize = lib.func('__stdcall', 'SetMediaSize', 'int32', ['int32', 'int32']);
const SetOvercoatFinish = lib.func('__stdcall', 'SetOvercoatFinish', 'int32', ['int32', 'uint32']);
const SetPQTY = lib.func('__stdcall', 'SetPQTY', 'int32', ['int32', 'int32']);
const SetCutterMode = lib.func('__stdcall', 'SetCutterMode', 'int32', ['int32', 'uint32']);
const SetFullCutterSetUp = lib.func('__stdcall', 'SetFullCutterSetUp', 'int32', ['int32', 'int32', 'int32', 'int32', 'int32']);
const SendImageData = lib.func('__stdcall', 'SendImageData', 'int32', ['int32', 'uint8 *', 'int32', 'int32', 'int32', 'int32']);

export interface PrinterStatusResult {
  connected: boolean;
  portIndex: number;
  deviceId?: number;
  statusCode?: number;
  statusText: string;
  isIdle: boolean;
  isPrinting: boolean;
  remainingSheets: number;
}

/**
 * 尋找已連線的印表機（優先配對 DS620_DEF = 20）
 */
function findConnectedPort(): { portIndex: number; deviceId: number } | null {
  const portArray = Buffer.alloc(10 * 2);
  const count = GetPrinterPortNum(portArray, portArray.length);
  if (count <= 0) return null;

  for (let i = 0; i < count; i++) {
    const deviceId = portArray[i * 2];
    if (deviceId === CSP_CONSTANTS.DS620_DEF) {
      return { portIndex: i, deviceId };
    }
  }
  return { portIndex: 0, deviceId: portArray[0] };
}

/**
 * 取得印表機即時狀態與剩餘張數
 */
export function getPrinterStatus(): PrinterStatusResult {
  const found = findConnectedPort();
  if (!found) {
    return {
      connected: false,
      portIndex: -1,
      statusText: '未偵測到 DNP 印表機 (請檢查 USB 連線)',
      isIdle: false,
      isPrinting: false,
      remainingSheets: -1,
    };
  }

  // GetStatus 回傳轉成無號 32 位元整數方便比對 hex
  const stat = GetStatus(found.portIndex) >>> 0;
  const remaining = GetMediaCounter(found.portIndex);

  let statusText = `狀態碼: 0x${stat.toString(16).padStart(8, '0')}`;
  let isIdle = false;
  let isPrinting = false;

  switch (stat) {
    case CSP_CONSTANTS.STATUS_USUALLY_IDLE:
      statusText = '待機中 (Idle)';
      isIdle = true;
      break;
    case CSP_CONSTANTS.STATUS_USUALLY_STANDBY_MODE:
      statusText = '省電待機中 (Standby，送印時約需 10 秒喚醒)';
      isIdle = true;
      break;
    case CSP_CONSTANTS.STATUS_USUALLY_PRINTING:
      statusText = '列印中 (Printing)';
      isPrinting = true;
      break;
    case CSP_CONSTANTS.STATUS_USUALLY_STANDSTILL:
      statusText = '暫停中 (Standstill)';
      break;
    case CSP_CONSTANTS.STATUS_USUALLY_PAPER_END:
      statusText = '缺紙 (Paper End)';
      break;
    case CSP_CONSTANTS.STATUS_USUALLY_RIBBON_END:
      statusText = '缺色帶 (Ribbon End)';
      break;
    case CSP_CONSTANTS.STATUS_USUALLY_COOLING:
      statusText = '印字頭降溫中 (Cooling)';
      break;
    case CSP_CONSTANTS.STATUS_USUALLY_MOTCOOLING:
      statusText = '馬達降溫中 (Motor Cooling)';
      break;
    case CSP_CONSTANTS.STATUS_SETTING_COVER_OPEN:
      statusText = '上蓋未關 (Cover Open)';
      break;
    case CSP_CONSTANTS.STATUS_SETTING_PAPER_JAM:
      statusText = '卡紙 (Paper Jam)';
      break;
    case CSP_CONSTANTS.STATUS_SETTING_RIBBON_ERR:
      statusText = '色帶異常 (Ribbon Error)';
      break;
    case CSP_CONSTANTS.STATUS_SETTING_PAPER_ERR:
      statusText = '相紙異常 (Paper Error)';
      break;
    case CSP_CONSTANTS.STATUS_SETTING_DATA_ERR:
      statusText = '影像資料異常 (Data Error)';
      break;
    case CSP_CONSTANTS.STATUS_SETTING_SCRAPBOX_ERR:
      statusText = '廢紙盒異常 / 未裝好 (Scrap Box Error)';
      break;
    case CSP_CONSTANTS.CSPSTATUS_TIMEOUT:
      statusText = '通訊逾時 (Timeout)';
      break;
    case CSP_CONSTANTS.STATUS_ERROR:
      statusText = '通訊錯誤 (Status Error)';
      break;
    default:
      if (stat & CSP_CONSTANTS.GROUP_HARDWARE) {
        statusText = `硬體異常 (0x${stat.toString(16)})`;
      } else if (stat & CSP_CONSTANTS.GROUP_SYSTEM) {
        statusText = `系統異常 (0x${stat.toString(16)})`;
      }
      break;
  }

  return {
    connected: true,
    portIndex: found.portIndex,
    deviceId: found.deviceId,
    statusCode: stat,
    statusText,
    isIdle,
    isPrinting,
    remainingSheets: remaining,
  };
}

export interface PrintJobOptions {
  rgbBuffer: Uint8Array;
  width: number;
  height: number;
  sizeKey: '4x6' | '3.5x5' | '5x7' | '5x5' | '2x6';
  matte?: boolean;
  copies?: number;
}

/**
 * 執行單張列印
 */
export function printRgbImage(options: PrintJobOptions): { ok: boolean; message: string } {
  const found = findConnectedPort();
  if (!found) {
    return { ok: false, message: '找不到已連線的印表機' };
  }

  const port = found.portIndex;

  // 1. 檢查可用緩衝區
  const freeBuf = GetFreeBuffer(port);
  if (freeBuf <= 0) {
    return { ok: false, message: '印表機緩衝區已滿，請稍後再試' };
  }

  // 2. 對應紙張代碼
  const mediaMap: Record<PrintJobOptions['sizeKey'], number> = {
    '3.5x5': CSP_CONSTANTS.CSP_L,
    '5x7': CSP_CONSTANTS.CSP_2L,
    '4x6': CSP_CONSTANTS.CSP_PC,
    '5x5': CSP_CONSTANTS.CSP_5x5,
    '2x6': CSP_CONSTANTS.CSP_PC, // 2x6 走 4x6 紙張 + 對切
  };
  const mediaCode = mediaMap[options.sizeKey];

  // 3. 設定解析度、覆膜、張數與紙張尺寸
  SetResolution(port, CSP_CONSTANTS.RESOLUTION300);
  SetOvercoatFinish(
    port,
    options.matte ? CSP_CONSTANTS.OVERCOAT_FINISH_MATTE1 : CSP_CONSTANTS.OVERCOAT_FINISH_GLOSSY
  );
  SetPQTY(port, options.copies ?? 1);

  if (SetMediaSize(port, mediaCode) <= 0) {
    return { ok: false, message: `紙張尺寸設定失敗 (請確認機內相紙是否支援 ${options.sizeKey})` };
  }

  // 4. 若選擇 2x6 拍貼條，設定為兩段 2.0 英吋裁切
  if (options.sizeKey === '2x6') {
    SetFullCutterSetUp(port, 20, 20, 0, 0);
  } else {
    SetCutterMode(port, CSP_CONSTANTS.CUTTER_MODE_STANDARD);
  }

  // 5. 傳送 RGB 24-bit 點陣資料並自動觸發列印
  const sent = SendImageData(
    port,
    Buffer.from(options.rgbBuffer),
    0,
    0,
    options.width,
    options.height
  );

  if (sent <= 0) {
    return { ok: false, message: 'SendImageData 傳送失敗' };
  }

  return { ok: true, message: '已送出列印指令！' };
}
