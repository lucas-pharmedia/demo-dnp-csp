import React, { useCallback, useEffect, useState } from 'react';

type SizeKey = '4x6' | '3.5x5' | '5x7' | '5x5' | '2x6';
type PrintMode = 'win-driver' | 'direct-dll';

interface SizeSpec {
  label: string;
  width: number;
  height: number;
  hint: string;
}

const SIZE_SPECS: Record<SizeKey, SizeSpec> = {
  '4x6':   { label: '4×6 (PC)',     width: 1844, height: 1240, hint: '標準 4×6 相紙（直向照片會自動旋轉）' },
  '3.5x5': { label: '3.5×5 (L)',    width: 1548, height: 1088, hint: 'L 尺寸相紙（直向照片會自動旋轉）' },
  '5x7':   { label: '5×7 (2L)',     width: 1548, height: 2138, hint: '2L 大尺寸（橫向照片會自動旋轉）' },
  '5x5':   { label: '5×5 方形',     width: 1548, height: 1540, hint: 'DP-DS620 專用方形' },
  '2x6':   { label: '2×6 拍貼雙條', width: 1844, height: 1240, hint: '以 4×6 滿版對切成兩條 2×6' },
};

const DEFAULT_COLOR_TUNING = {
  gamma: 1.2,
  brightness: 1.05,
  saturation: 1.1,
};

interface PrinterStatus {
  connected: boolean;
  statusText: string;
  isIdle: boolean;
  isPrinting: boolean;
  remainingSheets: number;
}

interface LogsResponse {
  logFilePath: string;
  lines: string[];
}

interface WinPrinterListResponse {
  ok: boolean;
  printers: string[];
  recommended: string;
  message?: string;
}

declare global {
  interface Window {
    dnpApi?: {
      getStatus: () => Promise<PrinterStatus>;
      printImage: (payload: {
        rgbBuffer: Uint8Array;
        width: number;
        height: number;
        sizeKey: SizeKey;
        matte: boolean;
        copies: number;
      }) => Promise<{ ok: boolean; message: string }>;
      listWinPrinters: () => Promise<WinPrinterListResponse>;
      printWinDriver: (payload: {
        imageBytes: Uint8Array;
        ext?: string;
        printerName?: string;
        sizeKey: SizeKey;
        matte?: boolean;
        icmEnabled?: boolean;
        dpi?: 300 | 600;
        copies?: number;
      }) => Promise<{ ok: boolean; message: string }>;
      getLogs: () => Promise<LogsResponse>;
      openLogFolder: () => Promise<{ ok: boolean; path: string; error?: string }>;
      logRenderer: (level: 'INFO' | 'WARN' | 'ERROR', message: string, detail?: unknown) => void;
    };
  }
}

