# DNP 拍貼機列印範例 (Electron + TypeScript + React + Tailwind)

本專案直接透過 `CSP_StatusAPI`（`CSPStat64.Dll`）經由 USB 查詢印表機狀態與傳送 RGB 24-bit 點陣影像列印，不需經過 Windows 印表機驅動程式或 Hot Folder。

## 環境準備與啟動步驟

1. **安裝套件**（需使用 64-bit Windows 與 64-bit Node.js / Electron）：
   ```bash
   npm install
   ```

2. **放入 DNP 官方 DLL**：
   將 DNP SDK 中的 `CSPStat64.Dll` 複製到 `resources/CSPStat64.Dll`。

3. **啟動開發模式**：
   ```bash
   npm run dev
   ```

## 尺寸與自動旋轉說明

- 原本存檔的成品（如 `1050×1500` 的 3.5×5 或 `1200×1800` 的 4×6）不需修改。
- 前端 `src/App.tsx` 內的 `convertToRgbBuffer` 會在送印前自動偵測直向照片並旋轉 90 度，縮放至 `300×300 dpi` 滿版像素（含出血範圍避免白邊）後轉為 RGB 24-bit Buffer 送出。
- 2×6 拍貼條會以 4×6 紙張尺寸送印，並透過 `SetFullCutterSetUp(port, 20, 20, 0, 0)` 自動對切。
