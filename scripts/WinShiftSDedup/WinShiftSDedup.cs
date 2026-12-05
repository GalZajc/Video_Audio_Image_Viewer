using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading;
using System.Windows.Forms;
using Windows.ApplicationModel.DataTransfer;
using Windows.Foundation;
using Windows.Storage.Streams;

namespace WinShiftSDedup
{
    static class Program
    {
        const int WM_CLIPBOARDUPDATE = 0x031D;
        const string MutexName = "Local\\WinShiftSDedup_SingleInstance_v1";
        const double MaxPairDeltaSeconds = 5.0;

        [DllImport("user32.dll", SetLastError = true)]
        static extern bool AddClipboardFormatListener(IntPtr hwnd);

        [DllImport("user32.dll", SetLastError = true)]
        static extern bool RemoveClipboardFormatListener(IntPtr hwnd);

        static string LogPath;
        static readonly object LogLock = new object();

        static void Log(string msg)
        {
            string line = string.Format("[{0:yyyy-MM-dd HH:mm:ss.fff}] {1}", DateTime.Now, msg);
            try
            {
                lock (LogLock)
                {
                    // Simple log rotation at 256 KB
                    if (File.Exists(LogPath) && new FileInfo(LogPath).Length > 262144)
                    {
                        string bak = LogPath + ".old";
                        if (File.Exists(bak)) File.Delete(bak);
                        File.Move(LogPath, bak);
                    }
                    File.AppendAllText(LogPath, line + Environment.NewLine);
                }
            }
            catch { }
        }

        static T WaitOp<T>(IAsyncOperation<T> op)
        {
            var ev = new ManualResetEventSlim(false);
            op.Completed = (info, status) => ev.Set();
            ev.Wait();
            return op.GetResults();
        }

        static uint WaitLoad(DataReaderLoadOperation op)
        {
            var ev = new ManualResetEventSlim(false);
            op.Completed = (info, status) => ev.Set();
            ev.Wait();
            return op.GetResults();
        }

        static byte[] ReadBitmapBytes(ClipboardHistoryItem item)
        {
            var r = WaitOp(item.Content.GetBitmapAsync());
            using (var s = WaitOp(r.OpenReadAsync()))
            {
                uint sz = (uint)s.Size;
                if (sz < 54) return null;
                var dr = new DataReader(s.GetInputStreamAt(0));
                try
                {
                    uint loaded = WaitLoad(dr.LoadAsync(sz));
                    var b = new byte[loaded];
                    dr.ReadBytes(b);
                    return b;
                }
                finally
                {
                    dr.Dispose();
                }
            }
        }

        static bool IsBitmapOnly(ClipboardHistoryItem item)
        {
            var fmts = item.Content.AvailableFormats;
            return fmts.Count == 1 && fmts[0] == StandardDataFormats.Bitmap;
        }

        // Returns true ONLY if bNewer and bOlder are 32/24bpp BMPs that are byte-for-byte
        // identical except offsets 38..39 and 42..43 where one has XPPM/YPPM=0 and the other 3780.
        static bool IsSnippingToolFlushDuplicate(byte[] bNewer, byte[] bOlder, out string reason)
        {
            reason = null;
            if (bNewer == null || bOlder == null) { reason = "null"; return false; }
            if (bNewer.Length != bOlder.Length || bNewer.Length < 54) { reason = "len"; return false; }
            if (bNewer[0] != (byte)'B' || bNewer[1] != (byte)'M') { reason = "magic"; return false; }
            if (bOlder[0] != (byte)'B' || bOlder[1] != (byte)'M') { reason = "magic"; return false; }

            int hdr0 = BitConverter.ToInt32(bNewer, 14);
            int hdr1 = BitConverter.ToInt32(bOlder, 14);
            if (hdr0 != 40 || hdr1 != 40) { reason = "dibhdr"; return false; }

            int x0 = BitConverter.ToInt32(bNewer, 38);
            int y0 = BitConverter.ToInt32(bNewer, 42);
            int x1 = BitConverter.ToInt32(bOlder, 38);
            int y1 = BitConverter.ToInt32(bOlder, 42);

            bool dpiMatch = (x0 == 0 && y0 == 0 && x1 > 0 && y1 > 0)
                         || (x0 > 0 && y0 > 0 && x1 == 0 && y1 == 0);
            if (!dpiMatch)
            {
                reason = string.Format("dpi({0},{1} vs {2},{3})", x0, y0, x1, y1);
                return false;
            }

            // Verify all BMP header bytes (0..53) except XPPM/YPPM (38..45) match exactly
            for (int i = 0; i < 54; i++)
            {
                if (i >= 38 && i <= 45) continue;
                if (bNewer[i] != bOlder[i])
                {
                    reason = "hdr_diff@" + i;
                    return false;
                }
            }

            // Verify pixel data matches >= 99.5% (normally 100%, occasionally a few anti-aliased pixels differ)
            int pixelBytes = bNewer.Length - 54;
            int maxDiffBytes = Math.Max(16, pixelBytes / 200);
            int diffBytes = 0;
            for (int i = 54; i < bNewer.Length; i++)
            {
                if (bNewer[i] != bOlder[i])
                {
                    diffBytes++;
                    if (diffBytes > maxDiffBytes)
                    {
                        reason = "pixel_diff>" + maxDiffBytes;
                        return false;
                    }
                }
            }
            return true;
        }