export default function App() {
  const apiReady = typeof window !== 'undefined' && Boolean(window.dnpApi);

  const [status, setStatus] = useState<PrinterStatus>({
    connected: false,
    statusText: apiReady ? '偵測中...' : 'Preload API 未載入 (請查看 app.log)',
    isIdle: false,
    isPrinting: false,
    remainingSheets: -1,
  });

  const [printMode, setPrintMode] = useState<PrintMode>('win-driver');
  const [sizeKey, setSizeKey] = useState<SizeKey>('4x6');
  const [matte, setMatte] = useState(false);

  // Windows 驅動列印設定 (DEVMODEW)
  const [winPrinters, setWinPrinters] = useState<string[]>([]);
  const [selectedPrinter, setSelectedPrinter] = useState<string>('');
  const [icmEnabled, setIcmEnabled] = useState(true);
  const [dpi, setDpi] = useState<300 | 600>(300);
  const [printerLoadMsg, setPrinterLoadMsg] = useState<string>('');

  // Status DLL 直連補償設定
  const [gamma, setGamma] = useState(DEFAULT_COLOR_TUNING.gamma);
  const [brightness, setBrightness] = useState(DEFAULT_COLOR_TUNING.brightness);
  const [saturation, setSaturation] = useState(DEFAULT_COLOR_TUNING.saturation);

  // 上傳的圖檔
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [log, setLog] = useState<string>('');

  // 診斷日誌面板
  const [showLogs, setShowLogs] = useState(false);
  const [logFilePath, setLogFilePath] = useState('');
  const [recentLogs, setRecentLogs] = useState<string[]>([]);

  const reportUiLog = useCallback((level: 'INFO' | 'WARN' | 'ERROR', msg: string, detail?: unknown) => {
    try {
      window.dnpApi?.logRenderer(level, msg, detail);
    } catch {
      // ignore
    }
  }, []);

  const refreshLogs = useCallback(async () => {
    if (!window.dnpApi) return;
    try {
      const res = await window.dnpApi.getLogs();
      setLogFilePath(res.logFilePath);
      setRecentLogs(res.lines);
    } catch (err) {
      reportUiLog('ERROR', '讀取診斷日誌失敗', err instanceof Error ? err.message : String(err));
    }
  }, [reportUiLog]);

  const refreshWinPrinters = useCallback(async () => {
    if (!window.dnpApi) return;
    setPrinterLoadMsg('正在掃描 Windows 印表機...');
    try {
      const res = await window.dnpApi.listWinPrinters();
      if (res.ok) {
        setWinPrinters(res.printers);
        if (res.recommended && !selectedPrinter) {
          setSelectedPrinter(res.recommended);
        }
        setPrinterLoadMsg(
          res.printers.length > 0
            ? `已找到 ${res.printers.length} 台印表機`
            : '未找到 Windows 印表機，請確認已安裝官方驅動'
        );
      } else {
        setPrinterLoadMsg(`掃描失敗: ${res.message || '未知錯誤'}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPrinterLoadMsg(`掃描失敗: ${msg}`);
    }
  }, [selectedPrinter]);

  // 捕捉渲染層未處理錯誤並轉發至 app.log
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      reportUiLog('ERROR', `window.onerror: ${event.message}`, {
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      });
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      reportUiLog('ERROR', 'unhandledrejection', String(event.reason));
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, [reportUiLog]);

  // 啟動時掃描 Windows 印表機清單
  useEffect(() => {
    if (!apiReady) return;
    refreshWinPrinters();
  }, [apiReady, refreshWinPrinters]);

  // 每 2 秒透過 Status DLL 偵測一次印表機狀態與剩餘張數
  useEffect(() => {
    if (!apiReady) return;

    const fetchStatus = async () => {
      try {
        const res = await window.dnpApi!.getStatus();
        setStatus(res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        reportUiLog('ERROR', '輪詢 getStatus 失敗', msg);
        setStatus((prev) => ({ ...prev, connected: false, statusText: `無法取得狀態 (${msg})` }));
      }
    };
    fetchStatus();
    const timer = setInterval(fetchStatus, 2000);
    return () => clearInterval(timer);
  }, [apiReady, reportUiLog]);

  useEffect(() => {
    if (showLogs) {
      refreshLogs();
    }
  }, [showLogs, refreshLogs]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    setSelectedFile(file);
    setImageUrl(URL.createObjectURL(file));
    setLog('');
    reportUiLog('INFO', '使用者選擇照片', {
      name: file.name,
      sizeBytes: file.size,
      type: file.type,
    });
  };

  // 將圖片透過 Canvas 轉成 Windows BMP/DIB 24-bit (BGR) Buffer (僅供 Status DLL 直連模式使用)
  const convertToBgrBuffer = (
    url: string,
    targetW: number,
    targetH: number,
    gammaVal: number,
    brightnessVal: number,
    saturationVal: number
  ): Promise<Uint8Array> => {
    return new Promise((resolve, reject) => {
      const start = performance.now();
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas 初始化失敗'));

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);

        const isImgPortrait = img.height > img.width;
        const isTargetLandscape = targetW > targetH;
        const isImgLandscape = img.width > img.height;
        const isTargetPortrait = targetH > targetW;
        const needRotate =
          (isImgPortrait && isTargetLandscape) ||
          (isImgLandscape && isTargetPortrait);

        ctx.save();
        ctx.filter = `brightness(${brightnessVal}) saturate(${saturationVal})`;
        if (needRotate) {
          ctx.translate(targetW / 2, targetH / 2);
          ctx.rotate(Math.PI / 2);
          const scale = Math.max(targetH / img.width, targetW / img.height);
          const drawW = img.width * scale;
          const drawH = img.height * scale;
          ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
        } else {
          const scale = Math.max(targetW / img.width, targetH / img.height);
          const drawW = img.width * scale;
          const drawH = img.height * scale;
          const dx = (targetW - drawW) / 2;
          const dy = (targetH - drawH) / 2;
          ctx.drawImage(img, dx, dy, drawW, drawH);
        }
        ctx.restore();

        const gammaLut = new Uint8Array(256);
        const invGamma = 1 / gammaVal;
        for (let i = 0; i < 256; i++) {
          gammaLut[i] = Math.min(
            255,
            Math.max(0, Math.round(255 * Math.pow(i / 255, invGamma)))
          );
        }

        const rgba = ctx.getImageData(0, 0, targetW, targetH).data;
        const bgr = new Uint8Array(targetW * targetH * 3);

        for (let y = 0; y < targetH; y++) {
          for (let x = 0; x < targetW; x++) {
            const srcX = targetW - 1 - x;
            const srcIdx = (y * targetW + srcX) * 4;
            const dstIdx = (y * targetW + x) * 3;
            bgr[dstIdx] = gammaLut[rgba[srcIdx + 2]];
            bgr[dstIdx + 1] = gammaLut[rgba[srcIdx + 1]];
            bgr[dstIdx + 2] = gammaLut[rgba[srcIdx]];
          }
        }

        const elapsedMs = Math.round(performance.now() - start);
        reportUiLog('INFO', '影像轉檔完成 (Status DLL)', {
          imgWidth: img.width,
          imgHeight: img.height,
          targetW,
          targetH,
          needRotate,
          gammaVal,
          brightnessVal,
          saturationVal,
          elapsedMs,
        });
        resolve(bgr);
      };
      img.onerror = () => reject(new Error('圖片讀取失敗'));
      img.src = url;
    });
  };

  const handlePrint = async () => {
    if (!imageUrl || !selectedFile || !window.dnpApi) return;
    setIsSending(true);
    try {
      if (printMode === 'win-driver') {
        setLog('正在透過 Windows 驅動程式 (DEVMODEW + ICM) 送印...');
        const buf = new Uint8Array(await selectedFile.arrayBuffer());
        const ext = selectedFile.name.split('.').pop() || 'jpg';
        const res = await window.dnpApi.printWinDriver({
          imageBytes: buf,
          ext,
          printerName: selectedPrinter || undefined,
          sizeKey,
          matte,
          icmEnabled,
          dpi,
          copies: 1,
        });
        setLog(res.message);
      } else {
        setLog('正在轉換影像並透過 Status DLL 送印...');
        const spec = SIZE_SPECS[sizeKey];
        const rgbBuffer = await convertToBgrBuffer(
          imageUrl,
          spec.width,
          spec.height,
          gamma,
          brightness,
          saturation
        );
        const res = await window.dnpApi.printImage({
          rgbBuffer,
          width: spec.width,
          height: spec.height,
          sizeKey,
          matte,
          copies: 1,
        });
        setLog(res.message);
      }
      if (showLogs) {
        refreshLogs();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      reportUiLog('ERROR', 'handlePrint 發生例外', msg);
      setLog(`發生錯誤: ${msg}`);
    } finally {
      setIsSending(false);
    }
  };

  const currentSpec = SIZE_SPECS[sizeKey];
  const canPrint =
    Boolean(imageUrl) &&
    apiReady &&
    !isSending &&
    !status.isPrinting &&
    (printMode === 'win-driver' ? Boolean(selectedPrinter || winPrinters.length > 0) : status.connected);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 flex flex-col items-center">
      <div className="w-full max-w-2xl space-y-5">
        {!apiReady && (
          <div className="bg-red-950/70 border border-red-700 rounded-xl p-4 text-xs text-red-200">
            無法存取 Electron Preload API（window.dnpApi 未定義），請確認 preload.js 是否正確編譯並查看 app.log。
          </div>
        )}

        {/* 頂部狀態列 (持續透過 Status DLL 監控耗材與機況) */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span
              className={`h-3 w-3 rounded-full ${
                !status.connected
                  ? 'bg-red-500'
                  : status.isPrinting
                  ? 'bg-amber-400 animate-pulse'
                  : status.isIdle
                  ? 'bg-emerald-400'
                  : 'bg-orange-500'
              }`}
            />
            <div>
              <div className="text-sm font-semibold">{status.statusText}</div>
              <div className="text-xs text-slate-400">
                剩餘相紙：{status.remainingSheets >= 0 ? `${status.remainingSheets} 張` : '--'}（Status DLL 即時監控）
              </div>
            </div>
          </div>
          <span className="text-xs px-2.5 py-1 rounded bg-slate-800 text-slate-300">
            DP-DS620 USB
          </span>
        </div>

        {/* 列印路徑選擇 */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">1. 選擇列印路徑</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              onClick={() => setPrintMode('win-driver')}
              className={`p-3 rounded-lg border text-left transition ${
                printMode === 'win-driver'
                  ? 'bg-sky-950/60 border-sky-500 text-white'
                  : 'bg-slate-800/60 border-slate-700 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <div className="text-xs font-semibold flex items-center justify-between">
                <span>Windows 驅動程式 (推薦)</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-600/30 text-emerald-300">
                  與 Hot Folder 同色
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1">
                透過 DEVMODEW 開啟驅動 ICM 色彩管理，免開 Hot Folder。
              </p>
            </button>

            <button
              onClick={() => setPrintMode('direct-dll')}
              className={`p-3 rounded-lg border text-left transition ${
                printMode === 'direct-dll'
                  ? 'bg-sky-950/60 border-sky-500 text-white'
                  : 'bg-slate-800/60 border-slate-700 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <div className="text-xs font-semibold">Status DLL 直連 (SendImageData)</div>
              <p className="text-[11px] text-slate-400 mt-1">
                繞過 Windows 驅動直接送出 24-bit 點陣資料，需自行微調色彩。
              </p>
            </button>
          </div>
        </div>

        {/* 尺寸與覆膜設定 */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">2. 選擇列印尺寸與質感</h2>
            <span className="text-xs text-sky-400">
              建議解析度：{currentSpec.width} × {currentSpec.height} px
            </span>
          </div>

          <div className="grid grid-cols-5 gap-2">
            {(Object.keys(SIZE_SPECS) as SizeKey[]).map((key) => (
              <button
                key={key}
                onClick={() => setSizeKey(key)}
                className={`py-2 px-2 rounded-lg text-xs font-medium border transition ${
                  sizeKey === key
                    ? 'bg-sky-600 border-sky-500 text-white'
                    : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {SIZE_SPECS[key].label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
            <span className="text-xs text-slate-400">{currentSpec.hint}</span>
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={matte}
                onChange={(e) => setMatte(e.target.checked)}
                className="rounded border-slate-600"
              />
              霧面保護膜 (Matte)
            </label>
          </div>
        </div>

        {/* 依模式顯示對應設定 */}
        {printMode === 'win-driver' ? (
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-200">3. Windows 驅動設定 (DEVMODEW)</h2>
              <button
                onClick={refreshWinPrinters}
                className="px-2.5 py-1 rounded text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
              >
                重新掃描印表機
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <label className="sm:col-span-2 space-y-1">
                <span className="text-xs text-slate-400">目標 Windows 印表機</span>
                <select
                  value={selectedPrinter}
                  onChange={(e) => setSelectedPrinter(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200"
                >
                  {winPrinters.length === 0 ? (
                    <option value="">（未偵測到印表機）</option>
                  ) : (
                    winPrinters.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))
                  )}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-xs text-slate-400">列印解析度</span>
                <select
                  value={dpi}
                  onChange={(e) => setDpi(Number(e.target.value) as 300 | 600)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200"
                >
                  <option value={300}>300 dpi (高速)</option>
                  <option value={600}>600 dpi (高畫質)</option>
                </select>
              </label>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-slate-500">{printerLoadMsg}</span>
              <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={icmEnabled}
                  onChange={(e) => setIcmEnabled(e.target.checked)}
                  className="rounded border-slate-600"
                />
                啟用驅動 ICM 色彩管理 (dmICMMethod = 2)
              </label>
            </div>
          </div>
        ) : (
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-200">3. 直連色彩補償</h2>
                <p className="text-xs text-slate-400">
                  用於調整直連 USB 少了驅動 ICM 的整體明暗與濃淡
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    setGamma(DEFAULT_COLOR_TUNING.gamma);
                    setBrightness(DEFAULT_COLOR_TUNING.brightness);
                    setSaturation(DEFAULT_COLOR_TUNING.saturation);
                  }}
                  className="px-2.5 py-1 rounded text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
                >
                  建議值
                </button>
                <button
                  onClick={() => {
                    setGamma(1.0);
                    setBrightness(1.0);
                    setSaturation(1.0);
                  }}
                  className="px-2.5 py-1 rounded text-xs bg-slate-800 hover:bg-slate-700 text-slate-400 border border-slate-700"
                >
                  原圖 (1.0)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
              <label className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-300">Gamma 提亮</span>
                  <span className="text-sky-400 font-mono">{gamma.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min="0.80"
                  max="1.60"
                  step="0.02"
                  value={gamma}
                  onChange={(e) => setGamma(parseFloat(e.target.value))}
                  className="w-full accent-sky-500"
                />
              </label>

              <label className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-300">亮度 Brightness</span>
                  <span className="text-sky-400 font-mono">{Math.round(brightness * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0.80"
                  max="1.40"
                  step="0.02"
                  value={brightness}
                  onChange={(e) => setBrightness(parseFloat(e.target.value))}
                  className="w-full accent-sky-500"
                />
              </label>

              <label className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-300">飽和度 Saturation</span>
                  <span className="text-sky-400 font-mono">{Math.round(saturation * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0.80"
                  max="1.50"
                  step="0.02"
                  value={saturation}
                  onChange={(e) => setSaturation(parseFloat(e.target.value))}
                  className="w-full accent-sky-500"
                />
              </label>
            </div>
          </div>
        )}

        {/* 上傳與預覽區 */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-200">4. 上傳照片並送印</h2>
          <input
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            className="block w-full text-xs text-slate-400 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:bg-slate-800 file:text-slate-200 hover:file:bg-slate-700"
          />

          {imageUrl && (
            <div className="bg-slate-950 rounded-lg p-3 flex justify-center border border-slate-800">
              <img
                src={imageUrl}
                alt="Preview"
                className="max-h-72 object-contain rounded"
              />
            </div>
          )}

          <button
            onClick={handlePrint}
            disabled={!canPrint}
            className="w-full py-3 rounded-lg font-semibold text-sm bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 transition"
          >
            {isSending
              ? '傳送中...'
              : status.isPrinting
              ? '印表機列印中...'
              : printMode === 'win-driver'
              ? '透過 Windows 驅動列印 (ICM)'
              : '透過 Status DLL 直接列印'}
          </button>

          {log && (
            <p className="text-xs text-center text-slate-300 pt-1">{log}</p>
          )}
        </div>

        {/* 診斷日誌面板 */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <button
              onClick={() => setShowLogs((v) => !v)}
              className="text-xs font-medium text-slate-300 hover:text-white flex items-center gap-2"
            >
              <span>{showLogs ? '▼' : '▶'}</span>
              <span>診斷日誌 (app.log)</span>
            </button>
            <div className="flex items-center gap-2">
              {showLogs && (
                <button
                  onClick={refreshLogs}
                  className="px-2.5 py-1 rounded text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
                >
                  重新整理
                </button>
              )}
              <button
                onClick={() => window.dnpApi?.openLogFolder()}
                disabled={!apiReady}
                className="px-2.5 py-1 rounded text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 disabled:opacity-50"
              >
                開啟 Log 資料夾
              </button>
            </div>
          </div>

          {showLogs && (
            <div className="space-y-2">
              {logFilePath && (
                <div className="text-[11px] text-slate-400 font-mono break-all">
                  檔案位置：{logFilePath}
                </div>
              )}
              <pre className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-[11px] text-slate-300 font-mono max-h-60 overflow-auto whitespace-pre-wrap break-all">
                {recentLogs.length > 0 ? recentLogs.join('\n') : '目前尚無日誌紀錄'}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
