// The cli-baton installer for Windows (D-332): one .exe, for you only, no admin rights. It carries the
// app's folder (built by windows/build.ps1) inside itself, and puts it in %LOCALAPPDATA%\Programs\cli-baton,
// with a Start menu entry, an entry in Windows' Installed apps (its uninstaller is the app itself:
// cli-baton.exe --uninstall) and, if you keep it ticked, a start with Windows (by the clock, no window).
// Run again with a newer one, it closes the running app, swaps the folder and starts it again: that is
// the update. Your settings, history and projects live elsewhere and are never touched.
//
//   cli-baton-setup.exe                 the window: one button
//   cli-baton-setup.exe --silent        no window (CI, and the app's own updates)
//     --dir <folder>                    install somewhere else (CI: temporary folders)
//     --no-autostart                    don't start with Windows
//     --no-start                        don't start the app at the end
//
// Built with the C# compiler inside Windows (C# 5), like the app.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("cli-baton setup")]
[assembly: AssemblyProduct("cli-baton")]
[assembly: AssemblyDescription("Installs cli-baton for this Windows user.")]
[assembly: AssemblyVersion("0.2.0.0")]
[assembly: AssemblyFileVersion("0.2.0.0")]

namespace CliBaton.Setup
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            var o = new Install.Options();
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--silent" || args[i] == "/S") o.Silent = true;
                else if (args[i] == "--dir" && i + 1 < args.Length) o.Dir = Path.GetFullPath(args[++i]);
                else if (args[i] == "--no-autostart") o.Autostart = false;
                else if (args[i] == "--no-start") o.Start = false;
            }
            if (o.Silent)
            {
                var r = Install.Run(o, null);
                if (r != null) Console.Error.WriteLine(r);
                return r == null ? 0 : 1;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupWindow(o));
            return 0;
        }
    }

    static class Install
    {
        public class Options
        {
            public bool Silent;
            public string Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "cli-baton");
            public bool Autostart = true;
            public bool Start = true;
        }

        public const string UninstallKey = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\cli-baton";
        public const string RunKey = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
        public const string QuitEvent = "Local\\cli-baton-app-quit";
        public const string AppMutex = "Local\\cli-baton-app";

        public static string Version { get { var v = Assembly.GetExecutingAssembly().GetName().Version; return v.Major + "." + v.Minor + "." + v.Build; } }
        public static string Shortcut { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "cli-baton.lnk"); } }

        /// <summary>Installs or updates. Returns null when it worked, or what went wrong in words.</summary>
        public static string Run(Options o, Action<int, string> progress)
        {
            if (progress == null) progress = (p, s) => { };
            try
            {
                progress(5, "Closing cli-baton if it is open…");
                var wasRunning = CloseApp(o.Dir);
                var fresh = o.Dir + ".new";
                if (Directory.Exists(fresh)) Directory.Delete(fresh, true);
                progress(15, "Unpacking…");
                using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                {
                    if (s == null) return "This installer holds no app (it was built without one).";
                    using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
                    {
                        int n = 0, all = zip.Entries.Count;
                        foreach (var e in zip.Entries)
                        {
                            var dest = Path.GetFullPath(Path.Combine(fresh, e.FullName));
                            if (!dest.StartsWith(fresh + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return "The installer's contents are damaged: a path leaves the folder.";
                            if (e.FullName.EndsWith("/")) { Directory.CreateDirectory(dest); continue; }
                            Directory.CreateDirectory(Path.GetDirectoryName(dest));
                            e.ExtractToFile(dest, true);
                            if (++n % 200 == 0) progress(15 + 65 * n / Math.Max(1, all), "Unpacking…");
                        }
                    }
                }
                progress(82, "Putting it in place…");
                var old = o.Dir + ".old";
                if (Directory.Exists(old)) TryDelete(old);
                if (Directory.Exists(o.Dir)) Retry(() => Directory.Move(o.Dir, old));
                Directory.CreateDirectory(Path.GetDirectoryName(o.Dir));
                Retry(() => Directory.Move(fresh, o.Dir));
                TryDelete(old);

                progress(90, "Adding it to Windows…");
                var exe = Path.Combine(o.Dir, "cli-baton.exe");
                using (var k = Registry.CurrentUser.CreateSubKey(UninstallKey))
                {
                    k.SetValue("DisplayName", "cli-baton");
                    k.SetValue("DisplayVersion", Version);
                    k.SetValue("Publisher", "cli-baton");
                    k.SetValue("DisplayIcon", exe);
                    k.SetValue("InstallLocation", o.Dir);
                    k.SetValue("UninstallString", "\"" + exe + "\" --uninstall");
                    k.SetValue("QuietUninstallString", "\"" + exe + "\" --uninstall --quiet");
                    k.SetValue("URLInfoAbout", "https://github.com/blakpantherg2127-debug/cli-baton");
                    k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    k.SetValue("EstimatedSize", (int)(FolderSize(o.Dir) / 1024), RegistryValueKind.DWord);
                }
                MakeShortcut(Shortcut, exe, o.Dir);
                // An update keeps the choice made before: the start with Windows is left as it is.
                var update = File.Exists(Path.Combine(o.Dir, "installed.json")) || wasRunning;
                using (var run = Registry.CurrentUser.CreateSubKey(RunKey))
                {
                    var had = run.GetValue("cli-baton") != null;
                    if (o.Autostart && (!update || had)) run.SetValue("cli-baton", "\"" + exe + "\" --tray");
                    else if (!o.Autostart) run.DeleteValue("cli-baton", false);
                }
                File.WriteAllText(Path.Combine(o.Dir, "installed.json"), "{\"version\":\"" + Version + "\",\"at\":\"" + DateTime.UtcNow.ToString("o") + "\",\"dir\":" + JsonQuote(o.Dir) + ",\"shortcut\":" + JsonQuote(Shortcut) + "}\n");
                progress(100, "Done.");
                if (o.Start) Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true, WorkingDirectory = o.Dir });
                return null;
            }
            catch (Exception e) { return e.Message; }
        }

        /// <summary>Asks a running app to quit (it listens for this), and waits for it. True if one was running.</summary>
        static bool CloseApp(string dir)
        {
            bool running = false;
            try { using (var m = Mutex.OpenExisting(AppMutex)) running = true; } catch (Exception) { }
            if (!running) return false;
            try { using (var e = EventWaitHandle.OpenExisting(QuitEvent)) e.Set(); } catch (Exception) { }
            for (int i = 0; i < 60; i++)
            {
                bool still = false;
                try { using (var m = Mutex.OpenExisting(AppMutex)) still = true; } catch (Exception) { }
                if (!still) break;
                Thread.Sleep(250);
            }
            // Whatever of the old folder still runs (its Node, a stuck window) is ended: it is about to be replaced.
            foreach (var p in Process.GetProcesses())
            {
                try { var f = p.MainModule.FileName; if (f.StartsWith(dir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(5000); } } catch (Exception) { }
            }
            return true;
        }

        static void MakeShortcut(string lnk, string target, string dir)
        {
            var t = Type.GetTypeFromProgID("WScript.Shell");
            dynamic shell = Activator.CreateInstance(t);
            try
            {
                var sc = shell.CreateShortcut(lnk);
                sc.TargetPath = target;
                sc.WorkingDirectory = dir;
                sc.Description = "See what your agents did while you were away";
                sc.IconLocation = target + ",0";
                sc.Save();
            }
            finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shell); }
        }

        static long FolderSize(string d)
        {
            long n = 0;
            foreach (var f in Directory.EnumerateFiles(d, "*", SearchOption.AllDirectories)) { try { n += new FileInfo(f).Length; } catch (Exception) { } }
            return n;
        }

        static void Retry(Action a)
        {
            for (int i = 0; ; i++)
            {
                try { a(); return; }
                catch (IOException) { if (i > 40) throw; Thread.Sleep(250); }
                catch (UnauthorizedAccessException) { if (i > 40) throw; Thread.Sleep(250); }
            }
        }

        static void TryDelete(string d) { try { Retry(() => Directory.Delete(d, true)); } catch (Exception) { } }

        static string JsonQuote(string s) { return "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\""; }
    }

    /// <summary>One calm window: what it does, one tick box, one button.</summary>
    class SetupWindow : Form
    {
        readonly Install.Options o;
        readonly Label title = new Label(), body = new Label(), status = new Label();
        readonly CheckBox autostart = new CheckBox();
        readonly Button go = new Button();
        readonly ProgressBar bar = new ProgressBar();

        public SetupWindow(Install.Options opts)
        {
            o = opts;
            Text = "Install cli-baton";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            BackColor = Color.FromArgb(11, 16, 48);
            ForeColor = Color.White;
            Font = new Font("Segoe UI", 10.5f);
            ClientSize = new Size(560, 330);

            title.Text = "cli-baton";
            title.Font = new Font("Segoe UI Semilight", 26f);
            title.SetBounds(32, 24, 496, 56);
            body.Text = "When Claude Code or Codex stops at its usage limit, another agent finishes the job, and cli-baton shows you what happened while you were away.\n\nIt installs for you only, with no admin rights, in " + o.Dir + ".";
            body.ForeColor = Color.FromArgb(223, 227, 255);
            body.SetBounds(34, 84, 496, 110);
            autostart.Text = "Start with Windows, by the clock (it notices when an agent hits its limit)";
            autostart.Checked = o.Autostart;
            autostart.SetBounds(34, 200, 500, 28);
            bar.SetBounds(34, 240, 492, 8);
            bar.Visible = false;
            status.SetBounds(34, 254, 340, 24);
            status.ForeColor = Color.FromArgb(223, 227, 255);
            go.Text = "Install";
            go.SetBounds(392, 268, 134, 40);
            go.FlatStyle = FlatStyle.Flat;
            go.FlatAppearance.BorderSize = 0;
            go.BackColor = Color.FromArgb(251, 250, 247);
            go.ForeColor = Color.FromArgb(28, 32, 54);
            go.Font = new Font("Segoe UI Semibold", 10.5f);
            go.Click += (s, e) => Start();
            AcceptButton = go;
            Controls.AddRange(new Control[] { title, body, autostart, bar, status, go });
        }

        void Start()
        {
            go.Enabled = false; autostart.Enabled = false; bar.Visible = true;
            o.Autostart = autostart.Checked;
            var t = new Thread(() =>
            {
                var r = Install.Run(o, (p, s) => BeginInvoke((Action)(() => { bar.Value = Math.Min(100, p); status.Text = s; })));
                BeginInvoke((Action)(() =>
                {
                    if (r == null) { Close(); return; }
                    status.Text = "It didn't install.";
                    MessageBox.Show(this, "cli-baton didn't install: " + r + "\n\nNothing you had was changed.", "cli-baton", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    go.Enabled = true; go.Text = "Try again";
                }));
            });
            t.IsBackground = true;
            t.Start();
        }
    }
}
