// The cli-baton window for Windows (D-331): a small native window and an icon by the clock around the
// page the dashboard already serves (/app). It starts `cli-baton dashboard --port 0` with its own Node
// (or the one beside an existing install), reads the local address and token the dashboard prints, and
// shows the page in WebView2. Everything the app knows and does comes from that page and its
// dashboard; this file only keeps the window, the tray icon, the panel and the processes.
//
// Written for the C# compiler that ships inside Windows (.NET Framework 4.8, C# 5), so building it
// needs no SDK: see windows/build.ps1.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("cli-baton")]
[assembly: System.Reflection.AssemblyProduct("cli-baton")]
[assembly: System.Reflection.AssemblyDescription("When Claude Code or Codex hits its usage limit, another agent finishes the job.")]
[assembly: System.Reflection.AssemblyVersion("0.2.1.0")]
[assembly: System.Reflection.AssemblyFileVersion("0.2.1.0")]

namespace CliBaton
{
    static class Program
    {
        public const string ShowEventName = "Local\\cli-baton-app-show";
        public const string MutexName = "Local\\cli-baton-app";
        public const string QuitEventName = "Local\\cli-baton-app-quit";

        [STAThread]
        static int Main(string[] args)
        {
            // A click on one of its notifications opens cli-baton:home or cli-baton:finished (D-396), which Windows
            // passes first. Any web page can ask for such an address, so with one nothing else on the line counts:
            // only the window, on that page. Only the first: a notification's title ("cli-baton: …") is never one.
            // The scheme alone decides, in any case; the page is its first word, and an unknown one is Home.
            string go = null;
            if (args.Length > 0 && args[0].StartsWith("cli-baton:", StringComparison.OrdinalIgnoreCase))
            {
                var word = Regex.Match(args[0].Substring(10).TrimStart('/'), "^[A-Za-z]*").Value.ToLowerInvariant();
                go = Notes.Page(word);
                args = new string[0];
            }
            int note = Array.IndexOf(args, "--notify");
            if (note >= 0 && note + 3 < args.Length) return Notes.Show(args[note + 1], args[note + 2], Notes.Page(args[note + 3]));
            if (Array.IndexOf(args, "--uninstall") >= 0) return Uninstaller.Run(args);
            // For CI: the icon by the clock and its words for a mood, as a picture and a line (--icon-shot running out.png).
            int shot = Array.IndexOf(args, "--icon-shot");
            if (shot >= 0 && shot + 2 < args.Length)
            {
                using (var icon = Icons.Draw(32, args[shot + 1])) using (var bmp = icon.ToBitmap()) bmp.Save(args[shot + 2], System.Drawing.Imaging.ImageFormat.Png);
                File.WriteAllText(args[shot + 2] + ".txt", Icons.Tip(args[shot + 1]));
                return 0;
            }
            // For CI: what the app would offer from a release's description, and how it checks a download (D-346).
            int rel = Array.IndexOf(args, "--check-release");
            if (rel >= 0 && rel + 2 < args.Length)
            {
                string tag, setup, sum;
                var no = Updates.Decide(File.ReadAllText(args[rel + 1]), rel + 3 < args.Length ? args[rel + 3] : Updates.Current, out tag, out setup, out sum);
                File.WriteAllText(args[rel + 2], no == null ? "offer " + tag + " " + setup + " " + sum : "none: " + no);
                return 0;
            }
            int ver = Array.IndexOf(args, "--verify-setup");
            if (ver >= 0 && ver + 3 < args.Length)
            {
                var held = Updates.Verified(args[ver + 1], args[ver + 2]);
                bool changeable = true;
                string ran = "no";
                if (held != null)
                {
                    try { using (File.Open(args[ver + 1], FileMode.Open, FileAccess.Write, FileShare.ReadWrite)) { } } catch (IOException) { changeable = false; }
                    // It still starts while held, as the update starts the installer.
                    try { using (var p = Process.Start(new ProcessStartInfo(args[ver + 1]) { UseShellExecute = false, CreateNoWindow = true })) { p.WaitForExit(30000); ran = "exit " + p.ExitCode; } } catch (Exception e) { ran = "failed: " + e.Message; }
                    held.Dispose();
                }
                File.WriteAllText(args[ver + 3], "matches: " + (held != null) + "\r\nchangeable while held: " + (held != null && changeable) + "\r\nran while held: " + ran);
                return 0;
            }
            // For CI: the report "Copy a report" makes, from a given log (--report-test app.log out.txt).
            int rt = Array.IndexOf(args, "--report-test");
            if (rt >= 0 && rt + 2 < args.Length) { File.WriteAllText(args[rt + 2], Report.Build(args[rt + 1]), Encoding.UTF8); return 0; }
            // For CI: each line of a file as the report would show it (--clean-test lines.txt out.txt).
            int ct = Array.IndexOf(args, "--clean-test");
            if (ct >= 0 && ct + 2 < args.Length) { File.WriteAllLines(args[ct + 2], Array.ConvertAll(File.ReadAllLines(args[ct + 1], Encoding.UTF8), Report.Clean), Encoding.UTF8); return 0; }
            var opts = Options.Parse(args);
            opts.Go = go;
            bool first;
            using (var mutex = new Mutex(true, MutexName, out first))
            {
                if (!first && opts.SmokeOut == null)
                {
                    // Already running: bring its window up (on the page a notification names) and leave.
                    if (go != null) try { File.WriteAllText(Notes.GoFile, go); } catch (Exception) { }
                    // This copy was started by the click, so Windows lets it bring a window to the front: it passes
                    // that on to the running one, which shows its window.
                    try { Native.AllowSetForegroundWindow(-1); } catch (Exception) { }
                    try { using (var e = EventWaitHandle.OpenExisting(ShowEventName)) e.Set(); } catch (Exception) { }
                    return 0;
                }
                try { Native.SetCurrentProcessExplicitAppUserModelID(Notes.Id); } catch (Exception) { }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Log.Open();
                Updates.ClearOldDownloads();
                try
                {
                    var app = new AppContext(opts);
                    Application.Run(app);
                    return app.ExitCode;
                }
                catch (Exception e)
                {
                    Log.Write("crash: " + e);
                    MessageBox.Show("cli-baton stopped because of a problem it didn't expect.\n\n" + e.Message + "\n\nThe details are in " + Log.Path, "cli-baton", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
            }
        }
    }

    /// <summary>Command line: --tray (start hidden, as at login), --smoke-test out.json (CI: start, check, picture, quit),
    /// --memory-test out.json (CI: the memory of the app and everything it started, open and hidden).</summary>
    class Options
    {
        public bool Tray;
        public string SmokeOut;
        public string SmokeShot;
        public string MemoryOut;
        public string Go;
        public static Options Parse(string[] args)
        {
            var o = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--tray") o.Tray = true;
                else if (args[i] == "--smoke-test" && i + 1 < args.Length) o.SmokeOut = args[++i];
                else if (args[i] == "--smoke-shot" && i + 1 < args.Length) o.SmokeShot = args[++i];
                else if (args[i] == "--memory-test" && i + 1 < args.Length) o.MemoryOut = args[++i];
            }
            return o;
        }
    }

    /// <summary>The app's own folder for its log and WebView2's data: %LOCALAPPDATA%\cli-baton-app. Never a project.</summary>
    static class Paths
    {
        public static string AppDir { get { return AppDomain.CurrentDomain.BaseDirectory; } }
        public static string DataDir
        {
            get
            {
                var d = Environment.GetEnvironmentVariable("CLI_BATON_APP_DATA");
                if (string.IsNullOrEmpty(d)) d = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "cli-baton-app");
                Directory.CreateDirectory(d);
                return d;
            }
        }
    }

    static class Log
    {
        static readonly object Gate = new object();
        public static string Path;
        public static void Open()
        {
            Path = System.IO.Path.Combine(Paths.DataDir, "app.log");
            try { if (File.Exists(Path) && new FileInfo(Path).Length > 1000000) File.Delete(Path); } catch (Exception) { }
        }
        /// <summary>One line, with any token taken out: the dashboard's address carries one.</summary>
        public static void Write(string line)
        {
            if (Path == null) return;
            line = Regex.Replace(line ?? "", "token=[^\\s&\"']+", "token=[hidden]");
            lock (Gate) { try { File.AppendAllText(Path, DateTime.Now.ToString("s") + " " + line + Environment.NewLine); } catch (Exception) { } }
        }
    }

    /// <summary>
    /// "Copy a report", on the screens that say something went wrong: the version, Windows' version and the last
    /// lines of the log, without names, folders, project names, prompts or keys. It goes to the clipboard only:
    /// you choose where to paste it. Nothing is sent anywhere.
    /// </summary>
    static class Report
    {
        public static string Build(string logPath)
        {
            var sb = new StringBuilder();
            sb.AppendLine("cli-baton " + Updates.Current + ", the Windows app");
            sb.AppendLine("Windows: " + WindowsName());
            string wv = null;
            try { wv = CoreWebView2Environment.GetAvailableBrowserVersionString(); } catch (Exception) { }
            sb.AppendLine("WebView2: " + (wv ?? "not found"));
            var lines = new string[0];
            try { if (logPath != null && File.Exists(logPath)) lines = File.ReadAllLines(logPath); } catch (Exception) { }
            sb.AppendLine("The last lines of its log (names, folders, quoted words and keys taken out):");
            for (int i = Math.Max(0, lines.Length - 40); i < lines.Length; i++) sb.AppendLine(Clean(lines[i]));
            return sb.ToString();
        }

