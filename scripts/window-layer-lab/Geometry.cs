using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

internal static class LocatorChecks
{
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);

    [MTAThread]
    static int Main()
    {
        if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) return 2;
        Locator.Frame target = null;
        int eligible = 0;
        foreach (string name in new[] { "ChatGPT", "Codex" }) {
            foreach (Process p in Process.GetProcessesByName(name)) {
                using (p) {
                    try {
                        var frame = Locator.Inspect(p.MainWindowHandle);
                        if (frame != null && frame.pid == p.Id) { eligible++; target = frame; }
                    } catch (InvalidOperationException) {}
                }
            }
        }
        int foreground = 0, background = 0, foregroundGap = 0, backgroundGap = 0, changed = 0, failed = 0;
        long worstMs = 0;
        if (eligible == 1) {
            var ui = new UIA.CUIAutomation();
            for (int i = 0; i < 5; i++) {
                if (i != 0) Thread.Sleep(1100);
                var frame = Locator.Inspect(target.hwnd);
                if (frame == null || frame.pid != target.pid) { changed++; break; }
                bool active = GetForegroundWindow() == frame.hwnd;
                try {
                    var sw = Stopwatch.StartNew();
                    var result = UiProbe.Read(ui, frame, () => false);
                    worstMs = Math.Max(worstMs, sw.ElapsedMilliseconds);
                    if (!frame.Same(Locator.Inspect(frame.hwnd)) || active != (GetForegroundWindow() == frame.hwnd)) {
                        changed++; continue;
                    }
                    bool ok = result != null && result.anchor.HasValue;
                    if (active) { foreground++; if (ok) foregroundGap++; }
                    else { background++; if (ok) backgroundGap++; }
                } catch (Exception) { failed++; }
            }
        }
        Console.WriteLine(new JavaScriptSerializer().Serialize(new {
            eligible, foreground, background, foregroundGap, backgroundGap, changed, failed, worstMs
        }));
        return 0;
    }
}