        static int CheckAndDeduplicateTopPair(string trigger)
        {
            int removed = 0;
            try
            {
                if (!Windows.ApplicationModel.DataTransfer.Clipboard.IsHistoryEnabled())
                    return 0;

                var hist = WaitOp(Windows.ApplicationModel.DataTransfer.Clipboard.GetHistoryItemsAsync());
                if (hist.Status != ClipboardHistoryItemsResultStatus.Success || hist.Items.Count < 2)
                    return 0;

                var newer = hist.Items[0];
                var older = hist.Items[1];

                if (!IsBitmapOnly(newer) || !IsBitmapOnly(older))
                    return 0;

                double deltaSec = Math.Abs((newer.Timestamp - older.Timestamp).TotalSeconds);
                if (deltaSec > MaxPairDeltaSeconds)
                    return 0;

                byte[] bNewer = ReadBitmapBytes(newer);
                byte[] bOlder = ReadBitmapBytes(older);

                string reason;
                if (IsSnippingToolFlushDuplicate(bNewer, bOlder, out reason))
                {
                    int w = BitConverter.ToInt32(bNewer, 18);
                    int h = BitConverter.ToInt32(bNewer, 22);
                    // Always remove the OLDER duplicate (item[1]) so item[0] (current clipboard) stays intact.
                    bool ok = Windows.ApplicationModel.DataTransfer.Clipboard.DeleteItemFromHistory(older);
                    if (ok) removed = 1;
                    Log(string.Format(
                        "DEDUP trigger={0} removed={1} keptId={2} removedId={3} dims={4}x{5} bytes={6} deltaMs={7:F0} histCountBefore={8}",
                        trigger, ok, newer.Id, older.Id, w, h, bNewer.Length, deltaSec * 1000.0, hist.Items.Count));
                }
            }
            catch (Exception ex)
            {
                Log("ERROR trigger=" + trigger + " ex=" + ex.GetType().Name + ": " + ex.Message);
            }
            return removed;
        }

        class DedupWindow : Form
        {
            readonly System.Windows.Forms.Timer checkTimer;
            int pendingChecks = 0;
            bool inCheck = false;
            string lastTrigger = "";
            bool hasHistoryListener = false;

            public DedupWindow()
            {
                this.ShowInTaskbar = false;
                this.WindowState = FormWindowState.Minimized;
                this.Opacity = 0;

                checkTimer = new System.Windows.Forms.Timer();
                checkTimer.Interval = 350;
                checkTimer.Tick += (s, e) =>
                {
                    if (inCheck) return;
                    inCheck = true;
                    try
                    {
                        int r = CheckAndDeduplicateTopPair(lastTrigger);
                        if (r > 0 || --pendingChecks <= 0)
                        {
                            checkTimer.Stop();
                            pendingChecks = 0;
                        }
                    }
                    finally
                    {
                        inCheck = false;
                    }
                };
            }

            protected override void OnHandleCreated(EventArgs e)
            {
                base.OnHandleCreated(e);
                bool ok = AddClipboardFormatListener(this.Handle);
                try
                {
                    Windows.ApplicationModel.DataTransfer.Clipboard.HistoryChanged += OnHistoryChanged;
                    hasHistoryListener = true;
                }
                catch (Exception ex)
                {
                    Log("WARN HistoryChanged+= failed: " + ex.Message);
                }
                Log("STARTED pid=" + System.Diagnostics.Process.GetCurrentProcess().Id + " formatListener=" + ok + " historyListener=" + hasHistoryListener);
            }

            protected override void OnHandleDestroyed(EventArgs e)
            {
                try { RemoveClipboardFormatListener(this.Handle); } catch { }
                if (hasHistoryListener)
                {
                    try { Windows.ApplicationModel.DataTransfer.Clipboard.HistoryChanged -= OnHistoryChanged; } catch { }
                    hasHistoryListener = false;
                }
                Log("STOPPED");
                base.OnHandleDestroyed(e);
            }

            void OnHistoryChanged(object sender, ClipboardHistoryChangedEventArgs args)
            {
                try
                {
                    this.BeginInvoke((Action)(() => ScheduleCheck("HistoryChanged", 1, 60)));
                }
                catch { }
            }

            void ScheduleCheck(string trigger, int attempts, int intervalMs)
            {
                lastTrigger = trigger;
                if (attempts > pendingChecks) pendingChecks = attempts;
                checkTimer.Interval = intervalMs;
                checkTimer.Stop();
                checkTimer.Start();
            }

            protected override void WndProc(ref Message m)
            {
                if (m.Msg == WM_CLIPBOARDUPDATE)
                {
                    // Never call OpenClipboard here! Just schedule passive WinRT history checks
                    // after cbdhsvc finishes ingesting the update (350ms, 700ms, 1050ms).
                    ScheduleCheck("WM_CLIPBOARDUPDATE", 3, 350);
                }
                base.WndProc(ref m);
            }
        }

        [STAThread]
        static void Main(string[] args)
        {
            string logDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "WinShiftSDedup");
            Directory.CreateDirectory(logDir);
            LogPath = Path.Combine(logDir, "dedup.log");

            bool createdNew;
            using (var mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    Log("ALREADY_RUNNING exiting duplicate instance");
                    return;
                }

                // Single-shot mode for manual diagnostics if invoked with --once
                foreach (var a in args)
                {
                    if (string.Equals(a, "--once", StringComparison.OrdinalIgnoreCase))
                    {
                        CheckAndDeduplicateTopPair("once");
                        return;
                    }
                }

                var win = new DedupWindow();
                var h = win.Handle; // Create hidden message-only-style HWND without showing UI
                Application.Run();
            }
        }
    }
}
