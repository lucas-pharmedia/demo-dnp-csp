using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Printing;
using System.IO;
using System.Runtime.InteropServices;

namespace DnpDriverPrint
{
    internal static class Program
    {
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalLock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GlobalUnlock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalFree(IntPtr hMem);

        private const int DM_ORIENTATION = 0x00000001;
        private const int DM_PRINTQUALITY = 0x00000400;
        private const int DM_YRESOLUTION = 0x00002000;
        private const int DM_ICMMETHOD = 0x02000000;

        private static int Main(string[] args)
        {
            try
            {
                if (args.Length > 0 && args[0] == "--list-printers")
                {
                    ListPrinters();
                    return 0;
                }

                var opts = ParseArgs(args);
                if (opts.ContainsKey("list-printers"))
                {
                    ListPrinters();
                    return 0;
                }

                string printerName = GetArg(opts, "printer", "");
                string imagePath = GetArg(opts, "image", "");
                string sizeKey = GetArg(opts, "size", "4x6");
                bool matte = GetArg(opts, "matte", "0") == "1";
                int icmMethod = int.Parse(GetArg(opts, "icm", "2")); // 2 = ON, 1 = OFF
                int dpi = int.Parse(GetArg(opts, "dpi", "300"));
                short copies = short.Parse(GetArg(opts, "copies", "1"));

                if (string.IsNullOrEmpty(imagePath) || !File.Exists(imagePath))
                {
                    Console.Error.WriteLine("找不到影像檔案: " + imagePath);
                    return 2;
                }

                if (string.IsNullOrEmpty(printerName))
                {
                    printerName = FindDnpPrinter();
                }

                if (string.IsNullOrEmpty(printerName))
                {
                    Console.Error.WriteLine("找不到已安裝的 DP-DS620 / DNP Windows 印表機，請先確認已安裝官方驅動程式。");
                    return 3;
                }

                PrintViaDriver(printerName, imagePath, sizeKey, matte, icmMethod, dpi, copies);
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("列印發生例外錯誤: " + ex.Message);
                Console.Error.WriteLine(ex.StackTrace);
                return 1;
            }
        }

