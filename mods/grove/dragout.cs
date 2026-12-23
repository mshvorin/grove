// Grove Deliverables: real Windows file drag out of Herdr.
// Herdr's mod kit can only drop files onto its own terminals. Grove starts this helper once, when
// Deliverables opens (`dragout.exe --serve <arm file>`); a second copy exits at once. Pressing a
// Deliverables row writes "<unix ms>\n<path>" to the arm file (Herdr writes files without starting a
// process, so clicks show no busy cursor). The helper watches the left button itself: a press with a
// fresh arm note that then moves a few pixels becomes a normal OLE file drag (what Explorer does), so
// FileZilla, Explorer or any app accepts the drop. Any other press is ignored; a click just ends.
// It only reads paths and never changes files. Quits after 30 idle minutes or when Herdr is gone.
// Build (PowerShell): csc /nologo /target:winexe /out:dragout.exe dragout.cs
using System;
using System.Collections.Specialized;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

class Grip : Form
{
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams
    {
        get { var p = base.CreateParams; p.ExStyle |= 0x08000000 /*NOACTIVATE*/ | 0x80 /*TOOLWINDOW*/ | 0x8 /*TOPMOST*/; return p; }
    }
}

static class DragOut
{
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr SetCapture(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetCapture();
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    static string Under()
    {
        try { uint pid; GetWindowThreadProcessId(WindowFromPoint(Cursor.Position), out pid); return Process.GetProcessById((int)pid).ProcessName; } catch { return "?"; }
    }
    static bool LeftDown() { return (GetAsyncKeyState(0x01) & 0x8000) != 0; }
    static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
    static string logFile;
    // One line per drag in <workspace>/out/dragout.log, to see why a drag failed. Paths are not logged.
    static void Log(string line)
    {
        try { File.AppendAllText(logFile, DateTime.Now.ToString("HH:mm:ss.fff ") + line + Environment.NewLine); } catch { }
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length < 2 || args[0] != "--serve") return 2;
        bool mine;
        var mutex = new Mutex(true, "GroveDragOutHelper", out mine);
        if (!mine) return 0;                                   // already running
        string arm = args[1];
        logFile = Path.Combine(Path.GetDirectoryName(arm), "dragout.log");
        Log("helper started");

        const int Size = 160, Threshold = 5;
        var form = new Grip { FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = false, TopMost = true,
            StartPosition = FormStartPosition.Manual, Size = new Size(Size, Size), BackColor = Color.Black, Opacity = 0.01 };
        // Windows asks "is the button still down?" from this thread's own input state, which never saw the
        // press (it went to Herdr), so it often ended the drag at once with nothing dropped. Answer from the
        // real hardware state instead: keep going while the left button is held, Esc cancels.
        form.QueryContinueDrag += (s, e) =>
        {
            e.Action = (GetAsyncKeyState(0x1B) & 0x8000) != 0 ? DragAction.Cancel : LeftDown() ? DragAction.Continue : DragAction.Drop;
        };
        Action follow = () => { var c = Cursor.Position; form.Location = new Point(c.X - Size / 2, c.Y - Size / 2); };

        string state = "idle", path = null;
        bool wasDown = LeftDown();
        long pressAt = 0, lastUse = Now(), lastCheck = 0;
        Point start = Point.Empty;
        var timer = new System.Windows.Forms.Timer { Interval = 5 };
        timer.Tick += (s, e) =>
        {
            long now = Now();
            bool down = LeftDown();
            if (now - lastCheck > 10000)
            {
                lastCheck = now;
                if (now - lastUse > 30 * 60000 || Process.GetProcessesByName("herdr-app").Length == 0) { Log("helper quit"); Application.Exit(); return; }
            }
            if (state == "idle")
            {
                if (down && !wasDown) { state = "wait"; pressAt = now; start = Cursor.Position; }
            }
            else if (!down)
            {
                state = "idle";                                   // released: a click, or a press we ignored
            }
            else if (state == "wait")
            {
                // Grove writes the note right after the press; give it a moment to land.
                try
                {
                    var lines = File.ReadAllText(arm).Split('\n');
                    long t;
                    if (lines.Length >= 2 && long.TryParse(lines[0].Trim(), out t) && t >= pressAt - 400 && t <= now + 100)
                    {
                        path = lines[1].Trim();
                        state = File.Exists(path) || Directory.Exists(path) ? "armed" : "ignore";
                    }
                }
                catch { }
                if (state == "wait" && now - pressAt > 250) state = "ignore";   // not a Deliverables press
            }
            else if (state == "armed")
            {
                var c = Cursor.Position;
                if (Math.Abs(c.X - start.X) + Math.Abs(c.Y - start.Y) >= Threshold)
                {
                    state = "ignore";
                    lastUse = now;
                    follow();
                    form.Show();
                    // Only the app you pressed in (Herdr) may own the mouse, so our capture covered just our
                    // own small window and the drag stalled. Share Herdr's input for the length of the drag so
                    // the capture and button state are real everywhere; let go as soon as the drop ends.
                    uint fgPid, fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out fgPid), me = GetCurrentThreadId();
                    string fgName = "?";
                    try { fgName = Process.GetProcessById((int)fgPid).ProcessName; } catch { }
                    bool attached = fgThread != 0 && fgThread != me && fgName == "herdr-app" && AttachThreadInput(me, fgThread, true);
                    int tries = 0;
                    for (; tries < 20 && GetCapture() != form.Handle; tries++) { follow(); SetCapture(form.Handle); Application.DoEvents(); }
                    bool got = GetCapture() == form.Handle;
                    var list = new StringCollection();
                    list.Add(path);
                    var data = new DataObject();
                    data.SetFileDropList(list);
                    bool held = LeftDown();
                    long began = Now();
                    var result = held ? form.DoDragDrop(data, DragDropEffects.Copy) : DragDropEffects.None;
                    long took = Now() - began;
                    string over = Under();
                    if (attached) AttachThreadInput(me, fgThread, false);
                    form.Hide();
                    Log("shared=" + (attached ? "yes" : "no(" + fgName + ")") + " " + "drag " + (now - pressAt) + "ms after press, capture=" + (got ? "yes" : "no") + " tries=" + tries + " held=" + held + " result=" + result + " lasted=" + took + "ms ended over " + over + " button=" + (LeftDown() ? "down" : "up"));
                    down = LeftDown();
                    if (!down) state = "idle";
                }
            }
            wasDown = down;
        };
        timer.Start();
        Application.Run();
        GC.KeepAlive(mutex);
        return 0;
    }
}
