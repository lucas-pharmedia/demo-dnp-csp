import React, { useEffect, useState } from 'react';

type SizeKey = '4x6' | '3.5x5' | '5x7' | '5x5' | '2x6';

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

declare global {
  interface Window {
    dnpApi: {
      getStatus: () => Promise<PrinterStatus>;
      printImage: (payload: {
        rgbBuffer: Uint8Array;
        width: number;
        height: number;
        sizeKey: SizeKey;
        matte: boolean;
        copies: number;
      }) => Promise<{ ok: boolean; message: string }>;
    };
  }
}

export default function App() {
  const [status, setStatus] = useState<PrinterStatus>({
    connected: false,
    statusText: '偵測中...',
    isIdle: false,
    isPrinting: false,
    remainingSheets: -1,
  });
  const [sizeKey, setSizeKey] = useState<SizeKey>('4x6');
  const [matte, setMatte] = useState(false);
  const [gamma, setGamma] = useState(DEFAULT_COLOR_TUNING.gamma);
  const [brightness, setBrightness] = useState(DEFAULT_COLOR_TUNING.brightness);
  const [saturation, setSaturation] = useState(DEFAULT_COLOR_TUNING.saturation);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [log, setLog] = useState<string>('');

  // 每 2 秒偵測一次印表機狀態
  useEffect(() => {
    const fetchStatus = async () => {
      try {
        const res = await window.dnpApi.getStatus();
        setStatus(res);
      } catch {
        setStatus((prev) => ({ ...prev, connected: false, statusText: '無法取得狀態' }));
      }
    };
    fetchStatus();
    const timer = setInterval(fetchStatus, 2000);
    return () => clearInterval(timer);
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    setImageUrl(URL.createObjectURL(file));
    setLog('');
  };

  // 將圖片透過 Canvas 轉成 Windows BMP/DIB 24-bit (BGR) Buffer
  // 含直橫向自動旋轉 90 度、水平鏡像校正（對齊熱昇華印字頭方向）與色彩補償
  const convertToBgrBuffer = (
    url: string,
    targetW: number,
    targetH: number,
    gammaVal: number,
    brightnessVal: number,
    saturationVal: number
  ): Promise<Uint8Array> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas 初始化失敗'));

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);

        // 當原圖與目標紙張直橫方向不同時，自動旋轉 90 度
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

        // 預先建立 256 階 Gamma 查表，避免在像素迴圈中重複計算次方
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

        // 固定套用水平鏡像 + BGR 通道順序以符合 SendImageData 座標與格式
        for (let y = 0; y < targetH; y++) {
          for (let x = 0; x < targetW; x++) {
            const srcX = targetW - 1 - x;
            const srcIdx = (y * targetW + srcX) * 4;
            const dstIdx = (y * targetW + x) * 3;
            bgr[dstIdx] = gammaLut[rgba[srcIdx + 2]];     // B
            bgr[dstIdx + 1] = gammaLut[rgba[srcIdx + 1]]; // G
            bgr[dstIdx + 2] = gammaLut[rgba[srcIdx]];     // R
          }
        }
        resolve(bgr);
      };
      img.onerror = () => reject(new Error('圖片讀取失敗'));
      img.src = url;
    });
  };

  const handlePrint = async () => {
    if (!imageUrl) return;
    setIsSending(true);
    setLog('正在轉換影像並傳送至印表機...');
    try {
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
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setLog(`發生錯誤: ${msg}`);
    } finally {
      setIsSending(false);
    }
  };

  const currentSpec = SIZE_SPECS[sizeKey];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 flex flex-col items-center">
      <div className="w-full max-w-2xl space-y-6">
        {/* 頂部狀態列 */}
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
                剩餘相紙：{status.remainingSheets >= 0 ? `${status.remainingSheets} 張` : '--'}
              </div>
            </div>
          </div>
          <span className="text-xs px-2.5 py-1 rounded bg-slate-800 text-slate-300">
            DP-DS620 USB
          </span>
        </div>

        {/* 尺寸與覆膜設定 */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">1. 選擇列印尺寸</h2>
            <span className="text-xs text-sky-400">
              輸出像素：{currentSpec.width} × {currentSpec.height} px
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

        {/* 色彩補償微調（模擬驅動提亮與顯色） */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-200">2. 列印色彩補償</h2>
              <p className="text-xs text-slate-400">
                用來補償直連 USB 少了驅動 ICM 的亮度與飽和度落差（可與 Hot Folder 成品比對微調）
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
                onChange={(e) => setGamma( parseFloat(e.target.value) )}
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

        {/* 上傳與預覽區 */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-200">3. 上傳照片</h2>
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
            disabled={!imageUrl || !status.connected || isSending || status.isPrinting}
            className="w-full py-3 rounded-lg font-semibold text-sm bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 transition"
          >
            {isSending ? '傳送中...' : status.isPrinting ? '印表機列印中...' : '立即列印'}
          </button>

          {log && (
            <p className="text-xs text-center text-slate-300 pt-1">{log}</p>
          )}
        </div>
      </div>
    </div>
  );
}
