// The cli-baton installer for Windows (D-332): one .exe, for you only, no admin rights. It carries the
// app's folder (built by windows/build.ps1) inside itself, and puts it in %LOCALAPPDATA%\Programs\cli-baton,
// with a Start menu entry, an entry in Windows' Installed apps (its uninstaller is the app itself:
// cli-baton.exe --uninstall) and, if you keep it ticked, a start with Windows (by the clock, no window).
// Run again with a newer one, it closes the running app, swaps the folder and starts it again: that is
// the update. A task still running on the app's own Node puts it off, and a swap that fails puts the old
// folder back. Your settings, history and projects live elsewhere and are never touched.
//
//   cli-baton-setup.exe                 the window: one button
//   cli-baton-setup.exe --silent        no window (CI, and the app's own updates)
//     --dir <folder>                    install somewhere else (CI: temporary folders)
//     --no-autostart                    don't start with Windows
//     --no-start                        don't start the app at the end
//   CLI_BATON_SETUP_FAIL_SWAP=1         tests only: the swap fails, to check that the old folder comes back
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
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("cli-baton setup")]
[assembly: AssemblyProduct("cli-baton")]
[assembly: AssemblyDescription("Installs cli-baton for this Windows user.")]
[assembly: AssemblyVersion("0.2.1.0")]
[assembly: AssemblyFileVersion("0.2.1.0")]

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
                else if (args[i] == "--version-must-be" && i + 1 < args.Length) o.MustBe = args[++i];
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

    /// <summary>Windows' shell link, its Unicode interface (shobjidl.h), for the Start menu shortcut.</summary>
    static class ShellLink
    {
        [System.Runtime.InteropServices.ComImport, System.Runtime.InteropServices.Guid("00021401-0000-0000-C000-000000000046")]
        public class CShellLink { }

        [System.Runtime.InteropServices.ComImport, System.Runtime.InteropServices.InterfaceType(System.Runtime.InteropServices.ComInterfaceType.InterfaceIsIUnknown), System.Runtime.InteropServices.Guid("000214F9-0000-0000-C000-000000000046")]
        public interface IShellLinkW
        {
            void GetPath([System.Runtime.InteropServices.Out, System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] StringBuilder file, int cch, IntPtr data, uint flags);
            void GetIDList(out IntPtr pidl);
            void SetIDList(IntPtr pidl);
            void GetDescription([System.Runtime.InteropServices.Out, System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] StringBuilder name, int cch);
            void SetDescription([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string name);
            void GetWorkingDirectory([System.Runtime.InteropServices.Out, System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] StringBuilder dir, int cch);
            void SetWorkingDirectory([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string dir);
            void GetArguments([System.Runtime.InteropServices.Out, System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] StringBuilder args, int cch);
            void SetArguments([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string args);
            void GetHotkey(out short key);
            void SetHotkey(short key);
            void GetShowCmd(out int cmd);
            void SetShowCmd(int cmd);
            void GetIconLocation([System.Runtime.InteropServices.Out, System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] StringBuilder path, int cch, out int icon);
            void SetIconLocation([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string path, int icon);
            void SetRelativePath([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string path, uint reserved);
            void Resolve(IntPtr hwnd, uint flags);
            void SetPath([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string file);
        }

        // The shortcut's own properties (propsys.h), for the app's name on its notifications: Windows shows a
        // notification under a name only when a Start menu shortcut carries that name as System.AppUserModel.ID (D-396).
        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential, Pack = 4)]
        public struct PropertyKey { public Guid FormatId; public int PropertyId; }

        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Explicit)]
        public struct PropVariant
        {
            [System.Runtime.InteropServices.FieldOffset(0)] public ushort Type;
            [System.Runtime.InteropServices.FieldOffset(8)] public IntPtr Value;
            [System.Runtime.InteropServices.FieldOffset(16)] public IntPtr Unused;
        }

        [System.Runtime.InteropServices.ComImport, System.Runtime.InteropServices.InterfaceType(System.Runtime.InteropServices.ComInterfaceType.InterfaceIsIUnknown), System.Runtime.InteropServices.Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
        public interface IPropertyStore
        {
            void GetCount(out uint count);
            void GetAt(uint index, out PropertyKey key);
            void GetValue(ref PropertyKey key, out PropVariant value);
            void SetValue(ref PropertyKey key, ref PropVariant value);
            void Commit();
        }

        public const string AppId = "io.github.cli-baton.app";

        public static void SetAppId(IShellLinkW link)
        {
            var key = new PropertyKey { FormatId = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), PropertyId = 5 };
            var v = new PropVariant { Type = 31, Value = System.Runtime.InteropServices.Marshal.StringToCoTaskMemUni(AppId) };
            try { var store = (IPropertyStore)link; store.SetValue(ref key, ref v); store.Commit(); }
            finally { System.Runtime.InteropServices.Marshal.FreeCoTaskMem(v.Value); }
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
            /// <summary>The version the app offered as an update: any other is refused (D-346).</summary>
            public string MustBe;
        }

        /// <summary>
        /// Why this installer may not install here, or null: it is never another version than the one the app
        /// offered, and never older than the cli-baton already installed in the folder (D-346).
        /// </summary>
        public static string WrongVersion(Options o)
        {
            if (o.MustBe != null && o.MustBe != Version) return "This installer is cli-baton " + Version + ", not " + o.MustBe + " as the update said. Nothing was changed.";
            string have = null;
            try { have = Regex.Match(File.ReadAllText(Path.Combine(o.Dir, "installed.json")), "\"version\"\\s*:\\s*\"([0-9.]+)\"").Groups[1].Value; } catch (Exception) { }
            System.Version a, b;
            if (!string.IsNullOrEmpty(have) && System.Version.TryParse(have, out a) && System.Version.TryParse(Version, out b) && a > b)
                return "A newer cli-baton (" + have + ") is already installed in " + o.Dir + ". This installer is " + Version + ", so nothing was changed. To go back to an older version, uninstall cli-baton first.";
            return null;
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
            var wasRunning = false;
            var wrong = WrongVersion(o);
            if (wrong != null) return wrong;
            try
            {
                // An update that couldn't put the old copy back left it beside the folder: it goes back first.
                var left = o.Dir + ".old";
                if (!Directory.Exists(o.Dir) && File.Exists(Path.Combine(left, "installed.json")))
                {
                    progress(2, "Putting back the copy from the last update…");
                    Retry(() => Directory.Move(left, o.Dir));
                }
                // A folder with other things in it is never taken over: it would be moved aside and lost.
                var ours = File.Exists(Path.Combine(o.Dir, "installed.json")) || File.Exists(Path.Combine(o.Dir, "cli-baton.exe"));
                if (Directory.Exists(o.Dir) && !ours && Directory.EnumerateFileSystemEntries(o.Dir).GetEnumerator().MoveNext())
                    return "That folder has other things in it and isn't a cli-baton install: " + o.Dir + ". Nothing was changed. Pick an empty folder, or leave out --dir.";
                // Folders named like its own beside the chosen one are removed only when they are its own (D-361).
                var theirs = NotOurs(o.Dir + ".new") ?? NotOurs(o.Dir + ".old");
                if (theirs != null) return "There is a folder beside it with other things in it: " + theirs + ". The installer uses that name, so nothing was changed. Move or rename that folder, then run the installer again.";
                // Whether this is an update is known only now: after the swap the folder is the new one.
                var update = File.Exists(Path.Combine(o.Dir, "installed.json")) || File.Exists(Path.Combine(o.Dir, "cli-baton.exe"));
                progress(5, "Closing cli-baton if it is open…");
                wasRunning = CloseApp(o.Dir);
                // A task still running on the app's own Node (a relay and its agent) would end with the folder.
                if (Running(o.Dir) > 0)
                {
                    if (wasRunning) StartApp(o.Dir, "--tray");
                    return "A task is still running with cli-baton, so the update was put off and nothing was changed. Run it again once the task is done.";
                }
                update = update || wasRunning;
                var fresh = o.Dir + ".new";
                if (Directory.Exists(fresh)) Directory.Delete(fresh, true);
                progress(15, "Unpacking…");
                using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                {
                    if (s == null) return "This installer holds no app (it was built without one).";
                    using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
                    {
                        // Enough room first: the new copy is unpacked beside the old one before they swap.
                        long need = 0; foreach (var e in zip.Entries) need += e.Length;
                        var short_ = TooLittleSpace(o.Dir, need + need / 10);
                        if (short_ != null) { if (wasRunning) StartApp(o.Dir, "--tray"); return short_; }
                        Directory.CreateDirectory(fresh);
                        File.WriteAllText(Path.Combine(fresh, Unpacking), "");
                        int n = 0, all = zip.Entries.Count;
                        foreach (var e in zip.Entries)
                        {
                            var dest = Path.GetFullPath(Path.Combine(fresh, e.FullName));
                            if (!dest.StartsWith(fresh + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return "The installer's contents are damaged: a path leaves the folder.";
                            if (e.FullName.EndsWith("/")) { Directory.CreateDirectory(dest); continue; }
                            Directory.CreateDirectory(Path.GetDirectoryName(dest));
                            e.ExtractToFile(dest, true);
                            if (n == 50 && Environment.GetEnvironmentVariable("CLI_BATON_SETUP_FAIL_UNPACK") == "1") throw new InvalidDataException("unpacking failed on purpose (a test)");
                            if (++n % 200 == 0) progress(15 + 65 * n / Math.Max(1, all), "Unpacking…");
                        }
                    }
                }
                progress(82, "Putting it in place…");
                var old = o.Dir + ".old";
                if (Directory.Exists(old)) TryDelete(old);
                var moved = false;
                if (Directory.Exists(o.Dir)) { Retry(() => Directory.Move(o.Dir, old)); moved = true; }
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(o.Dir));
                    if (Environment.GetEnvironmentVariable("CLI_BATON_SETUP_FAIL_SWAP") == "1") throw new IOException("the swap failed on purpose (a test)");
                    Retry(() => Directory.Move(fresh, o.Dir));
                    try { File.Delete(Path.Combine(o.Dir, Unpacking)); } catch (Exception) { }
                }
                catch (Exception e)
                {
                    // Never leave you without the app: the old folder goes back where it was.
                    if (moved)
                    {
                        try
                        {
                            if (Directory.Exists(o.Dir)) TryDelete(o.Dir);
                            if (Environment.GetEnvironmentVariable("CLI_BATON_SETUP_FAIL_RESTORE") == "1") throw new IOException("moving it back failed on purpose (a test)");
                            Retry(() => Directory.Move(old, o.Dir));
                        }
                        catch (Exception back)
                        {
                            TryDelete(fresh);
                            return "The new version couldn't be put in place (" + e.Message + "), and the copy you had couldn't be moved back either (" + back.Message + "). It is safe in " + old + ". Run the installer again: it puts that copy back first, then updates.";
                        }
                    }
                    TryDelete(fresh);
                    if (wasRunning) StartApp(o.Dir, "--tray");
                    return Plain(e, o.Dir) ?? "The new version couldn't be put in place (" + e.Message + "). The one you had is back as it was.";
                }
                TryDelete(old);

                progress(90, "Adding it to Windows…");
                var exe = Path.Combine(o.Dir, "cli-baton.exe");
                // The new version is in place from here: a step that fails now is said as such, with what is missing.
                var missing = new List<string> { "its entry in Installed apps", "the Start menu shortcut", "the start with Windows choice", "the record of this install" };
                try
                {
                    if (Environment.GetEnvironmentVariable("CLI_BATON_SETUP_FAIL_AFTER") == "1") throw new IOException("a step after the swap failed on purpose (a test)");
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
                    missing.RemoveAt(0);
                    MakeShortcut(Shortcut, exe, o.Dir);
                    missing.RemoveAt(0);
                    // An update keeps the choice made before: the start with Windows is left as it is.
                    using (var run = Registry.CurrentUser.CreateSubKey(RunKey))
                    {
                        var had = run.GetValue("cli-baton") != null;
                        if (o.Autostart && (!update || had)) run.SetValue("cli-baton", "\"" + exe + "\" --tray");
                        else if (!o.Autostart) run.DeleteValue("cli-baton", false);
                    }
                    missing.RemoveAt(0);
                    File.WriteAllText(Path.Combine(o.Dir, "installed.json"), "{\"version\":\"" + Version + "\",\"at\":\"" + DateTime.UtcNow.ToString("o") + "\",\"dir\":" + JsonQuote(o.Dir) + ",\"shortcut\":" + JsonQuote(Shortcut) + "}\n");
                    missing.RemoveAt(0);
                }
                catch (Exception e)
                {
                    if (wasRunning) StartApp(o.Dir, "--tray");
                    return "cli-baton " + Version + " is in place in " + o.Dir + ", but adding it to Windows didn't finish (" + e.Message + "). Missing: " + string.Join(", ", missing) + ". Run the installer again to finish.";
                }
                progress(100, "Done.");
                if (o.Start) Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true, WorkingDirectory = o.Dir });
                return null;
            }
            catch (Exception e)
            {
                if (NotOurs(o.Dir + ".new") == null) TryDelete(o.Dir + ".new");
                // It was closed for the update: open it again, so something still watches for limits.
                if (wasRunning && File.Exists(Path.Combine(o.Dir, "cli-baton.exe"))) StartApp(o.Dir, "--tray");
                return Plain(e, o.Dir) ?? e.Message;
            }
        }

        /// <summary>
        /// The two causes people can act on, in plain words: a file held by another program (antivirus checking
        /// new files, a window open in the folder), and a full drive. Null for anything else.
        /// </summary>
        static string Plain(Exception e, string dir)
        {
            int code = e.HResult & 0xFFFF;
            if (code == 112 || code == 39) return TooLittleSpace(dir, -1);
            if (e is UnauthorizedAccessException || code == 32 || code == 33 || code == 5)
                return "Another program is using a file in " + dir + ", so the installer couldn't change it. Often that is antivirus checking the new files, or a window open in that folder. Wait a minute, close anything open there, and run the installer again. Nothing you had was changed.";
            return null;
        }

        /// <summary>What to say when the drive has less than `need` bytes free (any amount: -1), or null.</summary>
        static string TooLittleSpace(string dir, long need)
        {
            try
            {
                var drive = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(dir)));
                long free = drive.AvailableFreeSpace;
                // A test can say how much is free, so CI can try a full drive.
                long told; if (long.TryParse(Environment.GetEnvironmentVariable("CLI_BATON_SETUP_FREE_MB"), out told)) free = told << 20;
                if (need >= 0 && free >= need) return null;
                var needMb = need >= 0 ? (need >> 20) + 1 : 0;
                return "There isn't enough free space on drive " + drive.Name.TrimEnd('\\') + (needMb > 0 ? ": cli-baton needs about " + needMb + " MB and " + (free >> 20) + " MB is free" : "") + ". Free some space, for example by emptying the Recycle Bin, and run the installer again. Nothing you had was changed.";
            }
            catch (Exception) { return need >= 0 ? null : "The drive is full. Free some space and run the installer again. Nothing you had was changed."; }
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
            // A window that didn't quit is ended. Its dashboard and watcher end with it (they are in its job);
            // anything else still on the app's Node is a task, which Running() counts, and is left alone.
            foreach (var p in FromFolder(dir))
            {
                try { if (string.Equals(p.ProcessName, "cli-baton", StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(5000); } } catch (Exception) { }
            }
            return true;
        }

        /// <summary>Processes whose program is in the folder.</summary>
        static List<Process> FromFolder(string dir)
        {
            var list = new List<Process>();
            foreach (var p in Process.GetProcesses())
            {
                try { if (p.MainModule.FileName.StartsWith(dir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) list.Add(p); } catch (Exception) { }
            }
            return list;
        }

        /// <summary>How many processes still run from the folder, a few seconds after the app quit.</summary>
        static int Running(string dir)
        {
            if (!Directory.Exists(dir)) return 0;
            int n = 0;
            for (int i = 0; i < 20; i++) { n = FromFolder(dir).Count; if (n == 0) return 0; Thread.Sleep(250); }
            return n;
        }

        static void StartApp(string dir, string args)
        {
            try { Process.Start(new ProcessStartInfo(Path.Combine(dir, "cli-baton.exe"), args) { UseShellExecute = true, WorkingDirectory = dir }); } catch (Exception) { }
        }

        /// <summary>
        /// The Start menu shortcut, through Windows' own Unicode interface. WScript.Shell's took the path in the
        /// computer's ANSI code page, so for a user named with letters outside it (Łódź on an English Windows) the
        /// path changed and the shortcut, and so the install, failed (found by CI with such a user).
        /// </summary>
        static void MakeShortcut(string lnk, string target, string dir)
        {
            var link = (ShellLink.IShellLinkW)new ShellLink.CShellLink();
            try
            {
                link.SetPath(target);
                link.SetWorkingDirectory(dir);
                link.SetDescription("See what your agents did while you were away");
                link.SetIconLocation(target, 0);
                ShellLink.SetAppId(link);
                ((System.Runtime.InteropServices.ComTypes.IPersistFile)link).Save(lnk, true);
            }
            finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(link); }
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

        /// <summary>The mark in a folder the installer is still unpacking into: it may go, like a folder with the app in it.</summary>
        const string Unpacking = ".cli-baton-unpacking";

        /// <summary>The folder, when it exists and isn't one the installer made; else null.</summary>
        static string NotOurs(string d)
        {
            if (!Directory.Exists(d)) return null;
            foreach (var f in new[] { "installed.json", "cli-baton.exe", Unpacking }) if (File.Exists(Path.Combine(d, f))) return null;
            return Directory.EnumerateFileSystemEntries(d).GetEnumerator().MoveNext() ? d : null;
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
            // The choice stays readable: a disabled check box draws its text almost black on this blue.
            go.Enabled = false; autostart.AutoCheck = false; autostart.TabStop = false; bar.Visible = true;
            o.Autostart = autostart.Checked;
            var t = new Thread(() =>
            {
                var r = Install.Run(o, (p, s) => BeginInvoke((Action)(() => { bar.Value = Math.Min(100, p); status.Text = s; })));
                BeginInvoke((Action)(() =>
                {
                    if (r == null) { Close(); return; }
                    status.Text = "It didn't install.";
                    MessageBox.Show(this, "cli-baton didn't install: " + r + "\n\nNothing you had was changed.", "cli-baton", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    go.Enabled = true; go.Text = "Try again"; autostart.AutoCheck = true; autostart.TabStop = true;
                }));
            });
            t.IsBackground = true;
            t.Start();
        }
    }
}