        private static Dictionary<string, string> ParseArgs(string[] args)
        {
            var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i].StartsWith("--"))
                {
                    string key = args[i].Substring(2);
                    if (i + 1 < args.Length && !args[i + 1].StartsWith("--"))
                    {
                        dict[key] = args[i + 1];
                        i++;
                    }
                    else
                    {
                        dict[key] = "1";
                    }
                }
            }
            return dict;
        }

        private static string GetArg(Dictionary<string, string> opts, string key, string defaultVal)
        {
            string val;
            return opts.TryGetValue(key, out val) ? val : defaultVal;
        }

        private static string EscapeJson(string s)
        {
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
        }

        private static void ListPrinters()
        {
            var names = new List<string>();
            foreach (string p in PrinterSettings.InstalledPrinters)
            {
                names.Add("\"" + EscapeJson(p) + "\"");
            }
            Console.WriteLine("[" + string.Join(",", names.ToArray()) + "]");
        }

        private static string FindDnpPrinter()
        {
            foreach (string p in PrinterSettings.InstalledPrinters)
            {
                if (p.IndexOf("DS620", StringComparison.OrdinalIgnoreCase) >= 0)
                    return p;
            }
            foreach (string p in PrinterSettings.InstalledPrinters)
            {
                if (p.IndexOf("DNP", StringComparison.OrdinalIgnoreCase) >= 0)
                    return p;
            }
            return "";
        }

        private static PaperSize FindPaperSize(PrinterSettings settings, string sizeKey)
        {
            string[] keywords;
            switch (sizeKey)
            {
                case "3.5x5":
                    keywords = new[] { "5x3.5", "3.5x5", "L" };
                    break;
                case "5x7":
                    keywords = new[] { "5x7", "7x5", "2L" };
                    break;
                case "5x5":
                    keywords = new[] { "5x5" };
                    break;
                case "4x6":
                case "2x6":
                default:
                    keywords = new[] { "6x4", "4x6", "PC" };
                    break;
            }

            foreach (string kw in keywords)
            {
                foreach (PaperSize ps in settings.PaperSizes)
                {
                    if (ps.PaperName.IndexOf(kw, StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        return ps;
                    }
                }
            }
            return null;
        }

        private static void PrintViaDriver(
            string printerName,
            string imagePath,
            string sizeKey,
            bool matte,
            int icmMethod,
            int dpi,
            short copies)
        {
            using (var img = Image.FromFile(imagePath))
            using (var pd = new PrintDocument())
            {
                pd.DocumentName = "DNP_Photobooth_" + DateTime.Now.ToString("yyyyMMdd_HHmmss");
                pd.PrinterSettings.PrinterName = printerName;
                if (!pd.PrinterSettings.IsValid)
                {
                    throw new InvalidOperationException("無效的印表機名稱: " + printerName);
                }

                pd.PrinterSettings.Copies = copies;
                pd.DefaultPageSettings.Margins = new Margins(0, 0, 0, 0);

                PaperSize matchedPaper = FindPaperSize(pd.PrinterSettings, sizeKey);
                if (matchedPaper != null)
                {
                    pd.DefaultPageSettings.PaperSize = matchedPaper;
                    Console.WriteLine("[INFO] 選擇紙張: " + matchedPaper.PaperName + " (" + matchedPaper.Width + "x" + matchedPaper.Height + ")");
                }
                else
                {
                    Console.WriteLine("[WARN] 找不到完全符合 " + sizeKey + " 的驅動紙張名稱，將使用預設紙張");
                }

                // 依規格設定紙張方向：5x7 為直向 (Portrait)，4x6 / 3.5x5 / 2x6 為橫向 (Landscape)
                bool wantLandscape = (sizeKey == "4x6" || sizeKey == "3.5x5" || sizeKey == "2x6");
                pd.DefaultPageSettings.Landscape = wantLandscape;

                // 取得並修改 DEVMODEW 結構 (含 Public domain ICM/DPI 與 Private domain MSFT 區塊)
                IntPtr hDevMode = pd.PrinterSettings.GetHdevmode(pd.DefaultPageSettings);
                try
                {
                    IntPtr pDevMode = GlobalLock(hDevMode);
                    try
                    {
                        short dmSize = Marshal.ReadInt16(pDevMode, 68);
                        short dmDriverExtra = Marshal.ReadInt16(pDevMode, 70);
                        int totalSize = dmSize + dmDriverExtra;

                        int dmFields = Marshal.ReadInt32(pDevMode, 72);
                        dmFields |= DM_ORIENTATION | DM_PRINTQUALITY | DM_YRESOLUTION | DM_ICMMETHOD;
                        Marshal.WriteInt32(pDevMode, 72, dmFields);

                        // dmOrientation: 1 = Vertical (Portrait), 2 = Horizontal (Landscape)
                        Marshal.WriteInt16(pDevMode, 76, (short)(wantLandscape ? 2 : 1));
                        // dmPrintQuality & dmYResolution: 300 or 600 dpi
                        Marshal.WriteInt16(pDevMode, 90, (short)dpi);
                        Marshal.WriteInt16(pDevMode, 96, (short)dpi);
                        // dmICMMethod: 1 = OFF, 2 = ON
                        if (dmSize >= 192)
                        {
                            Marshal.WriteInt32(pDevMode, 188, icmMethod);
                        }

                        // 搜尋 Private domain 標頭 "MSFT" (依據 PrintSettings_E_D.pdf)
                        byte[] buf = new byte[totalSize];
                        Marshal.Copy(pDevMode, buf, 0, totalSize);

                        int msftIndex = -1;
                        for (int i = dmSize; i <= buf.Length - 4; i++)
                        {
                            if (buf[i] == (byte)'M' && buf[i + 1] == (byte)'S' && buf[i + 2] == (byte)'F' && buf[i + 3] == (byte)'T')
                            {
                                msftIndex = i;
                                break;
                            }
                        }

                        if (msftIndex >= 4)
                        {
                            int privStart = msftIndex - 4; // OemExStrSize 在 MSFT 前 4 bytes
                            // OemBorder (+12): 0 = 無邊 (Borderless)
                            if (privStart + 16 <= totalSize)
                                Marshal.WriteInt32(pDevMode, privStart + 12, 0);
                            // OemOvercoatFinish (+108): 0 = Gloss, 1 = Matte
                            if (privStart + 112 <= totalSize)
                                Marshal.WriteInt32(pDevMode, privStart + 108, matte ? 1 : 0);
                            // OemCut2inch (+120): 0 = Normal cut, 1 = 2inch cut
                            if (privStart + 124 <= totalSize)
                                Marshal.WriteInt32(pDevMode, privStart + 120, sizeKey == "2x6" ? 1 : 0);

                            Console.WriteLine("[INFO] 已套用 DEVMODEW Private domain (MSFT@" + msftIndex + ", ICM=" + icmMethod + ", Matte=" + (matte ? 1 : 0) + ", 2inchCut=" + (sizeKey == "2x6" ? 1 : 0) + ")");
                        }
                        else
                        {
                            Console.WriteLine("[WARN] 未在 DEVMODEW 找到 MSFT 標頭，僅套用 Public domain (ICM=" + icmMethod + ")");
                        }
                    }
                    finally
                    {
                        GlobalUnlock(hDevMode);
                    }

                    pd.PrinterSettings.SetHdevmode(hDevMode);
                    pd.DefaultPageSettings.SetHdevmode(hDevMode);
                }
                finally
                {
                    GlobalFree(hDevMode);
                }

                pd.PrintController = new StandardPrintController();
                pd.PrintPage += (sender, ev) =>
                {
                    Graphics g = ev.Graphics;
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;

                    Rectangle bounds = ev.PageBounds;
                    bool pageIsLandscape = bounds.Width > bounds.Height;
                    bool imgIsLandscape = img.Width > img.Height;

                    Image drawImg = img;
                    bool needDisposeRotated = false;
                    if (pageIsLandscape != imgIsLandscape && sizeKey != "5x5")
                    {
                        drawImg = (Image)img.Clone();
                        drawImg.RotateFlip(RotateFlipType.Rotate90FlipNone);
                        needDisposeRotated = true;
                    }

                    try
                    {
                        // 滿版裁切填滿 (Cover)
                        float scale = Math.Max((float)bounds.Width / drawImg.Width, (float)bounds.Height / drawImg.Height);
                        float drawW = drawImg.Width * scale;
                        float drawH = drawImg.Height * scale;
                        float dx = bounds.X + (bounds.Width - drawW) / 2f;
                        float dy = bounds.Y + (bounds.Height - drawH) / 2f;
                        g.DrawImage(drawImg, dx, dy, drawW, drawH);
                    }
                    finally
                    {
                        if (needDisposeRotated) drawImg.Dispose();
                    }
                    ev.HasMorePages = false;
                };

                Console.WriteLine("[INFO] 正在透過 Windows 驅動程式送印至: " + printerName);
                pd.Print();
                Console.WriteLine("[OK] 已成功送入 Windows 列印佇列 (Spooler)");
            }
        }
    }
}