        static string WindowsName()
        {
            try
            {
                using (var k = Registry.LocalMachine.OpenSubKey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"))
                {
                    var build = Convert.ToString(k.GetValue("CurrentBuild"));
                    var name = Convert.ToString(k.GetValue("ProductName"));
                    // Windows 11 still calls itself Windows 10 here; its builds start at 22000.
                    int b; if (int.TryParse(build, out b) && b >= 22000) name = name.Replace("Windows 10", "Windows 11");
                    return name + " " + Convert.ToString(k.GetValue("DisplayVersion")) + " (build " + build + "." + Convert.ToString(k.GetValue("UBR")) + ")";
                }
            }
            catch (Exception) { return Environment.OSVersion.VersionString; }
        }

        /// <summary>
        /// One log line without what could say who you are or what you work on: addresses beyond their site,
        /// emails, quoted words (goals, prompts, project names), folders, keys and long codes, your user name and
        /// the computer's name. What is left says what happened.
        /// </summary>
        public static string Clean(string line)
        {
            var s = line ?? "";
            // A line of cli-baton's own: its fixed words, and in each gap only what can't say who you are or what
            // you work on. Anything else goes through the rules below.
            var own = Regex.Match(s, "^(\\S+ (?:watch|dashboard)[:!] )(\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s?[AaPp]\\.?[Mm]\\.?)?\\s+)?(.*)$");
            if (own.Success)
            {
                var known = Messages.Render(own.Groups[3].Value, 0);
                if (known != null) return own.Groups[1].Value + own.Groups[2].Value + known;
            }
            return Rules(s);
        }

        static string Rules(string line)
        {
            var s = line;
            s = Regex.Replace(s, "https?://(127\\.0\\.0\\.1|localhost)(:\\d+)?[^\\s\"'<>]*", "[the local page]", RegexOptions.IgnoreCase);
            s = Regex.Replace(s, "https?://([^/\\s\"'<>:]+)[^\\s\"'<>]*", m => "[an address at " + m.Groups[1].Value.ToLowerInvariant() + "]", RegexOptions.IgnoreCase);
            s = Regex.Replace(s, "[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+", "[an email]");
            s = Regex.Replace(s, "\u201c[^\u201d]*\u201d|\"[^\"]*\"|(?<=^|[\\s(:=\\[])'[^'\\r\\n]{1,300}'(?=$|[\\s),.;:\\]])", "[quoted words]");
            s = Regex.Replace(s, "(?i)\\b[a-z]:[\\\\/][^\"'<>|\\r\\n]*|\\\\\\\\[^\\s\\\\]+\\\\[^\"'<>|\\r\\n]*|~[\\\\/][^\"'<>|\\r\\n]*|(?<![\\w.])/(users|home|tmp|var|mnt|private|opt|root|srv)/[^\"'<>|\\r\\n]*", "[a folder]");
            s = Regex.Replace(s, "(?i)token=[^\\s&\"']+", "token=[hidden]");
            s = Regex.Replace(s, "(?i)\\bbearer\\s+\\S+", "Bearer [hidden]");
            s = Regex.Replace(s, "(?i)\\b(sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abpr]|glpat|AKIA)[-_]?[A-Za-z0-9_-]{8,}", "[a key]");
            s = Regex.Replace(s, "[A-Za-z0-9+/_=-]{24,}", "[a long code]");
            // Between backticks: a file, a branch, a command with them in it. Only cli-baton's own commands stay.
            s = Regex.Replace(s, "`([^`\\r\\n]*)`", m => Regex.IsMatch(m.Groups[1].Value, "^cli-baton( [a-z-]+)*( --?[a-z-]+)*$") ? m.Value : "[words between backticks]");
            // Files: a relative path, a name with a file ending, a dotfile.
            s = Regex.Replace(s, "(?<![\\w.\\[\\]/\\\\-])[\\w@.+-]*[A-Za-z_][\\w@.+-]*(?:[\\\\/][\\w@.+-]+)+[\\\\/]?", "[a file]");
            s = Regex.Replace(s, "(?<!\\[an address at )(?<![\\w.\\[/\\\\-])[\\w@+-][\\w@.+-]*\\.[A-Za-z][A-Za-z0-9]{0,7}\\b(?![\\w(])", m => OwnFile(m.Value) ? m.Value : "[a file]");
            s = Regex.Replace(s, "(?<![\\w.\\]])\\.[A-Za-z_][\\w.-]*", "[a file]");
            foreach (var name in Names())
                s = Regex.Replace(s, "(?i)(?<![\\w])" + Regex.Escape(name) + "(?![\\w])", "[a name]");
            return s;
        }

        /// <summary>Your user name, the folder of your profile and the computer's name: never in a report.</summary>
        static IEnumerable<string> Names()
        {
            var all = new List<string> { Environment.UserName, Environment.MachineName, Path.GetFileName((Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) ?? "").TrimEnd('\\')) };
            var extra = Environment.GetEnvironmentVariable("CLI_BATON_REPORT_TEST_NAMES"); // CI: made-up names, as yours would be
            if (!string.IsNullOrEmpty(extra)) all.AddRange(extra.Split('|'));
            foreach (var n in all) if (!string.IsNullOrEmpty(n) && n.Trim().Length >= 3) yield return n.Trim();
        }

        /// <summary>cli-baton's and Node's own files, which say nothing about you.</summary>
        static bool OwnFile(string name)
        {
            var n = name.ToLowerInvariant();
            return n.StartsWith("cli-baton") || n == "node.exe" || n == "node.js" || n == "app.log" || n == "msedgewebview2.exe";
        }
    }

    /// <summary>
    /// cli-baton's own messages, as the build lists them from its source in report-lines.txt (windows/report-lines.mjs):
    /// fixed words around gaps. A line that is one of them keeps its words; a gap keeps only a time, a number, an
    /// agent's name or words cli-baton itself wrote, else it is "…" (or, when it holds another message, that one).
    /// </summary>
    static class Messages
    {
        class One { public string[] Words; public string Key; public int Weight; public Regex Match; }
        static List<One> all;
        static HashSet<string> fixedWords;
        static readonly string[] Agents = { "Claude Code", "Gemini CLI", "OpenCode", "Antigravity", "Codex", "Cursor", "Copilot", "Qwen Code", "Pi" };
        static readonly HashSet<string> SafeWords = new HashSet<string>(("am pm a.m. p.m. in at about ago until from to on off and or of tomorrow today yesterday " +
            "ms s sec secs second seconds min mins minute minutes h hr hrs hour hours day days week weeks no yes none one two three").Split(' '));

        static void Load()
        {
            if (all != null) return;
            all = new List<One>();
            fixedWords = new HashSet<string>(StringComparer.Ordinal);
            try
            {
                var file = Environment.GetEnvironmentVariable("CLI_BATON_REPORT_LINES"); // CI: the list from this checkout
                if (string.IsNullOrEmpty(file)) file = Path.Combine(Paths.AppDir, "report-lines.txt");
                if (!File.Exists(file)) return;
                foreach (var l in File.ReadAllLines(file, Encoding.UTF8))
                {
                    if (l.StartsWith("F\t")) { fixedWords.Add(l.Substring(2)); continue; }
                    if (!l.StartsWith("T\t")) continue;
                    var w = l.Substring(2).Split('\u001f');
                    var key = ""; int weight = 0;
                    foreach (var x in w) { weight += x.Length; if (x.Length > key.Length) key = x; }
                    var re = new StringBuilder("^");
                    for (int i = 0; i < w.Length; i++) { if (i > 0) re.Append("(.*?)"); re.Append(Regex.Escape(i == 0 ? w[i].TrimStart() : w[i])); }
                    re.Append("$");
                    all.Add(new One { Words = w, Key = key.Trim(), Weight = weight, Match = new Regex(re.ToString(), RegexOptions.CultureInvariant) });
                }
            }
            catch (Exception) { }
        }

        /// <summary>The line with its gaps filled safely, or null when it isn't one of cli-baton's messages.</summary>
        public static string Render(string text, int depth)
        {
            Load();
            if (depth > 3 || text.Length == 0) return null;
            var lead = text.Substring(0, text.Length - text.TrimStart().Length);
            var body = text.Substring(lead.Length);
            One best = null; Match got = null;
            foreach (var m in all)
            {
                if (best != null && m.Weight <= best.Weight) continue;
                if (m.Key.Length > 0 && body.IndexOf(m.Key, StringComparison.Ordinal) < 0) continue;
                var r = m.Match.Match(body);
                if (r.Success) { best = m; got = r; }
            }
            if (best == null) return null;
            var sb = new StringBuilder(lead);
            sb.Append(best.Words[0].TrimStart());
            for (int i = 1; i < best.Words.Length; i++)
            {
                var gap = got.Groups[i].Value;
                if (gap.Length == 0 || Safe(gap)) sb.Append(gap);
                else sb.Append(Render(gap, depth + 1) ?? "…");
                sb.Append(best.Words[i]);
            }
            return sb.ToString();
        }

        static bool Safe(string gap)
        {
            var t = gap.Trim();
            if (fixedWords.Contains(t)) return true;
            foreach (var a in Agents) t = Regex.Replace(t, "(?<![\\w])" + Regex.Escape(a) + "(?![\\w])", " ");
            foreach (var w in Regex.Split(t.Trim(), "\\s+"))
            {
                if (w.Length == 0) continue;
                if (Regex.IsMatch(w, "^[(\\[]?[\\d:.,%+-]*\\d[\\d:.,%+-]*(ms|s|m|h|d|k|x)?[)\\],.;]?$")) continue;
                if (SafeWords.Contains(w.ToLowerInvariant().Trim('(', ')', ',', '.', ';'))) continue;
                return false;
            }
            return true;
        }
    }

    /// <summary>
    /// Another cli-baton than the app's own (D-340): the install script's (CLI_BATON_HOME, else
    /// %USERPROFILE%\.cli-baton\app, with its marker), or a `cli-baton` command on PATH that isn't the app's,
    /// as npm or the install script in another folder leaves it.
    /// </summary>
    static class OtherInstall
    {
        /// <summary>Where it is, or null. Entry is its cli-baton.js, or null when it can't be told.</summary>
        public static string Find(out string entry)
        {
            entry = null;
            var home = Environment.GetEnvironmentVariable("CLI_BATON_HOME");
            if (string.IsNullOrEmpty(home)) home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".cli-baton", "app");
            if (File.Exists(Path.Combine(home, ".cli-baton-install.json")))
            {
                var e = Path.Combine(home, "packages", "core", "bin", "cli-baton.js");
                entry = File.Exists(e) ? e : null;
                return home;
            }
            foreach (var d in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            {
                try
                {
                    var dir = d.Trim().TrimEnd('\\');
                    if (dir.Length == 0 || dir.StartsWith(Paths.AppDir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) continue;
                    if (!File.Exists(Path.Combine(dir, "cli-baton.cmd")) && !File.Exists(Path.Combine(dir, "cli-baton.ps1")) && !File.Exists(Path.Combine(dir, "cli-baton.exe"))) continue;
                    // npm's shim sits beside node_modules\cli-baton (a link to the install script's copy, too).
                    var e = Path.Combine(dir, "node_modules", "cli-baton", "bin", "cli-baton.js");
                    entry = File.Exists(e) ? e : null;
                    return dir;
                }
                catch (Exception) { }
            }
            return null;
        }
    }

    /// <summary>
    /// The engine: `cli-baton dashboard --port 0` (the page and its data) and `cli-baton watch` (which notices
    /// limits), each in a job object, so they end with the app even when it is killed. A relay either of them
    /// starts is not in it: a task carries on when the app quits, crashes or updates.
    /// </summary>
    class Engine : IDisposable
    {
        public string BaseUrl;
        public string Token;
        public string Node;
        public string Entry;
        public string Problem;
        Process dashboard, watcher;
        readonly IntPtr job;
        bool quitting;
        /// <summary>The dashboard (after it had answered) or the watcher ended while the app runs: "dashboard" or "watch".</summary>
        public event Action<string> Stopped;
        void Tell(string which) { var h = Stopped; if (h != null && !quitting) h(which); }

        public Engine()
        {
            job = Native.CreateKillOnCloseJob();
        }

        /// <summary>
        /// Node: the app's own (node\node.exe beside it), else one on PATH. cli-baton: an install made with the
        /// install script (%USERPROFILE%\.cli-baton\app), whose settings and state are the same folders, else the
        /// app's own copy. CLI_BATON_APP_NODE and CLI_BATON_APP_ENTRY name others (tests).
        /// </summary>
        public static string FindNode()
        {
            var env = Environment.GetEnvironmentVariable("CLI_BATON_APP_NODE");
            if (!string.IsNullOrEmpty(env) && File.Exists(env)) return env;
            var own = Path.Combine(Paths.AppDir, "node", "node.exe");
            if (File.Exists(own)) return own;
            foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            {
                try { var p = Path.Combine(dir.Trim(), "node.exe"); if (File.Exists(p)) return p; } catch (Exception) { }
            }
            return null;
        }

        public static string FindEntry(out string from)
        {
            var env = Environment.GetEnvironmentVariable("CLI_BATON_APP_ENTRY");
            if (!string.IsNullOrEmpty(env) && File.Exists(env)) { from = "CLI_BATON_APP_ENTRY"; return env; }
            string script;
            var where = OtherInstall.Find(out script);
            if (script != null && File.Exists(Path.Combine(Path.GetDirectoryName(Path.GetDirectoryName(script)), "app", "index.html"))) { from = "the existing install in " + where; return script; }
            var own = Path.Combine(Paths.AppDir, "engine", "packages", "core", "bin", "cli-baton.js");
            from = where == null ? "the app" : "the app (the cli-baton in " + where + " has no page for the window)";
            return File.Exists(own) ? own : null;
        }

        ProcessStartInfo Info(params string[] args)
        {
            var sb = new StringBuilder(Quote(Entry));
            foreach (var a in args) sb.Append(' ').Append(Quote(a));
            var psi = new ProcessStartInfo(Node, sb.ToString());
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            psi.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            psi.EnvironmentVariables["CLI_BATON_FROM_APP"] = "1";
            psi.EnvironmentVariables["CLI_BATON_APP"] = Application.ExecutablePath;
            psi.EnvironmentVariables["NO_COLOR"] = "1";
            return psi;
        }

        static string Quote(string a) { return "\"" + a.Replace("\"", "\\\"") + "\""; }

        /// <summary>Starts the dashboard and waits for its address. False with Problem set when it can't.</summary>
        public bool Start(int timeoutMs)
        {
            string from;
            BaseUrl = null; Token = null; Problem = null;
            Node = FindNode();
            Entry = FindEntry(out from);
            if (Node == null) { Problem = "Node wasn't found: the app's own copy is missing. Reinstalling cli-baton puts it back."; return false; }
            if (Entry == null) { Problem = "cli-baton itself wasn't found beside the app. Reinstalling cli-baton puts it back."; return false; }
            Log.Write("engine: node " + Node + ", cli-baton from " + from + " (" + Entry + ")");
            var ready = new ManualResetEvent(false);
            var url = new Regex("^dashboard: (http://127\\.0\\.0\\.1:\\d+)/#token=([A-Za-z0-9_\\-]+)\\s*$");
            var answered = false;
            try
            {
                var d = new Process { StartInfo = Info("dashboard", "--port", "0"), EnableRaisingEvents = true };
                dashboard = d;
                dashboard.OutputDataReceived += (s, e) =>
                {
                    if (e.Data == null) return;
                    var m = url.Match(e.Data);
                    if (m.Success && BaseUrl == null) { BaseUrl = m.Groups[1].Value; Token = m.Groups[2].Value; ready.Set(); }
                    else Log.Write("dashboard: " + e.Data);
                };
                dashboard.ErrorDataReceived += (s, e) => { if (e.Data != null) Log.Write("dashboard! " + e.Data); };
                d.Exited += (s, e) => { ready.Set(); if (answered) Tell("dashboard"); };
                dashboard.Start();
                Native.AddToJob(job, dashboard);
                dashboard.BeginOutputReadLine();
                dashboard.BeginErrorReadLine();
            }
            catch (Exception e) { Problem = "The dashboard didn't start: " + e.Message; return false; }
            ready.WaitOne(timeoutMs);
            answered = BaseUrl != null && !dashboard.HasExited;
            if (BaseUrl == null) { Problem = dashboard.HasExited ? "The dashboard stopped as it started. The details are in " + Log.Path : "The dashboard didn't answer within " + (timeoutMs / 1000) + " seconds."; return false; }
            return true;
        }

        /// <summary>
        /// The watcher, unless one runs already (an install's own, started at login): `watch` refuses a second
        /// one by itself, through its lock, and that refusal is only logged.
        /// </summary>
        public void StartWatcher()
        {
            if (Node == null || Entry == null) return;
            try
            {
                var w = new Process { StartInfo = Info("watch"), EnableRaisingEvents = true };
                watcher = w;
                // Ended by itself with 0: done, or another watcher already runs (an install's own). Anything else: it stopped.
                w.Exited += (s, e) => { int code = 0; try { code = w.ExitCode; } catch (Exception) { } if (code != 0) Tell("watch"); };
                watcher.OutputDataReceived += (s, e) => { if (e.Data != null) Log.Write("watch: " + e.Data); };
                watcher.ErrorDataReceived += (s, e) => { if (e.Data != null) Log.Write("watch! " + e.Data); };
                watcher.Start();
                Native.AddToJob(job, watcher);
                watcher.BeginOutputReadLine();
                watcher.BeginErrorReadLine();
            }
            catch (Exception e) { Log.Write("watch didn't start: " + e.Message); }
        }

        public bool Alive { get { try { return dashboard != null && !dashboard.HasExited; } catch (Exception) { return false; } } }

        /// <summary>The ids of the app's own dashboard and watcher: whatever else runs on its Node is a task.</summary>
        public int[] OwnIds()
        {
            var ids = new List<int>();
            foreach (var p in new[] { dashboard, watcher }) { try { if (p != null && !p.HasExited) ids.Add(p.Id); } catch (Exception) { } }
            return ids.ToArray();
        }

        /// <summary>GET a path of the dashboard with the token; null when it doesn't answer.</summary>
        public string Get(string path, int timeoutMs)
        {
            if (BaseUrl == null) return null;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(BaseUrl + path);
                req.Headers["Authorization"] = "Bearer " + Token;
                req.Timeout = timeoutMs;
                req.Proxy = null;
                using (var res = (HttpWebResponse)req.GetResponse())
                using (var r = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return r.ReadToEnd();
            }
            catch (Exception) { return null; }
        }

        public void Dispose()
        {
            quitting = true;
            foreach (var p in new[] { dashboard, watcher })
            {
                try { if (p != null && !p.HasExited) p.Kill(); } catch (Exception) { }
            }
            Native.CloseHandle(job);
        }
    }

    /// <summary>The app: the window, the tray icon and its panel, all on one thread.</summary>
    class AppContext : ApplicationContext
    {
        public int ExitCode;
        readonly Options opts;
        readonly Engine engine = new Engine();
        readonly NotifyIcon tray = new NotifyIcon();
        readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer();
        // Hidden for a minute or more, the page is let go: WebView2's processes end, as at login (--tray).
        readonly System.Windows.Forms.Timer letGo = new System.Windows.Forms.Timer();
        int hiddenTicks;
        readonly EventWaitHandle showEvent;
        readonly EventWaitHandle quitEvent;
        MainWindow window;
        PanelWindow panel;
        CoreWebView2Environment env;
        string mood = "loading", headline = "Starting…";
        bool paused;
        bool toldAboutTray;

        public AppContext(Options o)
        {
            opts = o;
            showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ShowEventName);
            var listen = new Thread(() => { while (true) { showEvent.WaitOne(); try { window.BeginInvoke((Action)(() => { var g = Notes.TakeGo(); if (g != null) GoTo(g); else ShowWindow(); })); } catch (Exception) { } } });
            listen.IsBackground = true;
            listen.Start();
            // The installer (an update) and the uninstaller ask the running app to quit through this.
            quitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.QuitEventName);
            var quit = new Thread(() => { quitEvent.WaitOne(); try { window.BeginInvoke((Action)(() => Quit())); } catch (Exception) { } });
            quit.IsBackground = true;
            quit.Start();

            // Its name and icon on cli-baton's notifications, and the address a click on one opens.
            if (o.SmokeOut == null) Notes.Register();
            if (o.Go != null) { pendingGo = o.Go; Log.Write("opened from a notification: " + o.Go); }

            tray.Text = "cli-baton";
            tray.Icon = Icons.Tray("loading");
            tray.Visible = true;
            tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) TogglePanel(); };
            var menu = new ContextMenuStrip();
            menu.Items.Add("Open cli-baton", null, (s, e) => ShowWindow());
            var pauseItem = new ToolStripMenuItem("Pause", null, (s, e) => TogglePause());
            menu.Items.Add(pauseItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Quit cli-baton", null, (s, e) => Quit());
            menu.Opening += (s, e) => { pauseItem.Text = paused ? "Resume" : "Pause"; };
            tray.ContextMenuStrip = menu;

            window = new MainWindow(this);
            // The window's handle is made now, hidden or not: other threads hand work to it through BeginInvoke.
            if (window.Handle == IntPtr.Zero) Log.Write("no window handle");
            window.FormClosing += (s, e) =>
            {
                if (e.CloseReason == CloseReason.UserClosing && opts.SmokeOut == null) { e.Cancel = true; HideWindow(); }
            };
            engine.Stopped += which => { try { window.BeginInvoke((Action)(() => EngineStopped(which))); } catch (Exception) { } };
            var start = new Thread(() =>
            {
                var ok = engine.Start(60000);
                if (ok) engine.StartWatcher();
                window.BeginInvoke((Action)(() => Started(ok)));
            });
            start.IsBackground = true;
            start.Start();
            if (!o.Tray || o.SmokeOut != null) window.Show();

            poll.Interval = 45000; // the icon by the clock: once in 45 seconds, a small read
            poll.Tick += (s, e) => RefreshTray();
            letGo.Interval = o.MemoryOut != null ? 5000 : 60000;
            letGo.Tick += (s, e) =>
            {
                var shown = window.Visible || (panel != null && panel.Visible);
                hiddenTicks = shown || viewTask == null ? 0 : hiddenTicks + 1;
                if (hiddenTicks >= 2) LetPageGo();
            };
            letGo.Start();
        }

        bool engineOk;
        readonly List<DateTime> restarts = new List<DateTime>();

        /// <summary>
        /// The dashboard or the watcher stopped (it crashed, or something ended it): it starts again, and the window
        /// follows the new dashboard. Three times in ten minutes, and it is left stopped, with what to do.
        /// </summary>
        void EngineStopped(string which)
        {
            restarts.RemoveAll(t => (DateTime.UtcNow - t).TotalMinutes > 10);
            if (restarts.Count >= 3)
            {
                Log.Write(which + " stopped again; left stopped after 3 starts in 10 minutes");
                if (which == "watch") return;
                engineOk = false;
                engine.Problem = "Its background part stopped three times in a few minutes, so it was left stopped.";
                SetState("offline", engine.Problem, false);
                window.ShowOffline(engine.Problem);
                return;
            }
            restarts.Add(DateTime.UtcNow);
            Log.Write(which + " stopped; starting it again");
            if (which == "watch") { engine.StartWatcher(); return; }
            SetState("offline", "cli-baton's background part stopped. It is starting again.", false);
            var again = new Thread(() =>
            {
                var ok = engine.Start(60000);
                try { window.BeginInvoke((Action)(() => Restarted(ok))); } catch (Exception) { }
            });
            again.IsBackground = true;
            again.Start();
        }

        void Restarted(bool ok)
        {
            engineOk = ok;
            if (!ok) { Log.Write("engine: " + engine.Problem); SetState("offline", engine.Problem, false); window.ShowOffline(engine.Problem); return; }
            Log.Write("dashboard started again");
            restartedOnce = true;
            // The panel showed the old address: it is made again when it opens.
            if (panel != null) { panel.Close(); panel.Dispose(); panel = null; }
            pageReady = false;
            if (window.HasView) { window.Open(engine); viewTask = Task.FromResult(true); }
            else if (window.Visible) { viewTask = null; EnsureView(); }
            RefreshTray();
        }
        bool restartedOnce;

        void Started(bool ok)
        {
            engineMs = (long)(DateTime.Now - Process.GetCurrentProcess().StartTime).TotalMilliseconds;
            engineOk = ok;
            if (!ok) Log.Write("engine: " + engine.Problem);
            // At login (--tray) nothing is drawn until you open it: no browser runs while the window is hidden.
            if (window.Visible) EnsureView();
            if (ok) { RefreshTray(); poll.Start(); }
            else SetState("offline", engine.Problem, false);
        }

        Task<bool> viewTask;
        /// <summary>WebView2 and the page, made the first time they are needed.</summary>
        Task<bool> EnsureView()
        {
            if (viewTask == null) { pageReady = false; viewTask = MakeView(); }
            return viewTask;
        }

        async Task<bool> MakeView()
        {
            try
            {
                env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Paths.DataDir, "webview"));
            }
            catch (WebView2RuntimeNotFoundException)
            {
                Log.Write("WebView2 runtime not found");
                window.ShowNoWebView(null, engineOk ? engine.BaseUrl + "/app#token=" + engine.Token : null);
                Smoke(false, "WebView2 runtime not found");
                return false;
            }
            catch (Exception e)
            {
                // Installed but broken, or its folder can't be written (a full drive, a folder without access).
                Log.Write("WebView2 didn't start: " + e.Message);
                window.ShowNoWebView(e.Message, engineOk ? engine.BaseUrl + "/app#token=" + engine.Token : null);
                Smoke(false, "WebView2 didn't start: " + e.Message);
                return false;
            }
            try { await window.Attach(env); }
            catch (Exception e)
            {
                Log.Write("WebView2 didn't start: " + e.Message);
                window.ShowNoWebView(e.Message, engineOk ? engine.BaseUrl + "/app#token=" + engine.Token : null);
                Smoke(false, "WebView2 didn't start: " + e.Message);
                return false;
            }
            if (!engineOk)
            {
                window.ShowOffline(engine.Problem);
                Smoke(false, engine.Problem);
                return false;
            }
            window.Open(engine);
            return true;
        }

        /// <summary>
        /// Hidden by the clock, the page and the panel are closed and WebView2's processes end; the window and the
        /// panel make them again when they open, which takes about a second. The tray keeps its own small read.
        /// </summary>
        void LetPageGo()
        {
            hiddenTicks = 0;
            if (viewTask == null || !viewTask.IsCompleted) return;
            if (panel != null) { panel.Close(); panel.Dispose(); panel = null; }
            window.DropView();
            env = null;
            viewTask = null;
            pageReady = false;
            Log.Write("hidden: the page was let go; it opens again with the window");
        }

        /// <summary>The page says what it shows (mood, headline): the tray follows it at once.</summary>
        public void FromPage(string type, string a, string b)
        {
            if (type == "state") { SetState(a, b, b != null && a == "paused"); if (opts.SmokeOut != null && a != "loading" && a != "offline") SmokeState(); if (opts.MemoryOut != null && a != "loading" && a != "offline") MemoryStep(); }
            else if (type == "open") ShowWindow();
            else if (type == "panel-size") { int h; if (panel != null && int.TryParse(a, out h)) panel.FitHeight(h); }
            else if (type == "hide") HideWindow();
            else if (type == "external") OpenExternal(a);
            else if (type == "autostart") { Autostart.Set(a == "on"); window.SendHost(); }
            else if (type == "update-check") Updates.Check(window);
            else if (type == "update-install") Updates.Install(window, engine.OwnIds());
            else if (type == "uninstall") { try { Process.Start(new ProcessStartInfo(Application.ExecutablePath, "--uninstall") { UseShellExecute = false }); } catch (Exception e) { Log.Write("uninstall: " + e.Message); } }
            else if (type == "ready" && a == "panel") window.SendHost();
            else if (type == "ready")
            {
                // The page a click asked for waits until the window's page can go there, and is used once.
                pageReady = true;
                window.SendHost();
                if (pendingGo != null) { window.Post("{\"type\":\"go\",\"page\":\"" + pendingGo + "\"}"); pendingGo = null; }
            }
            else if (type == "copy-report") CopyReport();
        }

        /// <summary>The report, to the clipboard only.</summary>
        public static void CopyReport()
        {
            try { Clipboard.SetText(Report.Build(Log.Path)); Log.Write("a report was copied to the clipboard"); } catch (Exception e) { Log.Write("copy a report: " + e.Message); }
        }

        void SetState(string m, string h, bool p)
        {
            mood = m ?? "loading"; headline = h ?? ""; paused = mood == "paused";
            var tip = Icons.Tip(mood);
            tray.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
            var old = tray.Icon;
            tray.Icon = Icons.Tray(mood);
            if (old != null) old.Dispose();
            if (panel != null) panel.Refresh(engine);
        }

        void RefreshTray()
        {
            var t = new Thread(() =>
            {
                var json = engine.Alive ? engine.Get("/tray.json", 20000) : null;
                string m = "offline", h = "cli-baton isn't answering.";
                if (json != null) { m = Json.Str(json, "mood") ?? "offline"; h = Json.Str(json, "headline") ?? ""; }
                try { window.BeginInvoke((Action)(() => SetState(m, h, m == "paused"))); } catch (Exception) { }
            });
            t.IsBackground = true;
            t.Start();
        }

        void TogglePause()
        {
            if (engine.BaseUrl == null) return;
            var want = !paused;
            var t = new Thread(() =>
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(engine.BaseUrl + "/pause");
                    req.Method = "POST"; req.ContentType = "application/json"; req.Proxy = null; req.Timeout = 15000;
                    req.Headers["Authorization"] = "Bearer " + engine.Token;
                    var body = Encoding.UTF8.GetBytes(want ? "{\"paused\":true}" : "{\"paused\":false}");
                    using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                    using (req.GetResponse()) { }
                }
                catch (Exception e) { Log.Write("pause: " + e.Message); }
                RefreshTray();
                try { window.BeginInvoke((Action)(() => window.Reload())); } catch (Exception) { }
            });
            t.IsBackground = true;
            t.Start();
        }

        async void TogglePanel()
        {
            if (engine.BaseUrl == null) { ShowWindow(); return; }
            if (panel != null && panel.Visible) { panel.Hide(); return; }
            if (!await EnsureView()) { ShowWindow(); return; }
            if (panel == null) panel = new PanelWindow(this, env, engine);
            panel.ShowNearTray();
        }

        string pendingGo;
        bool pageReady;

        /// <summary>The window on a page of the bar, as a click on a notification asks: now if its page is ready, else
        /// as soon as it says so.</summary>
        public void GoTo(string to)
        {
            Log.Write("notification clicked: " + to);
            pendingGo = to;
            ShowWindow();
            if (pageReady) { window.Post("{\"type\":\"go\",\"page\":\"" + to + "\"}"); pendingGo = null; }
        }

        public void ShowWindow()
        {
            if (panel != null) panel.Hide();
            window.ShowAndResume();
            if (viewTask == null && (engineOk || engine.Problem != null)) EnsureView();
        }

        void HideWindow()
        {
            window.HideAndSuspend();
            if (!toldAboutTray)
            {
                toldAboutTray = true;
                tray.ShowBalloonTip(4000, "cli-baton is still watching", "It waits by the clock. Click the icon to see what's going on, or right-click to quit.", ToolTipIcon.None);
            }
        }

        public static void OpenExternal(string url)
        {
            // Only web pages: a pull request, the agents' download pages. Never a file or a program.
            if (url == null || !Regex.IsMatch(url, "^https://[^\\s\"<>]+$")) return;
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch (Exception e) { Log.Write("open: " + e.Message); }
        }

        void Quit()
        {
            tray.Visible = false;
            engine.Dispose();
            ExitThread();
        }

        /// <summary>
        /// CI: the first state shown ends the smoke test. With CLI_BATON_APP_TEST_KILL=dashboard, the dashboard is
        /// ended there instead, and the test ends once the page shows a state from the dashboard started again.
        /// </summary>
        void SmokeState()
        {
            if (Environment.GetEnvironmentVariable("CLI_BATON_APP_TEST_KILL") == "dashboard" && !restartedOnce)
            {
                if (killedForTest) return;
                killedForTest = true;
                var ids = engine.OwnIds();
                Log.Write("test: ending the dashboard");
                try { Process.GetProcessById(ids[0]).Kill(); } catch (Exception e) { Log.Write("test: " + e.Message); }
                return;
            }
            Smoke(true, null);
        }
        bool killedForTest;

        /// <summary>CI: once the page has shown its first state (or failed), write the result and a picture, then quit.</summary>
        async void Smoke(bool ok, string problem)
        {
            if (opts.SmokeOut == null || smoked) return;
            smoked = true;
            shownMs = (long)(DateTime.Now - Process.GetCurrentProcess().StartTime).TotalMilliseconds;
            string shot = null;
            if (ok && opts.SmokeShot != null) { await Task.Delay(1500); shot = await window.CaptureTo(opts.SmokeShot) ? opts.SmokeShot : null; }
            // How big the page draws, for CI's check of Windows' text size (1 at 100% on a 100% screen).
            var dpr = ok ? await window.Script("window.devicePixelRatio") : null;
            var json = "{\"ok\":" + (ok ? "true" : "false") + ",\"mood\":" + Json.Quote(mood) + ",\"headline\":" + Json.Quote(headline) + ",\"problem\":" + Json.Quote(problem) + ",\"node\":" + Json.Quote(engine.Node) + ",\"entry\":" + Json.Quote(engine.Entry) + ",\"webview\":" + Json.Quote(env != null ? env.BrowserVersionString : null) + ",\"shot\":" + Json.Quote(shot) + ",\"dpr\":" + (dpr ?? "null") + ",\"restarted\":" + (restartedOnce ? "true" : "false") + ",\"engineMs\":" + engineMs + ",\"shownMs\":" + shownMs + "}";
            File.WriteAllText(opts.SmokeOut, json);
            ExitCode = ok ? 0 : 1;
            Quit();
        }
        bool smoked;
        // CI's timings, from the app's start: the dashboard answering, and the page showing its first state.
        long engineMs = -1, shownMs = -1;

        /// <summary>
        /// CI: the memory of the app and every process it started (WebView2's, Node's), with the window open,
        /// hidden by the clock, and how long the page takes to show again. Written to the file, then it quits.
        /// </summary>
        async void MemoryStep()
        {
            if (memoryState == 1) { memoryBack.Stop(); memoryState = 2; return; }
            if (memoryState != 0) return;
            memoryState = -1;
            var me = Process.GetCurrentProcess().Id;
            await Task.Delay(10000);
            var open = Native.TreeMemory(me);
            HideWindow();
            await Task.Delay(20000);
            var hidden = Native.TreeMemory(me);
            memoryBack.Restart();
            memoryState = 1;
            ShowWindow();
            for (int i = 0; i < 300 && memoryState != 2; i++) await Task.Delay(100);
            var back = memoryState == 2 ? memoryBack.ElapsedMilliseconds : -1;
            await Task.Delay(5000);
            var again = Native.TreeMemory(me);
            File.WriteAllText(opts.MemoryOut, "{\"open\":" + open + ",\"hidden\":" + hidden + ",\"backMs\":" + back + ",\"openAgain\":" + again + "}");
            Quit();
        }
        int memoryState;
        readonly Stopwatch memoryBack = new Stopwatch();
    }

    /// <summary>The main window: the page, full size, with Windows' own title bar in the dark.</summary>
    class MainWindow : Form
    {
        readonly AppContext app;
        WebView2 view;
        Engine engine;
        // Said at once, until the first page is there (found by hand: the first start was an empty dark window for about 6 seconds).
        readonly Label starting = new Label { Text = "Starting…", Dock = DockStyle.Fill, ForeColor = Color.White, TextAlign = ContentAlignment.MiddleCenter, AccessibleName = "Starting…" };

        public MainWindow(AppContext a)
        {
            app = a;
            Text = "cli-baton";
            Icon = Icons.App();
            BackColor = Color.FromArgb(11, 16, 48);
            AutoScaleMode = AutoScaleMode.Dpi;
            StartPosition = FormStartPosition.CenterScreen;
            var area = Screen.PrimaryScreen.WorkingArea;
            Size = new Size(Math.Min(1180, area.Width - 40), Math.Min(800, area.Height - 40));
            MinimumSize = new Size(420, 380);
            Shown += (s, e) => Native.DarkTitleBar(Handle);
            starting.BackColor = BackColor;
            starting.Font = new Font("Segoe UI", 16f);
            Controls.Add(starting);
        }

        void HideStarting() { if (starting.Parent != null) Controls.Remove(starting); }

        public async Task Attach(CoreWebView2Environment env)
        {
            view = new WebView2();
            view.Dock = DockStyle.Fill;
            view.DefaultBackgroundColor = BackColor;
            Controls.Add(view);
            starting.BringToFront();
            await view.EnsureCoreWebView2Async(env);
            Pages.Lock(view.CoreWebView2, () => engine);
            view.CoreWebView2.WebMessageReceived += (s, e) => { if (Pages.Own(e.Source, engine)) Pages.OnMessage(app, e, false); };
            view.CoreWebView2.NavigationCompleted += (s, e) => HideStarting();
        }

        public bool HasView { get { return view != null && view.CoreWebView2 != null; } }

        public void Open(Engine e)
        {
            engine = e;
            view.CoreWebView2.Navigate(e.BaseUrl + "/app#token=" + e.Token);
        }

        /// <summary>Tells the page what only the window knows: its version, whether it starts with Windows, whether it was installed.</summary>
        public void SendHost()
        {
            Post("{\"type\":\"host\",\"version\":" + Json.Quote(Updates.Current) + ",\"autostart\":" + (Autostart.On ? "true" : "false") + ",\"installed\":" + (Uninstaller.Installed ? "true" : "false") + "}");
        }
        public void Post(string json) { try { if (view != null && view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsJson(json); } catch (Exception) { } }

        public void Reload() { if (view != null && view.CoreWebView2 != null && engine != null) view.CoreWebView2.PostWebMessageAsJson("{\"type\":\"refresh\"}"); }

        public void ShowOffline(string problem)
        {
            if (view == null || view.CoreWebView2 == null) return;
            view.CoreWebView2.NavigateToString(Pages.Offline(problem));
        }

        /// <summary>
        /// Without WebView2 (missing: problem null; broken or its folder not writable: what it said): what happened,
        /// the one page that fixes it, and how to open cli-baton again. Meanwhile the screen opens in the browser.
        /// </summary>
        public void ShowNoWebView(string problem, string browserUrl)
        {
            const string Page = "https://developer.microsoft.com/microsoft-edge/webview2/";
            var what = problem == null
                ? "cli-baton draws its window with Microsoft Edge WebView2, which Windows 11 includes and Windows 10 gets with Edge. It isn't on this computer."
                : "cli-baton draws its window with Microsoft Edge WebView2, and it didn't start (" + problem + "). If the drive is full, free some space; otherwise installing WebView2 again repairs it.";
            var text = what + "\n\nGet the WebView2 Runtime from Microsoft's page, then quit cli-baton from its icon by the clock (right-click it, then Quit cli-baton) and open it again from the Start menu."
                + (browserUrl != null ? "\n\nMeanwhile the same screen is open in your browser." : "");
            HideStarting();
            var box = new LinkLabel { Dock = DockStyle.Fill, ForeColor = Color.White, LinkColor = Color.FromArgb(168, 196, 255), ActiveLinkColor = Color.White, Font = new Font("Segoe UI", 13f), TextAlign = ContentAlignment.MiddleCenter, Padding = new Padding(32), Text = text };
            var at = text.IndexOf("Microsoft's page", StringComparison.Ordinal);
            box.Links.Add(at, "Microsoft's page".Length, Page);
            box.LinkClicked += (s, e) => AppContext.OpenExternal((string)e.Link.LinkData);
            box.AccessibleName = text;
            var copy = new Button { Text = "Copy a report", Dock = DockStyle.Bottom, Height = 48, FlatStyle = FlatStyle.Flat, ForeColor = Color.White, Font = new Font("Segoe UI", 12f), AccessibleDescription = "The version, Windows' version and the last lines of the log, without your names, folders, projects or keys, to your clipboard only." };
            copy.Click += (s, e) => { AppContext.CopyReport(); copy.Text = "Copied. Paste it where you ask for help; nothing was sent."; };
            Controls.Add(box);
            Controls.Add(copy);
            if (browserUrl != null) try { Process.Start(new ProcessStartInfo(browserUrl) { UseShellExecute = true }); } catch (Exception) { }
        }

        public void ShowAndResume()
        {
            if (view != null && view.CoreWebView2 != null) { view.Visible = true; try { view.CoreWebView2.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Normal; view.CoreWebView2.Resume(); } catch (Exception) { } }
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            Reload();
        }

        /// <summary>Hidden: the page is suspended, so it draws nothing and uses no processor, and holds less memory.</summary>
        public async void HideAndSuspend()
        {
            Hide();
            if (view == null || view.CoreWebView2 == null) return;
            view.Visible = false;
            try { view.CoreWebView2.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Low; } catch (Exception) { }
            try { await view.CoreWebView2.TrySuspendAsync(); } catch (Exception) { }
        }

        /// <summary>The page goes; Attach makes a new one when the window opens again.</summary>
        public void DropView()
        {
            if (view == null) return;
            Controls.Remove(view);
            view.Dispose();
            view = null;
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (WindowState == FormWindowState.Minimized && view != null && view.CoreWebView2 != null) { view.Visible = false; view.CoreWebView2.TrySuspendAsync(); }
            else if (view != null && !view.Visible && Visible) { view.Visible = true; try { view.CoreWebView2.Resume(); } catch (Exception) { } }
        }

        public async Task<string> Script(string js)
        {
            try { return view != null && view.CoreWebView2 != null ? await view.CoreWebView2.ExecuteScriptAsync(js) : null; } catch (Exception) { return null; }
        }

        public async Task<bool> CaptureTo(string file)
        {
            try
            {
                using (var fs = File.Create(file)) await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fs);
                return true;
            }
            catch (Exception e) { Log.Write("capture: " + e.Message); return false; }
        }
    }

    /// <summary>The panel by the clock: the same page, small, for the essentials. Closes when you click elsewhere.</summary>
    class PanelWindow : Form
    {
        readonly WebView2 view = new WebView2();
        readonly AppContext app;
        readonly CoreWebView2Environment env;
        Engine engine;
        bool ready;

        public PanelWindow(AppContext a, CoreWebView2Environment e, Engine en)
        {
            app = a; env = e; engine = en;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(11, 16, 48);
            AutoScaleMode = AutoScaleMode.Dpi;
            Size = new Size(380, 460);
            view.Dock = DockStyle.Fill;
            view.DefaultBackgroundColor = BackColor;
            Controls.Add(view);
            Deactivate += (s, ev) => Hide();
            KeyPreview = true;
            KeyDown += (s, ev) => { if (ev.KeyCode == Keys.Escape) Hide(); };
            Init();
        }

        async void Init()
        {
            await view.EnsureCoreWebView2Async(env);
            Pages.Lock(view.CoreWebView2, () => engine);
            view.CoreWebView2.WebMessageReceived += (s, e) => { if (Pages.Own(e.Source, engine)) Pages.OnMessage(app, e, true); };
            view.CoreWebView2.Navigate(engine.BaseUrl + "/app?panel=1#token=" + engine.Token);
            ready = true;
        }

        public void Refresh(Engine e) { if (ready && Visible) view.CoreWebView2.PostWebMessageAsJson("{\"type\":\"refresh\"}"); }

        /// <summary>
        /// As high as what is in it (found by hand: two scroll bars): the page says its height in CSS pixels; never more
        /// than most of the screen, where the page scrolls once, up and down only. By the clock at the bottom, it grows upward.
        /// </summary>
        public void FitHeight(int cssPixels)
        {
            if (cssPixels <= 0) return;
            var area = Screen.FromControl(this).WorkingArea;
            double zoom = 1;
            try { if (ready) zoom = view.ZoomFactor; } catch (Exception) { }
            float dpi = 96;
            try { using (var g = CreateGraphics()) dpi = g.DpiY; } catch (Exception) { }
            var h = (int)Math.Ceiling(cssPixels * zoom * dpi / 96.0);
            h = Math.Max(160, Math.Min(h, (int)(area.Height * 0.85)));
            if (Math.Abs(h - Height) <= 1) return;
            var atBottom = Top + Height >= area.Bottom - 16;
            Height = h;
            if (atBottom) Top = area.Bottom - Height - 8;
            else if (Top + Height > area.Bottom - 8) Top = Math.Max(area.Top + 8, area.Bottom - Height - 8);
        }

        public void ShowNearTray()
        {
            var area = Screen.FromPoint(Cursor.Position).WorkingArea;
            var x = Math.Min(Math.Max(area.Left + 8, Cursor.Position.X - Width / 2), area.Right - Width - 8);
            var y = Cursor.Position.Y > area.Top + area.Height / 2 ? area.Bottom - Height - 8 : area.Top + 8;
            Location = new Point(x, y);
            Show();
            Activate();
            Native.RoundCorners(Handle);
            if (ready) view.CoreWebView2.PostWebMessageAsJson("{\"type\":\"refresh\"}");
        }
    }

    /// <summary>What the page may do inside the app: stay on the dashboard's own address; web links open in the browser.</summary>
    static class Pages
    {
        public static void Lock(CoreWebView2 core, Func<Engine> engine)
        {
            core.Settings.AreDevToolsEnabled = Environment.GetEnvironmentVariable("CLI_BATON_APP_DEVTOOLS") == "1";
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsZoomControlEnabled = true;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.NavigationStarting += (s, e) =>
            {
                var en = engine();
                var own = en != null && en.BaseUrl != null && (e.Uri == en.BaseUrl || e.Uri.StartsWith(en.BaseUrl + "/"));
                if (own || e.Uri.StartsWith("data:") || e.Uri == "about:blank") return;
                e.Cancel = true;
                AppContext.OpenExternal(e.Uri);
            };
            core.NewWindowRequested += (s, e) =>
            {
                e.Handled = true;
                var en = engine();
                // The full dashboard, from Settings: in the browser, where it has always been.
                if (en != null && en.BaseUrl != null && e.Uri.StartsWith(en.BaseUrl + "/"))
                {
                    try { Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true }); } catch (Exception) { }
                    return;
                }
                AppContext.OpenExternal(e.Uri);
            };
            core.PermissionRequested += (s, e) => { e.State = CoreWebView2PermissionState.Deny; };
        }

        /// <summary>Whether an address is one of the dashboard's own pages: only they may ask the app to update or uninstall.</summary>
        public static bool Own(string uri, Engine en)
        {
            return uri != null && en != null && en.BaseUrl != null && (uri == en.BaseUrl || uri.StartsWith(en.BaseUrl + "/"));
        }

        public static void OnMessage(AppContext app, CoreWebView2WebMessageReceivedEventArgs e, bool panel)
        {
            string json;
            try { json = e.WebMessageAsJson; } catch (Exception) { return; }
            var type = Json.Str(json, "type");
            if (type == "state") app.FromPage("state", Json.Str(json, "mood"), Json.Str(json, "headline"));
            else if (type == "external") app.FromPage("external", Json.Str(json, "url"), null);
            else if (type == "autostart") app.FromPage("autostart", Json.Str(json, "on"), null);
            else if (type == "panel-size") app.FromPage("panel-size", Json.Str(json, "height"), null);
            else if (type == "ready") app.FromPage(type, panel ? "panel" : null, null);
            else if (type == "open" || type == "hide" || type == "update-check" || type == "update-install" || type == "uninstall" || type == "copy-report") app.FromPage(type, null, null);
        }

        /// <summary>"Copy a report" on a screen of the app's own: it asks the app, which puts the report on the clipboard.</summary>
        const string ReportButton = "<p style='margin-top:22px'><button id=r style='font:inherit;padding:10px 18px;border-radius:10px;border:1px solid #a8c4ff;background:#1a2466;color:#fff;cursor:pointer'>Copy a report</button></p><p id=rs style='font-size:15px'>For asking for help: the version, Windows' version and the last lines of the log, without your names, folders, projects or keys. It only goes to your clipboard; you choose where to paste it.</p><script>document.getElementById('r').onclick=function(){window.chrome.webview.postMessage({type:'copy-report'});document.getElementById('rs').textContent='Copied. Paste it where you ask for help; nothing was sent.';};</script>";

        /// <summary>When the dashboard can't start: the same calm screen, said plainly, with the way to the details.</summary>
        public static string Offline(string problem)
        {
            var p = WebUtility.HtmlEncode(problem ?? "It stopped.");
            return "<!doctype html><meta charset=utf-8><style>body{margin:0;height:100vh;display:grid;place-items:center;background:#0b1030;color:#fff;font:17px/1.5 'Segoe UI',system-ui,sans-serif}main{max-width:560px;padding:32px}h1{font-size:26px;font-weight:600;margin:0 0 12px}p{margin:0 0 10px;color:#dfe3ff}</style><main><h1>cli-baton isn't answering.</h1><p>" + p + "</p><p>To start it again, quit cli-baton from its icon by the clock (right-click the icon, then Quit cli-baton), and open it again from the Start menu. Closing this window isn't enough: it keeps running by the clock.</p><p>If it happens again, the details are in " + WebUtility.HtmlEncode(Log.Path) + ".</p>" + ReportButton + "</main>";
        }
    }

    /// <summary>Start with Windows: one value under HKCU's Run key, pointing at this cli-baton.exe, started by the clock.</summary>
    static class Autostart
    {
        const string Key = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
        public static bool On
        {
            get { try { using (var k = Registry.CurrentUser.OpenSubKey(Key)) { var v = k == null ? null : k.GetValue("cli-baton") as string; return v != null && v.IndexOf(Application.ExecutablePath, StringComparison.OrdinalIgnoreCase) >= 0; } } catch (Exception) { return false; } }
        }
        public static void Set(bool on)
        {
            try
            {
                using (var k = Registry.CurrentUser.CreateSubKey(Key))
                {
                    if (on) k.SetValue("cli-baton", "\"" + Application.ExecutablePath + "\" --tray");
                    else k.DeleteValue("cli-baton", false);
                }
            }
            catch (Exception e) { Log.Write("autostart: " + e.Message); }
        }
    }

    /// <summary>
    /// Updates: the newest release on GitHub, if one is published with an installer and its checksum. The
    /// installer is checked against that checksum, then run without a window: it closes this app, swaps the
    /// folder and starts the new one. Nothing is downloaded until you choose to install.
    /// </summary>
    static class Updates
    {
        const string Latest = "https://api.github.com/repos/blakpantherg2127-debug/cli-baton/releases/latest";
        static string setupUrl, sumUrl, newVersion;
        public static string Current { get { var v = typeof(Updates).Assembly.GetName().Version; return v.Major + "." + v.Minor + "." + v.Build; } }

        static string Fetch(string url)
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.UserAgent = "cli-baton-app";
            req.Accept = "application/vnd.github+json";
            req.Timeout = 20000;
            using (var res = (HttpWebResponse)req.GetResponse())
            using (var r = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return r.ReadToEnd();
        }

        const string Downloads = "https://github.com/blakpantherg2127-debug/cli-baton/releases/download/";

        /// <summary>
        /// What a release's description offers: null and the version with its installer and checksum, or why
        /// nothing is offered. Only a newer version, and only files of this project's own release of that
        /// version: not another repository's, another release's or a plain http address (D-346).
        /// </summary>
        public static string Decide(string json, string current, out string tag, out string setup, out string sum)
        {
            setup = null; sum = null;
            var raw = Json.Str(json, "tag_name") ?? "";
            tag = raw.TrimStart('v');
            Version have, got;
            if (!Regex.IsMatch(raw, "^v?\\d{1,4}\\.\\d{1,4}\\.\\d{1,4}$") || !Version.TryParse(current, out have) || !Version.TryParse(tag, out got) || got <= have) { tag = null; return "You have the newest version (" + current + ")."; }
            var mine = Downloads + raw + "/";
            foreach (Match m in Regex.Matches(json, "\"browser_download_url\"\\s*:\\s*\"([^\"]+)\""))
            {
                var u = m.Groups[1].Value;
                if (u == mine + "cli-baton-setup.exe") setup = u;
                else if (u == mine + "cli-baton-setup.exe.sha256") sum = u;
            }
            if (setup == null || sum == null) { setup = null; sum = null; return "Version " + tag + " is out, but its release has no Windows installer with a checksum yet."; }
            return null;
        }

        /// <summary>
        /// The installer, open so that nothing can change it, when it matches its checksum; else null. Kept open
        /// from the check until it has started: a file checked, closed and then run could be swapped between.
        /// </summary>
        public static FileStream Verified(string file, string want)
        {
            want = (want ?? "").Trim().ToLowerInvariant();
            if (!Regex.IsMatch(want, "^[0-9a-f]{64}$")) return null;
            var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
            try
            {
                string got;
                using (var sha = System.Security.Cryptography.SHA256.Create()) got = BitConverter.ToString(sha.ComputeHash(f)).Replace("-", "").ToLowerInvariant();
                if (got == want) return f;
            }
            catch (Exception) { }
            f.Dispose();
            return null;
        }

        static void Say(MainWindow w, string text, bool canInstall)
        {
            try { w.BeginInvoke((Action)(() => w.Post("{\"type\":\"update\",\"text\":" + Json.Quote(text) + ",\"canInstall\":" + (canInstall ? "true" : "false") + "}"))); } catch (Exception) { }
        }

        public static void Check(MainWindow w)
        {
            var t = new Thread(() =>
            {
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                string json;
                try { json = Fetch(Latest); }
                catch (WebException e)
                {
                    var r = e.Response as HttpWebResponse;
                    Say(w, r != null && r.StatusCode == HttpStatusCode.NotFound ? "No release has been published yet, so there is nothing newer than " + Current + "." : "Couldn't reach GitHub to check: " + e.Message, false);
                    return;
                }
                string tag, setup, sum;
                var no = Decide(json, Current, out tag, out setup, out sum);
                setupUrl = setup; sumUrl = sum; newVersion = tag;
                if (no != null) { Say(w, no, false); return; }
                Say(w, "Version " + tag + " is out. Installing it closes cli-baton for a moment and opens the new one. Your settings and history stay.", true);
            });
            t.IsBackground = true;
            t.Start();
        }

        /// <summary>
        /// Processes on the app's own programs other than the app and its own dashboard and watcher: a relay
        /// and what it runs. An update replaces the folder they run from, so it waits for them (D-332).
        /// </summary>
        public static int Tasks(int[] own)
        {
            int n = 0, me = Process.GetCurrentProcess().Id;
            foreach (var p in Process.GetProcesses())
            {
                try
                {
                    if (p.Id == me || Array.IndexOf(own, p.Id) >= 0) continue;
                    if (p.MainModule.FileName.StartsWith(Paths.AppDir, StringComparison.OrdinalIgnoreCase)) n++;
                }
                catch (Exception) { }
            }
            return n;
        }

        static void Gone(string folder) { try { if (Directory.Exists(folder)) Directory.Delete(folder, true); } catch (Exception) { } }

        /// <summary>Each update downloads into a folder of its own. When the app starts again the update is over, so
        /// those folders go; one still in use (an installer that hasn't quite finished) goes a minute later.</summary>
        public static void ClearOldDownloads()
        {
            if (ClearDownloadsOnce()) return;
            var t = new Thread(() => { Thread.Sleep(60000); ClearDownloadsOnce(); });
            t.IsBackground = true;
            t.Start();
        }

        static bool ClearDownloadsOnce()
        {
            bool all = true;
            try
            {
                foreach (var d in Directory.GetDirectories(Path.GetTempPath(), "cli-baton-update-*"))
                {
                    if (!Regex.IsMatch(Path.GetFileName(d), "^cli-baton-update-[0-9a-fA-F]{32}$")) continue;
                    Gone(d);
                    if (Directory.Exists(d)) all = false;
                }
            }
            catch (Exception) { }
            return all;
        }

        public static void Install(MainWindow w, int[] own)
        {
            if (setupUrl == null || sumUrl == null) return;
            if (Tasks(own) > 0) { Say(w, "A task is running with cli-baton right now. The update waits for it: install it once the task is done.", true); return; }
            var t = new Thread(() =>
            {
                // A folder of its own for each download: nothing waiting there under a name it could guess.
                var folder = Path.Combine(Path.GetTempPath(), "cli-baton-update-" + Guid.NewGuid().ToString("N"));
                try
                {
                    Say(w, "Downloading " + newVersion + "…", false);
                    var want = Regex.Match(Fetch(sumUrl), "[0-9a-fA-F]{64}").Value;
                    Directory.CreateDirectory(folder);
                    var file = Path.Combine(folder, "cli-baton-setup.exe");
                    using (var c = new WebClient()) { c.Headers["User-Agent"] = "cli-baton-app"; c.DownloadFile(setupUrl, file); }
                    using (var held = Verified(file, want))
                    {
                        if (held == null) { Gone(folder); Say(w, "The download was cut off or isn't the published file (it doesn't match its checksum), so nothing was installed.", false); return; }
                        Say(w, "Installing " + newVersion + "…", false);
                        // The installer refuses to be anything but the version offered, and never an older one.
                        Process.Start(new ProcessStartInfo(file, "--silent --dir \"" + Paths.AppDir.TrimEnd('\\') + "\" --version-must-be " + newVersion) { UseShellExecute = false });
                    }
                }
                catch (Exception e) { Gone(folder); Say(w, "The update didn't install: " + e.Message, false); }
            });
            t.IsBackground = true;
            t.Start();
        }
    }

    /// <summary>
    /// cli-baton.exe --uninstall [--quiet] [--purge]: removes everything the installer and the app added
    /// (the app's folder, its Start menu entry, its start with Windows, its entry in Installed apps, its own
    /// data), and, when the app's copy was the only cli-baton, what cli-baton added (`cli-baton uninstall`:
    /// the watcher at login, hooks, skills; with --purge or your yes, its settings and history). Projects
    /// are never touched. An install made with the install script stays as it was.
    /// </summary>
    static class Uninstaller
    {
        const string UninstallKey = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\cli-baton";
        public static bool Installed { get { return File.Exists(Path.Combine(Paths.AppDir, "installed.json")); } }

        public static int Run(string[] args)
        {
            bool quiet = Array.IndexOf(args, "--quiet") >= 0, purge = Array.IndexOf(args, "--purge") >= 0;
            int i = Array.IndexOf(args, "--from");
            var dir = (i >= 0 && i + 1 < args.Length ? args[i + 1] : Paths.AppDir).TrimEnd('\\');
            if (!File.Exists(Path.Combine(dir, "installed.json")))
            {
                if (!quiet) MessageBox.Show("This copy of cli-baton wasn't installed by its installer, so there is nothing to uninstall here.", "cli-baton");
                return 1;
            }
            // A folder can't delete itself: the work is done by a copy in the temp folder.
            if (i < 0)
            {
                var tmp = Path.Combine(Path.GetTempPath(), "cli-baton-uninstall-" + Guid.NewGuid().ToString("n"));
                Directory.CreateDirectory(tmp);
                File.Copy(Application.ExecutablePath, Path.Combine(tmp, "cli-baton.exe"));
                foreach (var f in new[] { "cli-baton.exe.config", "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll" })
                    if (File.Exists(Path.Combine(dir, f))) File.Copy(Path.Combine(dir, f), Path.Combine(tmp, f));
                // This copy leaves at once, so the folder it runs from can go.
                Process.Start(new ProcessStartInfo(Path.Combine(tmp, "cli-baton.exe"), "--uninstall --from \"" + dir + "\"" + (quiet ? " --quiet" : "") + (purge ? " --purge" : "")) { UseShellExecute = false, WorkingDirectory = Path.GetTempPath() });
                return 0;
            }
            var engineEntry = Path.Combine(dir, "engine", "packages", "core", "bin", "cli-baton.js");
            // Another cli-baton keeps what it added (hooks, skills, its watcher at login): only the app's own
            // things go. When unsure whether one is there, the same holds (D-340).
            string otherEntry;
            var other = OtherInstall.Find(out otherEntry);
            bool scriptInstall = other != null;
            if (!quiet)
            {
                if (MessageBox.Show("Remove cli-baton from this computer?\n\nYour projects, and the work cli-baton did in them, stay as they are.", "Uninstall cli-baton", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return 0;
                if (!scriptInstall) purge = MessageBox.Show("Also delete cli-baton's settings and history (its usage readings and the list of past relays)?\n\nChoose No to keep them for a later install. Projects aren't touched either way.", "Uninstall cli-baton", MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes;
            }
            Log.Open();
            Log.Write("uninstall " + dir + (purge ? " with --purge" : "") + (scriptInstall ? " (the cli-baton in " + other + " stays, with what it added)" : ""));
            // 1. The running app quits, with its dashboard and watcher.
            try { using (var e = EventWaitHandle.OpenExisting(Program.QuitEventName)) e.Set(); } catch (Exception) { }
            for (int n = 0; n < 60; n++) { bool running = false; try { using (Mutex.OpenExisting(Program.MutexName)) running = true; } catch (Exception) { } if (!running) break; Thread.Sleep(250); }
            // 2. What cli-baton added, through its own `uninstall` (only when no other cli-baton is installed).
            var node = Path.Combine(dir, "node", "node.exe");
            if (!scriptInstall && File.Exists(node) && File.Exists(engineEntry))
            {
                try
                {
                    var psi = new ProcessStartInfo(node, "\"" + engineEntry + "\" uninstall --yes" + (purge ? " --purge" : "")) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
                    using (var p = Process.Start(psi)) { Log.Write("cli-baton uninstall: " + p.StandardOutput.ReadToEnd() + p.StandardError.ReadToEnd()); p.WaitForExit(120000); }
                }
                catch (Exception e) { Log.Write("cli-baton uninstall: " + e.Message); }
            }
            // 3. What the installer and the app added.
            try { using (var k = Registry.CurrentUser.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Run", true)) { var v = k == null ? null : k.GetValue("cli-baton") as string; if (v != null && v.IndexOf(dir, StringComparison.OrdinalIgnoreCase) >= 0) k.DeleteValue("cli-baton", false); } } catch (Exception) { }
            var shortcut = Json.Str(File.ReadAllText(Path.Combine(dir, "installed.json")), "shortcut");
            try { if (shortcut != null && shortcut.EndsWith("cli-baton.lnk") && File.Exists(shortcut)) File.Delete(shortcut); } catch (Exception) { }
            Notes.Unregister(dir);
            try { using (var k = Registry.CurrentUser.OpenSubKey(UninstallKey)) { var loc = k == null ? null : k.GetValue("InstallLocation") as string; if (loc != null && string.Equals(loc.TrimEnd('\\'), dir, StringComparison.OrdinalIgnoreCase)) Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); } } catch (Exception) { }
            var data = Paths.DataDir;
            for (int n = 0; n < 40; n++)
            {
                try { if (Directory.Exists(dir)) Directory.Delete(dir, true); if (Directory.Exists(data)) Directory.Delete(data, true); break; }
                catch (Exception) { Thread.Sleep(250); }
            }
            var left = Directory.Exists(dir);
            if (!quiet) MessageBox.Show(left ? "cli-baton was removed, except some files in " + dir + " that were in use. They can be deleted by hand." : "cli-baton was removed." + (scriptInstall ? " The cli-baton installed in " + other + " is still there, with its hooks, skills and start at login." : ""), "cli-baton");
            // This copy in the temp folder goes a moment after it exits. The command runs from the temp folder
            // itself: a folder that is a program's working directory can be emptied but not removed.
            try { Process.Start(new ProcessStartInfo("cmd.exe", "/d /c ping -n 3 127.0.0.1 >nul & rmdir /s /q \"" + Paths.AppDir.TrimEnd('\\') + "\"") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath() }); } catch (Exception) { }
            return left ? 1 : 0;
        }
    }

    /// <summary>The app's icons, drawn here: a deep night square and a warm baton. The tray's shows the state.</summary>
    /// <summary>cli-baton's own notifications, from the app with its name and icon instead of "Windows PowerShell"
    /// (D-396). cli-baton runs the app with --notify for each one. Windows takes the name and the icon from the
    /// app's entry under AppUserModelId, and a click opens cli-baton:home or cli-baton:finished, which brings up the
    /// window on that page. Both are the person's own (HKCU), written at each start and taken away on uninstall.</summary>
    static class Notes
    {
        public const string Id = "io.github.cli-baton.app";
        const string IdKey = "Software\\Classes\\AppUserModelId\\" + Id, LinkKey = "Software\\Classes\\cli-baton";
        public static string GoFile { get { return Path.Combine(Paths.DataDir, "go.txt"); } }

        public static string Page(string p) { return p == "finished" ? "finished" : "home"; }

        /// <summary>The page a click asked for, once, if it was asked for in the last minute.</summary>
        public static string TakeGo()
        {
            try
            {
                var f = GoFile;
                if (!File.Exists(f)) return null;
                var fresh = DateTime.UtcNow - File.GetLastWriteTimeUtc(f) < TimeSpan.FromMinutes(1);
                var g = File.ReadAllText(f).Trim();
                File.Delete(f);
                return fresh ? Page(g) : null;
            }
            catch (Exception) { return null; }
        }

        public static void Register()
        {
            try
            {
                var icon = Path.Combine(Paths.DataDir, "notification-icon.png");
                using (var i = Icons.Draw(64, "idle")) using (var b = i.ToBitmap()) b.Save(icon, System.Drawing.Imaging.ImageFormat.Png);
                using (var k = Registry.CurrentUser.CreateSubKey(IdKey)) { k.SetValue("DisplayName", "cli-baton"); k.SetValue("IconUri", icon); }
                using (var k = Registry.CurrentUser.CreateSubKey(LinkKey))
                {
                    k.SetValue("", "URL:cli-baton");
                    k.SetValue("URL Protocol", "");
                    using (var c = k.CreateSubKey("shell\\open\\command")) c.SetValue("", "\"" + Application.ExecutablePath + "\" \"%1\"");
                }
            }
            catch (Exception e) { Log.Write("notifications: " + e.Message); }
        }

        /// <summary>Taken away with the app: only entries that name this install.</summary>
        public static void Unregister(string dir)
        {
            try
            {
                using (var k = Registry.CurrentUser.OpenSubKey(LinkKey + "\\shell\\open\\command"))
                {
                    var v = k == null ? null : k.GetValue("") as string;
                    if (v == null || v.IndexOf(dir, StringComparison.OrdinalIgnoreCase) < 0) return;
                }
                Registry.CurrentUser.DeleteSubKeyTree(LinkKey, false);
                Registry.CurrentUser.DeleteSubKeyTree(IdKey, false);
            }
            catch (Exception) { }
        }

        static string Esc(string t) { return System.Security.SecurityElement.Escape(t ?? ""); }

        /// <summary>0: shown, and Windows kept it. 3: Windows says cli-baton's notifications are turned off. 4: it wasn't
        /// shown: a failure before it was handed to Windows, Windows refused it, or kept nothing for a name it gives no
        /// answer about. 5: handed to Windows, but whether it showed can't be told (no answer in time, or its
        /// notifications are on and it kept nothing, as with "show in notification center" off). cli-baton shows it the
        /// old way on 3 and 4, so none is lost and none comes twice.</summary>
        public static int Show(string title, string body, string page)
        {
            Register();
            var tag = Guid.NewGuid().ToString("N").Substring(0, 16);
            var xml = "<toast launch=\"cli-baton:" + Page(page) + "\" activationType=\"protocol\"><visual><binding template=\"ToastGeneric\"><text>"
                + Esc(title.Length > 120 ? title.Substring(0, 120) : title) + "</text><text>" + Esc(body.Length > 400 ? body.Substring(0, 400) : body) + "</text></binding></visual></toast>";
            // The text travels in environment variables, never in the script. Only an answer that says they are
            // turned off counts as not allowed: for a name Windows hasn't shown anything for yet, it answers nothing.
            var script = string.Join("; ", new[] {
                "$ErrorActionPreference = 'Stop'",
                "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null",
                "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null",
                "$n = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:BATON_TOAST_ID)",
                "$s = $null; try { $s = $n.Setting } catch { }",
                "if ($s -ne $null -and $s -ne [Windows.UI.Notifications.NotificationSetting]::Enabled) { [Console]::Error.WriteLine('Windows says: ' + $s); exit 3 }",
                "$x = New-Object Windows.Data.Xml.Dom.XmlDocument",
                "$x.LoadXml($env:BATON_TOAST_XML)",
                "$t = [Windows.UI.Notifications.ToastNotification]::new($x)",
                "$t.Tag = $env:BATON_TOAST_TAG",
                "[Console]::Out.WriteLine('handed on'); [Console]::Out.Flush()",
                "try { $n.Show($t) } catch { [Console]::Error.WriteLine('Show: ' + $_.Exception.Message); exit 4 }",
                "Start-Sleep -Milliseconds 500",
                "$kept = @([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory($env:BATON_TOAST_ID) | Where-Object { $_.Tag -eq $env:BATON_TOAST_TAG })",
                "if ($kept.Count -eq 0) { [Console]::Error.WriteLine('Windows kept nothing'); if ($s -eq $null) { exit 4 }; exit 5 }",
                "exit 0" });
            bool handedOn = false;
            try
            {
                var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -Command \"" + script + "\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
                psi.EnvironmentVariables["BATON_TOAST_ID"] = Id;
                psi.EnvironmentVariables["BATON_TOAST_XML"] = xml;
                psi.EnvironmentVariables["BATON_TOAST_TAG"] = tag;
                using (var p = Process.Start(psi))
                {
                    p.OutputDataReceived += (s, e) => { if (e.Data != null && e.Data.Trim() == "handed on") handedOn = true; };
                    p.BeginOutputReadLine();
                    if (!p.WaitForExit(15000)) { try { p.Kill(); } catch (Exception) { } return handedOn ? 5 : 4; }
                    p.WaitForExit();
                    return p.ExitCode == 0 || p.ExitCode == 3 || p.ExitCode == 4 ? p.ExitCode : handedOn ? 5 : 4;
                }
            }
            catch (Exception) { return handedOn ? 5 : 4; }
        }
    }

    static class Icons
    {
        public static Icon App() { return Draw(32, "idle"); }
        public static Icon Tray(string mood) { return Draw(SystemInformation.SmallIconSize.Width, mood); }

        /// <summary>The words that show when the pointer rests on the icon.</summary>
        public static string Tip(string mood)
        {
            // Every mood that the icon marks has words: "cli-baton" alone said nothing while a task waited for a reset.
            // The same words as the Mac app's Icon.words (test/app-icon-words.test.js).
            return mood == "needs-you" || mood == "failed" ? "cli-baton: needs you" : mood == "paused" ? "cli-baton: paused" : mood == "running" ? "cli-baton: working" : mood == "waiting" ? "cli-baton: waiting for a limit to reset" : mood == "finished" ? "cli-baton: done, ready to review" : mood == "offline" ? "cli-baton: not answering" : mood == "limit" ? "cli-baton: an agent is at its limit" : mood == "first" ? "cli-baton: watching for a limit" : mood == "idle" ? "cli-baton: nothing running" : "cli-baton";
        }

        public static Icon Draw(int size, string mood)
        {
            using (var bmp = new Bitmap(size, size))
            {
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.Clear(Color.Transparent);
                    var r = new RectangleF(0.5f, 0.5f, size - 1f, size - 1f);
                    var top = mood == "paused" || mood == "offline" ? Color.FromArgb(70, 74, 92) : Color.FromArgb(20, 28, 76);
                    var bottom = mood == "paused" || mood == "offline" ? Color.FromArgb(110, 114, 132) : Color.FromArgb(60, 75, 160);
                    using (var path = Rounded(r, size * 0.24f))
                    using (var fill = new LinearGradientBrush(r, top, bottom, 90f)) g.FillPath(fill, path);
                    var w = Math.Max(2f, size * 0.14f);
                    using (var pen = new Pen(Color.FromArgb(255, 246, 228), w) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                        g.DrawLine(pen, size * 0.27f, size * 0.73f, size * 0.55f, size * 0.45f);
                    // A crescent moon: a warm disc with a smaller one taken out of it (as windows/make-icon.mjs draws it).
                    using (var moon = new GraphicsPath())
                    using (var bite = new GraphicsPath())
                    using (var warm = new SolidBrush(Color.FromArgb(255, 190, 130)))
                    {
                        moon.AddEllipse(size * 0.595f, size * 0.175f, size * 0.23f, size * 0.23f);
                        bite.AddEllipse(size * 0.56f, size * 0.15f, size * 0.2f, size * 0.2f);
                        using (var region = new Region(moon)) { region.Exclude(bite); g.FillRegion(warm, region); }
                    }
                    if (mood == "needs-you" || mood == "failed")
                        using (var dot = new SolidBrush(Color.FromArgb(255, 92, 72))) g.FillEllipse(dot, size * 0.56f, size * 0.56f, size * 0.42f, size * 0.42f);
                    if (mood == "paused")
                        using (var bar = new SolidBrush(Color.White)) { g.FillRectangle(bar, size * 0.58f, size * 0.56f, size * 0.12f, size * 0.36f); g.FillRectangle(bar, size * 0.78f, size * 0.56f, size * 0.12f, size * 0.36f); }
                    if (mood == "running" || mood == "waiting")
                        using (var dot = new SolidBrush(Color.FromArgb(79, 224, 187))) g.FillEllipse(dot, size * 0.62f, size * 0.62f, size * 0.32f, size * 0.32f);
                }
                var h = bmp.GetHicon();
                var icon = (Icon)Icon.FromHandle(h).Clone();
                Native.DestroyIcon(h);
                return icon;
            }
        }

        static GraphicsPath Rounded(RectangleF r, float rad)
        {
            var p = new GraphicsPath();
            var d = rad * 2;
            p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }
    }

    /// <summary>Just enough JSON for the few flat messages the page and /tray.json send.</summary>
    static class Json
    {
        public static string Str(string json, string key)
        {
            if (json == null) return null;
            var m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(null|\"((?:[^\"\\\\]|\\\\.)*)\")");
            if (!m.Success || m.Groups[1].Value == "null") return null;
            return Regex.Unescape(m.Groups[2].Value);
        }
        public static string Quote(string s)
        {
            if (s == null) return "null";
            var sb = new StringBuilder("\"");
            foreach (var c in s)
            {
                if (c == '"' || c == '\\') sb.Append('\\').Append(c);
                else if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
                else sb.Append(c);
            }
            return sb.Append('"').ToString();
        }
    }

    static class Native
    {
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr handle);
        /// <summary>The same name as the Start menu shortcut's, so the app, its taskbar button and its notifications are one.</summary>
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern int SetCurrentProcessExplicitAppUserModelID(string id);
        [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int processId);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
        [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits info, int size);
        [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref ProcessEntry e);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref ProcessEntry e);
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct ProcessEntry { public uint Size, Usage, Pid; public IntPtr HeapId; public uint ModuleId, Threads, ParentPid; public int PriorityBase; public uint Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string ExeFile; }

        /// <summary>
        /// The memory of a process and all it started, as JSON: processes, private megabytes (what they hold) and
        /// working-set megabytes (what is in RAM now, which Task Manager shows).
        /// </summary>
        public static string TreeMemory(int root)
        {
            var parent = new Dictionary<int, int>();
            var snap = CreateToolhelp32Snapshot(2, 0); // TH32CS_SNAPPROCESS
            try
            {
                var e = new ProcessEntry(); e.Size = (uint)Marshal.SizeOf(typeof(ProcessEntry));
                for (var ok = Process32FirstW(snap, ref e); ok; ok = Process32NextW(snap, ref e)) parent[(int)e.Pid] = (int)e.ParentPid;
            }
            finally { CloseHandle(snap); }
            var tree = new HashSet<int> { root };
            for (bool more = true; more; )
            {
                more = false;
                foreach (var kv in parent) if (!tree.Contains(kv.Key) && tree.Contains(kv.Value) && kv.Key != kv.Value) { tree.Add(kv.Key); more = true; }
            }
            long priv = 0, ws = 0; int n = 0;
            foreach (var pid in tree)
            {
                try { using (var p = Process.GetProcessById(pid)) { p.Refresh(); priv += p.PrivateMemorySize64; ws += p.WorkingSet64; n++; } } catch (Exception) { }
            }
            return "{\"processes\":" + n + ",\"privateMB\":" + (priv >> 20) + ",\"workingSetMB\":" + (ws >> 20) + "}";
        }

        [StructLayout(LayoutKind.Sequential)]
        struct BasicLimits { public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
        [StructLayout(LayoutKind.Sequential)]
        struct IoCounters { public ulong a, b, c, d, e, f; }
        [StructLayout(LayoutKind.Sequential)]
        struct ExtendedLimits { public BasicLimits Basic; public IoCounters Io; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }

        /// <summary>
        /// A job whose processes end when the app ends, however it ends. Only the processes put in it: what
        /// they start themselves (a relay, its agent) is outside it and carries on, because Node's detached
        /// spawn alone doesn't leave a job (D-331).
        /// </summary>
        public static IntPtr CreateKillOnCloseJob()
        {
            try
            {
                var job = CreateJobObject(IntPtr.Zero, null);
                var info = new ExtendedLimits();
                info.Basic.LimitFlags = 0x2000 | 0x1000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK
                SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(ExtendedLimits)));
                return job;
            }
            catch (Exception) { return IntPtr.Zero; }
        }

        public static void AddToJob(IntPtr job, Process p)
        {
            if (job == IntPtr.Zero) return;
            try { AssignProcessToJobObject(job, p.Handle); } catch (Exception) { }
        }

        /// <summary>Windows' own title bar, dark like the page (Windows 10 2004 and later; older ones keep theirs).</summary>
        public static void DarkTitleBar(IntPtr hwnd)
        {
            try { int on = 1; if (DwmSetWindowAttribute(hwnd, 20, ref on, 4) != 0) DwmSetWindowAttribute(hwnd, 19, ref on, 4); } catch (Exception) { }
        }

        /// <summary>Rounded corners for the panel, on Windows 11.</summary>
        public static void RoundCorners(IntPtr hwnd)
        {
            try { int round = 2; DwmSetWindowAttribute(hwnd, 33, ref round, 4); } catch (Exception) { }
        }
    }
}
