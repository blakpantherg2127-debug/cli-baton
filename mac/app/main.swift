// The cli-baton app for a Mac (D-383): a window and an icon in the menu bar around the page the dashboard
// already serves (/app), as the Windows app does. It starts `cli-baton dashboard --port 0` with its own Node
// (or an install's), reads the local address and token the dashboard prints, and shows the page in WKWebView.
// Everything the app knows and does comes from that page and its dashboard; this file only keeps the
// window, the menu bar icon, its panel and the processes.
//
// Built with the Swift compiler of Apple's command line tools, no Xcode project: see mac/build.sh.
import Cocoa
import UserNotifications
import WebKit

// MARK: - Options

struct Options {
    var tray = false          // start with no window, as at login
    var smokeTest: String?    // CI: start, wait for the first screen, write a report and a picture, quit
    var size: NSSize?         // CI: the window's size (--size 1024x642)
    var waitFor: String?      // CI: the smoke test waits for this state (--wait-for running)
    var reopenTest = false    // CI: close the window, open it from the menu bar and the Dock, and say where the page is
    var stoppedTest: String?          // CI: when it can't start, close the window, let the page go, open it: is the reason still there
    var updateNow: (String, String)?  // CI: once started, Install it from this zip and its SHA-256, as the button does
    var uninstallNow = false          // CI: once started, Uninstall, as the button does (after its question)
    var returnTest = false    // CI: minimized, and hidden with Cmd+H, long enough to let the page go: does it come back
    var memoryTest: String?   // CI: open, hidden and let go, open again: the phases written to a file for CI to measure
    var notesTest = false     // CI: Done on the first start asks about notifications once, and a click opens its page
    static func parse(_ args: [String]) -> Options {
        var o = Options()
        var i = 1
        while i < args.count {
            switch args[i] {
            case "--tray": o.tray = true
            case "--smoke-test": if i + 1 < args.count { o.smokeTest = args[i + 1]; i += 1 }
            case "--size":
                if i + 1 < args.count { let wh = args[i + 1].split(separator: "x").compactMap { Double($0) }; if wh.count == 2 { o.size = NSSize(width: wh[0], height: wh[1]) }; i += 1 }
            case "--wait-for": if i + 1 < args.count { o.waitFor = args[i + 1]; i += 1 }
            case "--reopen-test": o.reopenTest = true
            case "--return-test": o.returnTest = true
            case "--notes-test": o.notesTest = true
            case "--update-now": if i + 2 < args.count { o.updateNow = (args[i + 1], args[i + 2]); i += 2 }
            case "--uninstall-now": o.uninstallNow = true
            case "--stopped-test": if i + 1 < args.count { o.stoppedTest = args[i + 1]; i += 1 }
            case "--memory-test": if i + 1 < args.count { o.memoryTest = args[i + 1]; i += 1 }
            default: break
            }
            i += 1
        }
        return o
    }
}

// MARK: - Log

/// The app's own log, in ~/Library/Logs/cli-baton/app.log. Never a project. The dashboard's token is taken out.
enum Log {
    static let url: URL = {
        // CLI_BATON_APP_LOG_DIR: another folder, for the check on a full disk.
        let d = ProcessInfo.processInfo.environment["CLI_BATON_APP_LOG_DIR"].map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/cli-baton", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d.appendingPathComponent("app.log")
    }()
    static let queue = DispatchQueue(label: "cli-baton.log")
    static func write(_ line: String) {
        let clean = line.replacingOccurrences(of: #"token=[\w-]+"#, with: "token=…", options: .regularExpression)
        let stamp = ISO8601DateFormatter().string(from: Date())
        queue.async {
            let data = "\(stamp) \(clean)\n".data(using: .utf8)!
            // The throwing calls: on a full disk, FileHandle.write(_:) raises an exception Swift can't catch, and the
            // app would end at every start, since it writes here first.
            if let h = try? FileHandle(forWritingTo: url) { _ = try? h.seekToEnd(); try? h.write(contentsOf: data); try? h.close() }
            else { try? data.write(to: url) }
        }
    }
}

// MARK: - The engine

/// `cli-baton dashboard --port 0` (the page and its data) and `cli-baton watch` (which notices limits). A relay
/// either of them starts is its own process: a task carries on when the app quits or updates.
final class Engine {
    let node: String
    let entry: String
    let from: String
    var dashboard: Process?
    var watcher: Process?
    var base: URL?        // http://127.0.0.1:<port>
    var token: String?
    var problem: String?
    var stopping = false              // the app is quitting: nothing it started is started again
    var onEnded: ((String) -> Void)?  // the dashboard ("dashboard") or the watcher ("watch") stopped by itself
    var watcherStarted = Date()

    /// For the app's own reads of its dashboard: no proxy, no cookies, nothing kept.
    static let local: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.connectionProxyDictionary = [:]
        return URLSession(configuration: c)
    }()

    init() {
        let env = ProcessInfo.processInfo.environment
        let res = Bundle.main.resourceURL!
        node = env["CLI_BATON_APP_NODE"] ?? res.appendingPathComponent("node/bin/node").path
        (entry, from) = Engine.findEntry(res: res, env: env)
    }

    /// cli-baton: an install made with the install script (~/.cli-baton/app, or CLI_BATON_HOME), whose settings and
    /// state are the same folders, else the app's own copy. CLI_BATON_APP_ENTRY names another (tests).
    static func findEntry(res: URL, env: [String: String]) -> (String, String) {
        if let e = env["CLI_BATON_APP_ENTRY"] { return (e, "test") }
        let home = env["CLI_BATON_HOME"].map { URL(fileURLWithPath: $0) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".cli-baton/app")
        let script = home.appendingPathComponent("packages/core/bin/cli-baton.js")
        // Only an install new enough to serve the window's page (app/index.html), as on Windows: an older one would
        // leave the window empty. Its settings and state are the same folders either way.
        if FileManager.default.fileExists(atPath: home.appendingPathComponent(".cli-baton-install.json").path),
           FileManager.default.fileExists(atPath: script.path),
           FileManager.default.fileExists(atPath: home.appendingPathComponent("packages/core/app/index.html").path) { return (script.path, "install") }
        return (res.appendingPathComponent("engine/packages/core/bin/cli-baton.js").path, "app")
    }

    /// A program started from the Finder gets only the system's folders as PATH, so this is the PATH the person's
    /// own terminal has. Agents installed through nvm, fnm, bun or pnpm add their folders in
    /// ~/.zshrc, which only an interactive shell reads, and the project's own `node` and `npm` come from there too.
    /// So: the shell asked as a terminal asks it (-i -l), the PATH printed between two markers so a greeting in the
    /// file doesn't count, 10 seconds at most; then a login shell alone (-l); then the usual folders.
    static let path: String = {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        var parts = shellPath(shell, ["-i", "-l"]) ?? shellPath(shell, ["-l"]) ?? []
        parts += ["\(home)/.local/bin", "\(home)/.cli-baton/bin", "\(home)/.npm-global/bin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        var seen = Set<String>()
        return parts.filter { !$0.isEmpty && seen.insert($0).inserted }.joined(separator: ":")
    }()

    static func shellPath(_ shell: String, _ flags: [String], seconds: Double = 10) -> [String]? {
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("cli-baton-path-\(UUID().uuidString)")
        FileManager.default.createFile(atPath: out.path, contents: nil)
        defer { try? FileManager.default.removeItem(at: out) }
        guard let h = try? FileHandle(forWritingTo: out) else { return nil }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: shell)
        p.arguments = flags + ["-c", "printf '\\n@@cli-baton-path@@%s@@end@@\\n' \"$PATH\""]
        p.standardOutput = h; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let deadline = Date().addingTimeInterval(seconds)
        while p.isRunning && Date() < deadline { usleep(50_000) }
        if p.isRunning {
            // What the shell started (the .zshrc's own commands) ends with it.
            let k = Process(); k.executableURL = URL(fileURLWithPath: "/usr/bin/pkill"); k.arguments = ["-KILL", "-P", String(p.processIdentifier)]
            try? k.run(); k.waitUntilExit()
            p.terminate(); usleep(200_000); if p.isRunning { kill(p.processIdentifier, SIGKILL) }; Log.write("the shell (\(flags.joined(separator: " "))) didn't answer within \(Int(seconds)) seconds"); return nil }
        try? h.close()
        guard let text = try? String(contentsOf: out, encoding: .utf8),
              let a = text.range(of: "@@cli-baton-path@@"), let b = text.range(of: "@@end@@", range: a.upperBound..<text.endIndex) else { return nil }
        let found = text[a.upperBound..<b.lowerBound].split(separator: ":").map(String.init)
        Log.write("PATH from the shell (\(flags.joined(separator: " "))): \(found.count) folders")
        return found.isEmpty ? nil : found
    }

    /// `owned`: the dashboard and the watcher the app starts end with the app, also when it is killed (D-390); they
    /// take the number out before they start anything, so a relay carries on.
    func environment(owned: Bool = false) -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        if owned { env["CLI_BATON_PARENT_PID"] = String(getpid()) } else { env.removeValue(forKey: "CLI_BATON_PARENT_PID") }
        env["PATH"] = Engine.path
        env["CLI_BATON_FROM_APP"] = "1"
        if let me = Bundle.main.executableURL?.path { env["CLI_BATON_APP"] = me }
        env["NO_COLOR"] = "1"
        return env
    }

    /// Starts the dashboard and waits (up to 90 seconds) for its address. False with `problem` set when it can't.
    func start(_ done: @escaping (Bool) -> Void) {
        // The shell is asked off the main thread, while the window says Starting….
        DispatchQueue.global(qos: .userInitiated).async { _ = Engine.path; DispatchQueue.main.async { self.startNow(done) } }
    }

    private func startNow(_ done: @escaping (Bool) -> Void) {
        guard FileManager.default.isExecutableFile(atPath: node) else { problem = "cli-baton's own Node isn't in the app (\(node))."; done(false); return }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [entry, "dashboard", "--port", "0"]
        p.environment = environment(owned: true)
        p.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        let out = Pipe(), err = Pipe()
        p.standardOutput = out; p.standardError = err; p.standardInput = FileHandle.nullDevice
        var buffer = "", answered = false
        let lock = NSLock()
        func finish(_ ok: Bool) { lock.lock(); defer { lock.unlock() }; if answered { return }; answered = true; DispatchQueue.main.async { done(ok) } }
        out.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; return }
            guard let s = String(data: d, encoding: .utf8) else { return }
            lock.lock(); buffer += s; let text = buffer; let done = answered; lock.unlock()
            if done { return }
            if let m = text.range(of: #"http://127\.0\.0\.1:\d+/#token=[\w-]+"#, options: .regularExpression) {
                let found = String(text[m])
                let parts = found.components(separatedBy: "/#token=")
                self?.base = URL(string: parts[0]); self?.token = parts[1]
                Log.write("dashboard at \(parts[0]) (cli-baton from \(self?.from ?? "?"))")
                finish(true)
            }
        }
        err.fileHandleForReading.readabilityHandler = { h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; return }
            if let s = String(data: d, encoding: .utf8) { for l in s.split(separator: "\n") { Log.write("dashboard: \(l)") } }
        }
        p.terminationHandler = { [weak self] q in
            Log.write("dashboard ended (\(q.terminationStatus))")
            lock.lock(); let wasUp = answered; lock.unlock()
            if !wasUp { self?.problem = "cli-baton's dashboard ended as it started (exit \(q.terminationStatus)). The log is in ~/Library/Logs/cli-baton." }
            finish(false)
            // It had started and stopped by itself: the app starts it again, as on Windows.
            if wasUp, let s = self, !s.stopping { DispatchQueue.main.async { s.onEnded?("dashboard") } }
        }
        do { try p.run() } catch { problem = "cli-baton couldn't start: \(error.localizedDescription)"; done(false); return }
        dashboard = p
        DispatchQueue.global().asyncAfter(deadline: .now() + 90) { [weak self] in
            if !answered { self?.problem = "cli-baton's dashboard didn't answer within 90 seconds." }
            finish(false)
        }
    }

    /// The watcher, unless one runs already (an install's own, started at login): `watch` refuses a second one by
    /// itself, through its lock, and that refusal is only logged.
    func startWatcher() {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [entry, "watch"]
        p.environment = environment(owned: true)
        p.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
        p.terminationHandler = { [weak self] q in
            Log.write("watcher ended (\(q.terminationStatus))")
            guard let s = self, !s.stopping else { return }
            // Ended at once and well: another watcher runs (an install's own, started at login), and this one left it be.
            if q.terminationStatus == 0 && Date().timeIntervalSince(s.watcherStarted) < 15 { return }
            DispatchQueue.main.async { s.onEnded?("watch") }
        }
        watcherStarted = Date()
        do { try p.run(); watcher = p } catch { Log.write("the watcher couldn't start: \(error.localizedDescription)") }
    }

    func stop() {
        stopping = true
        for p in [dashboard, watcher].compactMap({ $0 }) where p.isRunning { p.terminate() }
    }

    /// Processes on the app's own Node other than its dashboard and watcher: a relay and what it runs. An update
    /// replaces the app they run from, so it waits for them, as on Windows (D-332).
    func tasks() -> Int {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
        p.arguments = ["-f", node]
        let out = Pipe(); p.standardOutput = out; p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return 0 }
        p.waitUntilExit()
        let own = Set([dashboard, watcher].compactMap { $0?.isRunning == true ? $0!.processIdentifier : nil })
        let pids = (String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "").split(separator: "\n").compactMap { Int32($0) }
        return pids.filter { !own.contains($0) }.count
    }

    /// The page's address, with the token in the part after # (never sent to the server or kept in history).
    func page(panel: Bool) -> URL? {
        guard let b = base, let t = token else { return nil }
        return URL(string: "\(b.absoluteString)/app\(panel ? "?panel=1" : "")#token=\(t)")
    }

    /// Whether an address is one of the dashboard's own pages.
    func own(_ url: URL?) -> Bool {
        guard let u = url, let b = base else { return false }
        return u.scheme == "http" && u.host == "127.0.0.1" && u.port == b.port
    }
}

// MARK: - The page's view

/// WKWebView with what the page may do inside the app: stay on the dashboard's own address; https links open in
/// the browser; messages only from the dashboard's own page.
final class Page: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let view: WKWebView
    weak var app: AppDelegate?
    let panel: Bool

    init(app: AppDelegate, panel: Bool) {
        self.app = app
        self.panel = panel
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let ucc = WKUserContentController()
        config.userContentController = ucc
        view = WKWebView(frame: .zero, configuration: config)
        super.init()
        ucc.add(WeakHandler(self), name: "cliBaton")
        view.navigationDelegate = self
        view.uiDelegate = self
        view.setValue(false, forKey: "drawsBackground")
        view.allowsMagnification = false
        view.setAccessibilityLabel("cli-baton")
    }

    func load(_ url: URL) { view.load(URLRequest(url: url)) }

    func send(_ message: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: message), let json = String(data: data, encoding: .utf8) else { return }
        view.evaluateJavaScript("window.cliBatonHost && window.cliBatonHost(\(json))", completionHandler: nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        if app?.engine?.own(url) == true || url?.scheme == "about" { decisionHandler(.allow); return }
        decisionHandler(.cancel)
        AppDelegate.openExternal(url)
    }

    // target=_blank and window.open: only web pages, in the browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // Settings' "the full dashboard": the dashboard's own address on this computer, in the browser, as on Windows.
        if let u = action.request.url, app?.engine?.own(u) == true { NSWorkspace.shared.open(u); return nil }
        AppDelegate.openExternal(action.request.url)
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Log.write("the page's process ended; loading it again")
        if let u = app?.engine?.page(panel: panel) { load(u) }
    }

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        // The app's own "couldn't start" screen (loaded from a string, with no address) may ask for a report, and nothing else.
        if message.frameInfo.isMainFrame, origin.host.isEmpty, view.url == nil || view.url?.scheme == "about",
           let m = message.body as? [String: Any], m["type"] as? String == "copy-report" { app?.heard("copy-report", m, from: self); return }
        guard message.frameInfo.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1", origin.port == app?.engine?.base?.port ?? -1,
              let m = message.body as? [String: Any], let type = m["type"] as? String else { return }
        app?.heard(type, m, from: self)
    }
}

/// WKUserContentController keeps its handler: a weak one lets the page's view go.
final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var to: WKScriptMessageHandler?
    init(_ to: WKScriptMessageHandler) { self.to = to }
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) { to?.userContentController(ucc, didReceive: message) }
}

// MARK: - The menu bar icon

/// The icon in the menu bar: a baton, drawn as a template so it fits a light and a dark menu bar. A dot beside it
/// when something needs you; hollow while paused.
enum Icon {
    static func image(_ mood: String) -> NSImage {
        let img = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { r in
            NSColor.black.set()
            let baton = NSBezierPath()
            baton.move(to: NSPoint(x: 4, y: 4)); baton.line(to: NSPoint(x: 11.5, y: 11.5))
            baton.lineWidth = 2.6; baton.lineCapStyle = .round
            if mood == "paused" {
                // Paused: the baton faint, and a pause sign where the dot goes.
                NSColor.black.withAlphaComponent(0.4).set()
                baton.stroke()
                NSColor.black.set()
                for x in [11.6, 14.6] { NSBezierPath(roundedRect: NSRect(x: x, y: 10.5, width: 1.9, height: 6), xRadius: 0.9, yRadius: 0.9).fill() }
            } else { baton.stroke() }
            let ring = NSBezierPath(ovalIn: NSRect(x: 11, y: 11, width: 5.5, height: 5.5))
            switch mood {
            case "needs-you", "failed", "offline": ring.fill()                      // needs you
            case "running", "waiting", "limit": ring.lineWidth = 1.4; ring.stroke() // at work, or waiting for a reset
            default: break
            }
            return true
        }
        img.isTemplate = true
        return img
    }
    /// The same words as the Windows app's tray (Icons.Tip), for every mood of the page (test/app-icon-words.test.js).
    static func words(_ mood: String) -> String {
        switch mood {
        case "needs-you", "failed": return "cli-baton: needs you"
        case "paused": return "cli-baton: paused"
        case "running": return "cli-baton: working"
        case "waiting": return "cli-baton: waiting for a limit to reset"
        case "finished": return "cli-baton: done, ready to review"
        case "offline": return "cli-baton: not answering"
        case "limit": return "cli-baton: an agent is at its limit"
        case "first": return "cli-baton: watching for a limit"
        case "idle": return "cli-baton: nothing running"
        default: return "cli-baton"
        }
    }
    /// CI: the icon for a mood as the menu bar shows it, at the Mac's double resolution, on a light and a dark bar.
    static func shot(_ mood: String, to path: String) -> Bool {
        let scale: CGFloat = 2, w: CGFloat = 80, h: CGFloat = 24
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(w * scale), pixelsHigh: Int(h * scale), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return false }
        rep.size = NSSize(width: w, height: h)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        for (i, dark) in [false, true].enumerated() {
            let x = CGFloat(i) * w / 2
            (dark ? NSColor(calibratedWhite: 0.16, alpha: 1) : NSColor(calibratedWhite: 0.93, alpha: 1)).setFill()
            NSRect(x: x, y: 0, width: w / 2, height: h).fill()
            // A template image is drawn in the menu bar's own text colour: black on a light bar, white on a dark one.
            let tinted = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { r in
                image(mood).draw(in: r)
                (dark ? NSColor.white : NSColor.black).set()
                r.fill(using: .sourceAtop)
                return true
            }
            tinted.draw(in: NSRect(x: x + 11, y: 3, width: 18, height: 18))
        }
        NSGraphicsContext.restoreGraphicsState()
        guard let png = rep.representation(using: .png, properties: [:]) else { return false }
        return (try? png.write(to: URL(fileURLWithPath: path))) != nil
    }
}

// MARK: - The top strip

/// The see-through title bar's strip, over the page's top edge: it moves the window, and a double-click on it
/// does what the Mac is set to (System Settings, Desktop & Dock: zoom, minimize or nothing). The page keeps
/// this strip free (--win-top), so nothing on it is under the three window buttons.
final class DragStrip: NSView {
    override func mouseDown(with event: NSEvent) {
        guard let w = window else { return }
        if event.clickCount == 2 {
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize" {
            case "Minimize": w.performMiniaturize(nil)
            case "None": break
            default: w.performZoom(nil)
            }
            return
        }
        w.performDrag(with: event)
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override var mouseDownCanMoveWindow: Bool { true }
}

// MARK: - Open at login

/// Open at login: a LaunchAgent that opens this app with --tray when you log in. It isn't loaded now (that would
/// open a second copy): macOS reads it at the next login. Uninstalling takes it away.
enum Login {
    static let label = "io.github.cli-baton.app.login"
    static var file: URL { FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/\(label).plist") }
    static var on: Bool { FileManager.default.fileExists(atPath: file.path) }
    /// The program the login item starts, as written.
    static var path: String? {
        guard let d = try? Data(contentsOf: file), let p = try? PropertyListSerialization.propertyList(from: d, format: nil) as? [String: Any] else { return nil }
        return (p["ProgramArguments"] as? [String])?.first
    }
    static func set(_ on: Bool) {
        if !on { try? FileManager.default.removeItem(at: file); Log.write("open at login: off"); return }
        let exe = Bundle.main.executableURL!.path
        let plist: [String: Any] = ["Label": label, "ProgramArguments": [exe, "--tray"], "RunAtLoad": true, "ProcessType": "Interactive", "LimitLoadToSessionType": "Aqua"]
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
            try data.write(to: file)
            Log.write("open at login: on")
        } catch { Log.write("open at login: \(error.localizedDescription)") }
    }
}

// MARK: - Updates

/// Updates: the newest release on GitHub, if it carries this kind of Mac's app and its checksum. Installing runs the
/// install line's own script, bundled in the app (scripts/install-app.sh, D-384): it downloads the app from that
/// release, checks its SHA-256, quits this app, puts the new one in its place and opens it. Nothing is downloaded
/// until you choose to install.
enum Updates {
    static let latest = URL(string: "https://api.github.com/repos/blakpantherg2127-debug/cli-baton/releases/latest")!
    static let downloads = "https://github.com/blakpantherg2127-debug/cli-baton/releases/download/"
    static var arch: String {
        var v: Int32 = 0; var size = MemoryLayout<Int32>.size
        let translated = sysctlbyname("sysctl.proc_translated", &v, &size, nil, 0) == 0 && v == 1
        #if arch(arm64)
        return "arm64"
        #else
        return translated ? "arm64" : "x64"
        #endif
    }

    /// What a release's description offers: nil and the version, or why nothing is offered. Only a newer version,
    /// and only files of this project's own release of that version (as on Windows, D-346).
    static func decide(_ json: [String: Any], current: String) -> (String?, String) {
        let raw = json["tag_name"] as? String ?? ""
        let tag = raw.hasPrefix("v") ? String(raw.dropFirst()) : raw
        func parts(_ v: String) -> [Int]? { let p = v.split(separator: ".").map { Int($0) }; return p.count == 3 && !p.contains(where: { $0 == nil }) ? p.map { $0! } : nil }
        guard let got = parts(tag), let have = parts(current), got.lexicographicallyPrecedes(have) == false, got != have else { return (nil, "You have the newest version (\(current)).") }
        let mine = downloads + raw + "/", assets = (json["assets"] as? [[String: Any]] ?? []).compactMap { $0["browser_download_url"] as? String }
        let zip = mine + "cli-baton-mac-\(arch).zip"
        guard assets.contains(zip), assets.contains(zip + ".sha256") else { return (nil, "Version \(tag) is out, but its release has no Mac app for this kind of Mac with a checksum yet.") }
        return (tag, "Version \(tag) is out. Installing it closes cli-baton for a moment and opens the new one. Your settings and history stay.")
    }

    static func check(_ say: @escaping (String, Bool) -> Void) {
        var req = URLRequest(url: latest, timeoutInterval: 20)
        req.setValue("cli-baton-app", forHTTPHeaderField: "User-Agent")
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        URLSession.shared.dataTask(with: req) { data, res, err in
            let code = (res as? HTTPURLResponse)?.statusCode ?? 0
            var text = "", can = false
            if code == 404 { text = "No release has been published yet, so there is nothing newer than \(AppDelegate.version)." }
            else if let d = data, code == 200, let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] { let (tag, t) = decide(j, current: AppDelegate.version); text = t; can = tag != nil }
            else { text = "Couldn't reach GitHub to check: \(err?.localizedDescription ?? "HTTP \(code)")." }
            DispatchQueue.main.async { say(text, can) }
        }.resume()
    }

    /// Runs the bundled install script apart from this app, so it carries on when it quits the app.
    static var log: URL { Log.url.deletingLastPathComponent().appendingPathComponent("update.log") }

    /// Runs the copy of the install line's script that the app carries, never one it downloads, as the app's own
    /// child with the person's PATH. Its words go to update.log. When it fails while the app still runs, `failed` gets
    /// the reason from its last line; when it had already quit the app, it opens the app again, and the app finds the
    /// reason at its next start (`lastFailure`).
    static func run(_ args: [String], extra: [String: String] = [:], failed: ((String) -> Void)? = nil) {
        let script = Bundle.main.resourceURL!.appendingPathComponent("install-app.sh").path
        let dir = Bundle.main.bundleURL.deletingLastPathComponent().path
        if !FileManager.default.isWritableFile(atPath: dir) {
            failed?(args.isEmpty ? "cli-baton can't write to \(dir), so it can't put the new version there. Move cli-baton to your Applications folder, or update with the install line."
                                 : "cli-baton can't write to \(dir), so it can't take the app away from there. Nothing was removed.")
            return
        }
        FileManager.default.createFile(atPath: log.path, contents: nil)
        guard let h = try? FileHandle(forWritingTo: log) else { failed?("cli-baton couldn't write its update log."); return }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = [script] + args
        var env = ProcessInfo.processInfo.environment
        env["CLI_BATON_APP_DIR"] = dir
        env.removeValue(forKey: "CLI_BATON_PARENT_PID")
        // The person's own PATH, so the script sees a cli-baton from npm or a linked folder and leaves what it added.
        env["PATH"] = Engine.path
        for (k, v) in extra { env[k] = v }
        p.environment = env
        p.standardOutput = h; p.standardError = h; p.standardInput = FileHandle.nullDevice
        p.terminationHandler = { q in
            try? h.close()
            guard q.terminationStatus != 0 else { return }
            let why = lastFailure(consume: true) ?? "the update stopped before it finished (exit \(q.terminationStatus))."
            Log.write("install-app.sh failed: \(why)")
            DispatchQueue.main.async { failed?(why) }
        }
        do { try p.run(); Log.write("started install-app.sh \(args.joined(separator: " "))") } catch { failed?("cli-baton couldn't start its update: \(error.localizedDescription)") }
    }

    /// The reason of the last update that failed, from update.log, if it is from the last 15 minutes and not yet shown.
    static func lastFailure(consume: Bool = false) -> String? {
        guard let text = try? String(contentsOf: log, encoding: .utf8),
              let at = (try? FileManager.default.attributesOfItem(atPath: log.path))?[.modificationDate] as? Date,
              Date().timeIntervalSince(at) < 900 else { return nil }
        let lines = text.split(separator: "\n").map(String.init)
        guard let last = lines.last, last.hasPrefix("cli-baton-update: failed: ") else { return nil }
        if consume { try? (text + "cli-baton-update: shown\n").write(to: log, atomically: true, encoding: .utf8) }
        return String(last.dropFirst("cli-baton-update: failed: ".count))
    }}

// MARK: - Copy a report

/// "Copy a report", on the screens that say something went wrong: built by the engine (`cli-baton app-report`, D-389),
/// the same rules as the Windows app's, and put on the clipboard only. When the engine can't run, the app still
/// copies its own version, macOS's and why it couldn't start, with no log lines, since nothing cleaned them.
enum Report {
    static var macOS: String {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        var size = 0; sysctlbyname("hw.machine", nil, &size, nil, 0)
        var machine = [CChar](repeating: 0, count: max(size, 1)); sysctlbyname("hw.machine", &machine, &size, nil, 0)
        return "macOS \(v.majorVersion).\(v.minorVersion).\(v.patchVersion) (\(String(cString: machine)))"
    }

    /// The engine's report, or nil when it couldn't make one within 20 seconds. Its output goes to a file, so a silent
    /// engine can't hold this up past the 20 seconds; call it off the main thread.
    static func fromEngine(_ e: Engine, log: String, seconds: Double = 20) -> String? {
        guard FileManager.default.isExecutableFile(atPath: e.node) else { return nil }
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("cli-baton-report-\(UUID().uuidString)")
        FileManager.default.createFile(atPath: out.path, contents: nil)
        defer { try? FileManager.default.removeItem(at: out) }
        guard let h = try? FileHandle(forWritingTo: out) else { return nil }
        defer { try? h.close() }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: e.node)
        p.arguments = [e.entry, "app-report", "--log", log, "--lines", Bundle.main.resourceURL!.appendingPathComponent("report-lines.txt").path, "--app", "the Mac app \(AppDelegate.version)", "--system", macOS]
        p.environment = e.environment()
        p.standardOutput = h; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let deadline = Date().addingTimeInterval(seconds)
        while p.isRunning && Date() < deadline { usleep(50_000) }
        if p.isRunning { p.terminate(); usleep(300_000); if p.isRunning { kill(p.processIdentifier, SIGKILL) }; Log.write("the report took longer than \(Int(seconds)) seconds"); return nil }
        guard p.terminationStatus == 0, let text = try? String(contentsOf: out, encoding: .utf8), text.hasPrefix("cli-baton ") else { return nil }
        return text
    }

    static func build(engine: Engine?, problem: String?, log: String = Log.url.path) -> String {
        if let e = engine, let text = fromEngine(e, log: log) { return text + (problem.map { "What the app said: \($0)\n" } ?? "") }
        return "cli-baton \(AppDelegate.version), the Mac app\n\(macOS)\nWhy it couldn't start: \(problem ?? "its own part (the engine) couldn't run")\nNo lines of its log: cli-baton's own part couldn't clean them of names, folders and keys.\n"
    }

    /// Made in the background, so the window never waits on it; `done` runs on the main thread once it is on the clipboard.
    static func copy(engine: Engine?, problem: String?, done: @escaping () -> Void = {}) {
        DispatchQueue.global(qos: .userInitiated).async {
            let text = build(engine: engine, problem: problem)
            DispatchQueue.main.async {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
                Log.write("a report was copied (\(text.count) characters)")
                done()
            }
        }
    }
}

// MARK: - The app

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate {
    let options: Options
    var engine: Engine?
    var window: NSWindow!
    var page: Page?
    var status: NSStatusItem!
    var popover: NSPopover?
    var panelPage: Page?
    var mood = "idle"
    var started = Date()
    var timings: [String: Double] = [:]
    var restarts: [Date] = []
    var restartedOnce = false
    var killedOnce = false
    var hiddenTicks = 0
    var ticks = 0
    var timer: Timer?
    var pendingGo: String?
    let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    var pageBox: NSView!
    var starting: NSTextField!

    init(options: Options) { self.options = options }

    func applicationWillFinishLaunching(_ note: Notification) {
        // Before launching ends, so a click on a notification that opened the app reaches it.
        UNUserNotificationCenter.current().delegate = self
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        // Already running (opened again, or at login while it runs): bring that one's window up and leave.
        // One cli-baton per person: a lock file decides which stays. At login macOS can reopen the window's copy while
        // the login item starts another; looking at the running apps, each saw the other and both quit.
        if options.smokeTest == nil, options.memoryTest == nil, !AppDelegate.takeLock() {
            if !options.tray {
                NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "").first(where: { $0 != NSRunningApplication.current })?.activate(options: [])
                DistributedNotificationCenter.default().postNotificationName(AppDelegate.showNote, object: nil, userInfo: nil, deliverImmediately: true)
            }
            Log.write("another cli-baton holds the lock; this one quits")
            NSApp.terminate(nil)
            return
        }
        DistributedNotificationCenter.default().addObserver(forName: AppDelegate.showNote, object: nil, queue: .main) { [weak self] _ in self?.showWindow() }
        Log.write("cli-baton app \(AppDelegate.version) starting on macOS \(ProcessInfo.processInfo.operatingSystemVersionString)")
        // Open at login names this copy's path: after the app was moved, it is written again for where it is now.
        if Login.on, AppDelegate.installed, Login.path != Bundle.main.executableURL?.path { Login.set(true); Log.write("open at login: moved to \(Bundle.main.bundlePath)") }
        if let why = Updates.lastFailure(consume: true) { updateFailed = why; pendingGo = "settings"; Log.write("the last update failed: \(why)") }
        // TERM is Quit, as the install line sends it, so the dashboard and the watcher end properly (D-390).
        signal(SIGTERM, SIG_IGN)
        termSource.setEventHandler { NSApp.terminate(nil) }
        termSource.resume()
        buildMenu()
        buildWindow()
        buildStatusItem()
        if options.tray { closedToMenuBar = true; NSApp.setActivationPolicy(.accessory) } else { showWindow() }
        let e = Engine()
        engine = e
        e.onEnded = { [weak self] which in self?.engineStopped(which) }
        e.start { [weak self] ok in
            guard let self = self else { return }
            self.timings["dashboard"] = Date().timeIntervalSince(self.started) * 1000
            if ok {
                self.stoppedFor = nil
                e.startWatcher()
                // At login (--tray) no page is made until the window or the panel opens: no WebKit runs while hidden.
                if !self.closedToMenuBar { self.loadPage() }
                self.refreshIcon()
                self.startTimer()
                if let u = self.options.updateNow { DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.startUpdate(self.page, extra: ["CLI_BATON_APP_ZIP": u.0, "CLI_BATON_APP_SHA256": u.1]) } }
                if self.options.uninstallNow { DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.startUninstall() } }
            } else {
                Log.write("couldn't start: \(e.problem ?? "?")")
                self.showProblem(e.problem ?? "cli-baton couldn't start.")
                if let out = self.options.stoppedTest { self.stoppedTest(out) }
            }
        }
        if let out = options.smokeTest {
            DispatchQueue.main.asyncAfter(deadline: .now() + 120) { [weak self] in self?.smokeDone(out, ok: false, note: "no screen within 120 seconds") }
            // A slow first start: 2 seconds after the window shows, it says Starting…, not an empty window.
            if !options.tray {
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
                    guard let self = self, let v = self.window.contentView else { return }
                    self.smokeFacts["startingAt2s"] = self.page?.view.url == nil && !self.starting.isHidden
                    if let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) {
                        v.cacheDisplay(in: v.bounds, to: rep)
                        // How light the window is away from the words: an empty white window is what this guards against.
                        if let c = rep.colorAt(x: 20, y: 60)?.usingColorSpace(.deviceRGB) { self.smokeFacts["startingLightness"] = Double(c.brightnessComponent) }
                        if let png = rep.representation(using: .png, properties: [:]) { try? png.write(to: URL(fileURLWithPath: out + ".starting.png")) }
                    }
                }
            }
        }
        if let out = options.memoryTest { memoryTest(out) }
    }

    static var lockFD: Int32 = -1
    /// Holds ~/Library/Caches/io.github.cli-baton.app/app.lock for as long as this app runs; false when another does.
    static func takeLock() -> Bool {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Caches/io.github.cli-baton.app", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        // Closed in what the app starts, so the script of an update can't still hold it when it opens the new version.
        let fd = open(dir.appendingPathComponent("app.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard fd >= 0 else { return true }
        if flock(fd, LOCK_EX | LOCK_NB) != 0 { close(fd); return false }
        lockFD = fd
        return true
    }

    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0" }
    static let showNote = Notification.Name("io.github.cli-baton.app.show")

    func applicationWillTerminate(_ note: Notification) { engine?.stop() }

    // The window closes to the menu bar; the Dock icon shows only while the window does.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool { showWindow(); return true }

    // MARK: Window

    func buildWindow() {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 720), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "cli-baton"
        // The sky runs to the top: the title bar is see-through and shows no title, so the three window buttons sit
        // on the page. The title stays for the Window menu, Mission Control and VoiceOver.
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.minSize = NSSize(width: 380, height: 480)
        window.collectionBehavior = [.fullScreenPrimary]
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.backgroundColor = NSColor(calibratedRed: 0.055, green: 0.07, blue: 0.13, alpha: 1)   // The night's sky, until the page draws
        // The title bar in the dark, as on Windows: a light one sat above the night sky (seen in the first pictures).
        window.appearance = NSAppearance(named: .darkAqua)
        window.setFrameAutosaveName("cli-baton main window")
        if !window.setFrameUsingName("cli-baton main window") { window.center() }
        if let size = options.size { window.setContentSize(size); window.center() }
        let starting = NSTextField(labelWithString: "Starting…")
        self.starting = starting
        starting.textColor = NSColor(calibratedWhite: 0.85, alpha: 1)
        starting.font = NSFont.systemFont(ofSize: 15)
        starting.translatesAutoresizingMaskIntoConstraints = false
        // The night's own blue behind the page, so a slow first start shows Starting… on it and not on white.
        let night = NSColor(srgbRed: 11 / 255, green: 16 / 255, blue: 48 / 255, alpha: 1)
        window.backgroundColor = night
        let box = NSView()
        box.wantsLayer = true
        box.layer?.backgroundColor = night.cgColor
        pageBox = box
        box.addSubview(starting)
        strip.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(strip)
        stripHeight = strip.heightAnchor.constraint(equalToConstant: 28)
        NSLayoutConstraint.activate([
            starting.centerXAnchor.constraint(equalTo: box.centerXAnchor), starting.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            strip.leadingAnchor.constraint(equalTo: box.leadingAnchor), strip.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            strip.topAnchor.constraint(equalTo: box.topAnchor), stripHeight!
        ])
        window.contentView = box
        stripHeight?.constant = titleBarHeight
    }

    /// The window's page, made when it is first needed and let go after a minute hidden (see tick).
    @discardableResult
    func ensurePage() -> Page {
        if let p = page { return p }
        let p = Page(app: self, panel: false)
        page = p
        p.view.translatesAutoresizingMaskIntoConstraints = false
        pageBox.addSubview(p.view, positioned: .below, relativeTo: strip)
        NSLayoutConstraint.activate([
            p.view.leadingAnchor.constraint(equalTo: pageBox.leadingAnchor), p.view.trailingAnchor.constraint(equalTo: pageBox.trailingAnchor),
            p.view.topAnchor.constraint(equalTo: pageBox.topAnchor), p.view.bottomAnchor.constraint(equalTo: pageBox.bottomAnchor)
        ])
        return p
    }

    /// Why the background part stopped for good, shown until a good start: a page let go and made again shows it
    /// again, not "Starting…" for ever.
    var stoppedFor: String?

    func loadPage() {
        if let why = stoppedFor { showProblem(why); return }
        guard let u = engine?.page(panel: false) else { return }
        pageReady = false
        ensurePage().load(u)
    }

    /// Hidden for a minute, the page and the panel are let go and WebKit's processes for them end; they are made
    /// again, where the page was, when the window or the panel opens. The icon keeps its own small read.
    func letPageGo() {
        hiddenTicks = 0
        guard let p = page else { dropPanel(); return }
        p.view.evaluateJavaScript("document.querySelector('#bar [aria-current]')?.dataset.page ?? ''") { [weak self] r, _ in
            guard let self = self, self.page === p, self.closedToMenuBar else { return }
            if let where_ = r as? String, !where_.isEmpty, where_ != "home", self.pendingGo == nil { self.pendingGo = where_ }
            p.view.removeFromSuperview()
            self.page = nil
            self.pageReady = false
            self.dropPanel()
            Log.write("hidden: the page was let go; it opens again with the window")
        }
    }

    func dropPanel() {
        popover?.performClose(nil)
        panelPage = nil
        popover = nil
    }

    var letGoAfter: Double { Double(ProcessInfo.processInfo.environment["CLI_BATON_APP_LET_GO_AFTER"] ?? "") ?? 60 }

    func startTimer() {
        guard timer == nil else { return }
        let every = min(15, max(1, letGoAfter / 2))
        let t = Timer(timeInterval: every, repeats: true) { [weak self] _ in self?.tick(every) }
        t.tolerance = every / 3
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func tick(_ every: Double) {
        ticks += 1
        let hidden = closedToMenuBar && popover?.isShown != true
        hiddenTicks = hidden ? hiddenTicks + 1 : 0
        if hidden, page != nil || panelPage != nil, Double(hiddenTicks) * every >= letGoAfter { letPageGo() }
        // The icon reads the mood itself about every 45 seconds, as on Windows: a page that is covered, minimized or
        // let go reads nothing (document.hidden), so it can't be left to the page.
        if Double(ticks) * every >= 45 { ticks = 0; refreshIcon() }
    }

    func refreshIcon() {
        guard let e = engine, let b = e.base, let t = e.token, let url = URL(string: b.absoluteString + "/tray.json") else { return }
        var r = URLRequest(url: url, timeoutInterval: 20)
        r.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization")
        Engine.local.dataTask(with: r) { [weak self] data, _, _ in
            var mood = "offline", headline = ""
            if let d = data, let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], let m = j["mood"] as? String { mood = m; headline = j["headline"] as? String ?? "" }
            DispatchQueue.main.async { self?.setMood(mood, headline) }
        }.resume()
    }

    func setMood(_ mood: String, _ headline: String) {
        if mood != self.mood { Log.write("icon: \(mood)") }
        self.mood = mood
        status.button?.image = Icon.image(mood)
        // The page's sentence, once: many already start with "cli-baton" ("cli-baton is paused since…").
        let words = headline.isEmpty ? Icon.words(mood) : headline.hasPrefix("cli-baton") ? headline : "cli-baton: \(headline)"
        status.button?.toolTip = words
        status.button?.setAccessibilityLabel(words)
    }

    /// The dashboard or the watcher stopped by itself: started again, at most three times in ten minutes, as on Windows.
    func engineStopped(_ which: String) {
        guard let e = engine, !e.stopping else { return }
        restarts.removeAll { Date().timeIntervalSince($0) > 600 }
        if restarts.count >= 3 {
            Log.write("\(which) stopped again; left stopped after 3 starts in 10 minutes")
            if which == "watch" { return }
            let why = "Its background part stopped three times in a few minutes, so it was left stopped."
            e.problem = why
            setMood("offline", why)
            showProblem(why)
            return
        }
        restarts.append(Date())
        Log.write("\(which) stopped; starting it again")
        if which == "watch" { DispatchQueue.main.asyncAfter(deadline: .now() + 2) { if !e.stopping { e.startWatcher() } }; return }
        setMood("offline", "cli-baton's background part stopped. It is starting again.")
        e.base = nil
        e.token = nil
        e.start { [weak self] ok in
            guard let self = self else { return }
            if !ok { self.setMood("offline", e.problem ?? ""); self.showProblem(e.problem ?? "cli-baton couldn't start again."); return }
            Log.write("dashboard started again")
            self.stoppedFor = nil
            self.restartedOnce = true
            // The panel and the page showed the old address: they are made again.
            self.dropPanel()
            if self.page != nil || !self.closedToMenuBar { self.loadPage() }
            self.refreshIcon()
        }
    }

    let strip = DragStrip()
    var stripHeight: NSLayoutConstraint?
    var fullScreen = false

    /// How tall the see-through title bar is (0 in full screen, where macOS shows it only when the pointer is at the top).
    var titleBarHeight: CGFloat { fullScreen ? 0 : max(0, window.frame.height - window.contentLayoutRect.height) }

    func windowDidEnterFullScreen(_ n: Notification) { fullScreen = true; titleBarChanged() }
    func windowDidExitFullScreen(_ n: Notification) {
        fullScreen = false; titleBarChanged()
        if closeAfterFullScreen { closeAfterFullScreen = false; closeToMenuBar() }
    }
    func titleBarChanged() {
        stripHeight?.constant = titleBarHeight
        strip.isHidden = fullScreen
        if let p = page { sendHost(p) }
    }

    func showWindow() {
        closedToMenuBar = false
        NSApp.setActivationPolicy(.regular)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if page == nil { loadPage() } else { page?.send(["type": "refresh"]) }
    }

    /// Closed to the menu bar (or started there at login): the one time the page is let go, after a minute. A window
    /// that is only minimized or hidden with Cmd+H keeps its page, so it is back at once.
    var closedToMenuBar = false
    var closeAfterFullScreen = false

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        // In full screen, hiding the window would leave an empty black space: leave full screen first, then close.
        if sender.styleMask.contains(.fullScreen) { closeAfterFullScreen = true; sender.toggleFullScreen(nil); return false }
        closeToMenuBar()
        return false
    }

    func closeToMenuBar() {
        window.orderOut(nil)
        closedToMenuBar = true
        NSApp.setActivationPolicy(.accessory)
    }

    func showProblem(_ text: String) {
        stoppedFor = text
        let html = "<!doctype html><meta charset=utf-8><body style='margin:0;display:grid;place-items:center;height:100vh;background:#0e1221;color:#e8ecf6;font:15px -apple-system,sans-serif'><div style='max-width:32em;padding:24px'><h1 style='font-size:20px;font-weight:600'>cli-baton couldn't start</h1><p>\(AppDelegate.escape(text))</p><p>Quit cli-baton and open it again. If it stays like this, the log is in ~/Library/Logs/cli-baton.</p><p style='margin-top:22px'><button id=r style='font:inherit;padding:10px 18px;border-radius:10px;border:1px solid #a8c4ff;background:#1a2466;color:#fff;cursor:pointer'>Copy a report</button></p><p id=rs style='font-size:14px'>For asking for help: the version, the macOS version and the last lines of the log, without your names, folders, projects or keys. It only goes to your clipboard; you choose where to paste it.</p><script>document.getElementById('r').onclick=function(){window.webkit.messageHandlers.cliBaton.postMessage({type:'copy-report'});document.getElementById('rs').textContent='Making the report…';};</script></div>"
        ensurePage().view.loadHTMLString(html, baseURL: nil)
        if let out = options.smokeTest { smokeDone(out, ok: false, note: text) }
    }

    static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "'", with: "&#39;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    // MARK: Menus

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About cli-baton", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Settings…", action: #selector(openSettings), keyEquivalent: ",")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide cli-baton", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit cli-baton", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        // Edit: without it, Cmd+C and Cmd+V do nothing in the page's text boxes.
        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        let fs = win.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fs.keyEquivalentModifierMask = [.command, .control]
        winItem.submenu = win
        NSApp.windowsMenu = win
        NSApp.mainMenu = main
    }

    @objc func openSettings() { show(page: "settings") }

    /// The window on a page of the bar: now if its page is ready, else as soon as it says so, once.
    var pageReady = false
    func show(page to: String) {
        pendingGo = to
        showWindow()
        if pageReady, let p = page { p.send(["type": "go", "page": to]); pendingGo = nil }
    }

    // MARK: Menu bar icon and its panel

    func buildStatusItem() {
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        status.button?.image = Icon.image(mood)
        status.button?.toolTip = Icon.words(mood)
        status.button?.setAccessibilityLabel(Icon.words(mood))
        status.button?.target = self
        status.button?.action = #selector(statusClicked(_:))
        status.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }

    @objc func statusClicked(_ sender: NSStatusBarButton) {
        if NSApp.currentEvent?.type == .rightMouseUp || NSApp.currentEvent?.modifierFlags.contains(.control) == true {
            let menu = NSMenu()
            menu.addItem(withTitle: "Open cli-baton", action: #selector(openWindow), keyEquivalent: "").target = self
            menu.addItem(.separator())
            menu.addItem(withTitle: "Quit cli-baton", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
            status.menu = menu
            status.button?.performClick(nil)
            status.menu = nil
            return
        }
        togglePanel()
    }

    @objc func openWindow() { showWindow() }

    var outsideClicks: Any?
    func closePanel() {
        popover?.performClose(nil)
        if let m = outsideClicks { NSEvent.removeMonitor(m); outsideClicks = nil }
    }

    func togglePanel() {
        if let p = popover, p.isShown { closePanel(); return }
        guard let e = engine, let url = e.page(panel: true) else { showWindow(); return }
        let page = panelPage ?? Page(app: self, panel: true)
        if panelPage == nil { panelPage = page; page.load(url) } else { page.send(["type": "refresh"]) }
        let vc = NSViewController()
        vc.view = page.view
        let pop = popover ?? NSPopover()
        pop.behavior = .transient
        pop.contentViewController = vc
        if pop.contentSize.height < 10 { pop.contentSize = NSSize(width: 380, height: 420) }
        popover = pop
        // cli-baton isn't the active app when its icon is clicked, so a transient panel wouldn't close on a click in
        // another app: it is made active, and a click anywhere else closes the panel too.
        NSApp.activate(ignoringOtherApps: true)
        if let b = status.button { pop.show(relativeTo: b.bounds, of: b, preferredEdge: .minY) }
        if outsideClicks == nil {
            outsideClicks = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in self?.closePanel() }
        }
    }

    // MARK: What the page says

    func heard(_ type: String, _ m: [String: Any], from: Page) {
        switch type {
        case "ready":
            sendHost(from)
            if !from.panel, let why = updateFailed { updateFailed = nil; from.send(["type": "update", "text": "The update didn't go through: \(why)", "canInstall": true, "failed": true]) }
            if !from.panel { pageReady = true }
            if !from.panel, let g = pendingGo { pendingGo = nil; from.send(["type": "go", "page": g]) }
        case "notifications-ask":
            Notes.askOnce()
        case "autostart":
            Login.set((m["on"] as? String) == "on")
            sendHost(from)
        case "update-check":
            Updates.check { text, can in from.send(["type": "update", "text": text, "canInstall": can]) }
        case "update-install":
            startUpdate(from)
        case "uninstall":
            askUninstall()
        case "install-git":
            // Apple's own installer for its command line tools, which bring git (D-393). macOS asks the person first.
            let x = Process(); x.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select"); x.arguments = ["--install"]
            do { try x.run(); Log.write("asked macOS to install its command line tools (git)") } catch { Log.write("xcode-select --install: \(error.localizedDescription)") }
        case "copy-report":
            Report.copy(engine: engine, problem: engine?.problem) {
                from.send(["type": "copied"])
                // The app's own "couldn't start" screen isn't the page: its sentence is set here.
                from.view.evaluateJavaScript("var e = document.getElementById('rs'); if (e && !window.cliBatonHost) e.textContent = 'Copied. Paste it where you ask for help; nothing was sent.'", completionHandler: nil)
            }
        case "state":
            let mood = m["mood"] as? String ?? "idle", headline = m["headline"] as? String ?? ""
            setMood(mood, headline)
            if timings["firstState"] == nil { timings["firstState"] = Date().timeIntervalSince(started) * 1000 }
            if !from.panel { memoryHeard(mood) }
            // CI: the dashboard is ended once the first screen shows; the window must follow the one started again.
            if options.smokeTest != nil, !from.panel, ProcessInfo.processInfo.environment["CLI_BATON_APP_TEST_KILL"] == "dashboard" {
                if !killedOnce, mood != "offline" { killedOnce = true; Log.write("CI: ending the dashboard"); engine?.dashboard?.terminate(); return }
                if !restartedOnce || mood == "offline" { return }
            }
            if let out = options.smokeTest, !from.panel, options.waitFor == nil || options.waitFor == mood { smokeDone(out, ok: true, note: mood, headline: headline) }
        case "open":
            popover?.performClose(nil); showWindow()
        case "panel-size":
            if let h = Double(m["height"] as? String ?? ""), let pop = popover {
                let screen = NSScreen.main?.visibleFrame.height ?? 800
                pop.contentSize = NSSize(width: 380, height: min(max(h, 120), screen * 0.8))
            }
        default:
            Log.write("the page asked for \(type), which this app doesn't do yet")
        }
    }

    /// Install it: the same for the page's button and for CI (--update-now). `extra` names a zip for CI.
    func startUpdate(_ from: Page?, extra: [String: String] = [:]) {
        let busy = engine?.tasks() ?? 0
        if busy > 0 { from?.send(["type": "update", "text": "A task is still running. The update waits until it is done; try again then.", "canInstall": true]); return }
        from?.send(["type": "update", "text": "Installing… cli-baton closes for a moment and opens the new version.", "canInstall": false])
        Updates.run([], extra: extra) { [weak self] why in
            self?.updateFailed = why
            from?.send(["type": "update", "text": "The update didn't go through: \(why)", "canInstall": true, "failed": true])
        }
    }

    func startUninstall() {
        Updates.run(["--uninstall"]) { [weak self] why in
            guard let self = self else { return }
            let a = NSAlert()
            a.messageText = "cli-baton wasn't uninstalled"
            a.informativeText = why
            a.addButton(withTitle: "OK")
            self.showWindow()
            a.beginSheetModal(for: self.window, completionHandler: nil)
        }
    }

    /// An update that failed after the app had quit: its reason, shown on Settings once the page is there.
    var updateFailed: String?

    func sendHost(_ to: Page) {
        to.send(["type": "host", "version": AppDelegate.version, "autostart": Login.on, "installed": AppDelegate.installed, "system": "mac",
                 "top": to.panel ? 0 : Int(titleBarHeight.rounded(.up))])
    }

    /// Installed: run from where it was put, not from the .dmg it came in or from a folder macOS moved it to
    /// because it still carries a browser's mark (App Translocation), where it can't update or uninstall itself.
    static var installed: Bool {
        let p = Bundle.main.bundlePath
        return !p.hasPrefix("/Volumes/") && !p.contains("/AppTranslocation/")
    }

    func askUninstall() {
        showWindow()
        // A task started from the app runs on its Node and files: uninstalling waits for it, as the script does (D-332).
        if (engine?.tasks() ?? 0) > 0 {
            let w = NSAlert()
            w.messageText = "A task is still running"
            w.informativeText = "Uninstalling waits until it is done, so the task isn't cut off halfway. Try again then."
            w.addButton(withTitle: "OK")
            w.beginSheetModal(for: window, completionHandler: nil)
            return
        }
        let a = NSAlert()
        a.messageText = "Uninstall cli-baton?"
        a.informativeText = "This removes the app, what it starts at login, and its log and settings. Your projects stay as they are, and so does a cli-baton you installed from the terminal, with what it added."
        a.addButton(withTitle: "Uninstall")
        a.addButton(withTitle: "Cancel")
        a.alertStyle = .warning
        a.beginSheetModal(for: window) { r in if r == .alertFirstButtonReturn { self.startUninstall() } }
    }

    // MARK: Links

    /// Only web pages: a pull request, the agents' download pages. Never a file or a program.
    static func openExternal(_ url: URL?) {
        guard let u = url, u.scheme == "https" else { return }
        NSWorkspace.shared.open(u)
    }

    // MARK: CI

    var smokeWritten = false
    var smokeFacts: [String: Any] = [:]

    /// CI: after the first state (or the one --wait-for names): the layout facts the checks read, a picture of the
    /// page and one of the panel, and with --reopen-test where the page is after the window was closed and opened
    /// again from the menu bar and from the Dock. Then the report, time for CI's own picture, and quit.
    func smokeDone(_ out: String, ok: Bool, note: String, headline: String = "") {
        if smokeWritten { return }
        smokeWritten = true
        let finish = { [weak self] (picture: Bool) in
            guard let self = self else { return }
            var report: [String: Any] = ["ok": ok, "mood": note, "restarted": self.restartedOnce, "headline": headline, "windowNumber": self.window.windowNumber,
                                         "cliBatonFrom": self.engine?.from ?? "", "timings": self.timings, "picture": picture,
                                         "scale": self.window.backingScaleFactor, "macOS": ProcessInfo.processInfo.operatingSystemVersionString,
                                         "titleBar": self.titleBarHeight, "size": [self.window.contentLayoutRect.width, self.window.frame.height]]
            for (k, v) in self.smokeFacts { report[k] = v }
            if let d = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) { try? d.write(to: URL(fileURLWithPath: out)) }
            // Time for CI to take its own picture of the whole window, title bar included.
            DispatchQueue.main.asyncAfter(deadline: .now() + (ok ? 4 : 0.5)) { NSApp.terminate(nil) }
        }
        guard ok, let view = page?.view else { finish(false); return }
        let layout = """
        (() => { const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--win-top')) || 0;
          const seen = (e) => e && !e.closest('[hidden]') && e.getBoundingClientRect().height > 0;
          const tops = ['home', 'cards', 'sheet'].map((id) => document.getElementById(id)).filter(seen).map((e) => Math.round(e.getBoundingClientRect().top));
          const a = document.querySelector('.first-acts'), si = document.getElementById('sheet-in');
          const below = seen(a) && seen(si) ? Math.round(si.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom) : null;
          const page = document.querySelector('#bar [aria-current]')?.dataset.page ?? null;
          return JSON.stringify({ winTop: top, topmost: tops.length ? Math.min(...tops) : null, underActs: below, page }); })()
        """
        func facts(_ key: String, _ then: @escaping () -> Void) {
            view.evaluateJavaScript(layout) { r, _ in
                if let t = r as? String, let d = t.data(using: .utf8), let j = try? JSONSerialization.jsonObject(with: d) { self.smokeFacts[key] = j }
                then()
            }
        }
        func picture(_ v: WKWebView, _ file: String, _ then: @escaping (Bool) -> Void) {
            v.takeSnapshot(with: nil) { image, _ in
                var saved = false
                if let img = image, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
                    saved = (try? png.write(to: URL(fileURLWithPath: file))) != nil
                }
                then(saved)
            }
        }
        let after = { (t: Double, f: @escaping () -> Void) in DispatchQueue.main.asyncAfter(deadline: .now() + t, execute: f) }
        // The page has drawn; give it a moment to lay out.
        after(1.5) {
            facts("layout") {
                picture(view, out + ".png") { saved in
                    // The small panel under the menu bar icon.
                    self.togglePanel()
                    after(3) {
                        let done = { self.popover?.performClose(nil); if self.options.reopenTest { self.reopen(then: { finish(saved) }) } else if self.options.returnTest { self.returnTest(then: { finish(saved) }) } else if self.options.notesTest { self.notesTest(then: { finish(saved) }) } else { finish(saved) } }
                        if let pv = self.panelPage?.view { picture(pv, out + ".panel.png") { _ in done() } } else { done() }
                    }
                }
            }
        }
    }

    /// CI, --notes-test: presses Done on the first start as a person would (or, after the terminal, finds no welcome),
    /// then asks again from the page; macOS must be asked once. Then what a click on a notification does: the window on Finished.
    func notesTest(then: @escaping () -> Void) {
        let after = { (t: Double, f: @escaping () -> Void) in DispatchQueue.main.asyncAfter(deadline: .now() + t, execute: f) }
        let press = "(() => { const b = [...document.querySelectorAll('button')].find((x) => /^(Done|Continue anyway)$/.test(x.textContent.trim())); if (!b) return 'no button'; b.click(); return b.textContent.trim(); })()"
        let ask = "document.querySelector('#bar [aria-current]')?.dataset.page ?? ''"
        page?.view.evaluateJavaScript(press) { r, _ in
            self.smokeFacts["pressed"] = r as? String ?? ""
            after(3) {
                self.page?.view.evaluateJavaScript("window.webkit.messageHandlers.cliBaton.postMessage({ type: 'notifications-ask' }); 1", completionHandler: nil)
                after(2) {
                    self.smokeFacts["askedFlag"] = UserDefaults.standard.string(forKey: "askedNotificationsFor") ?? ""
                    self.page?.send(["type": "go", "page": "agents"])
                    after(1.5) {
                        self.show(page: "finished")
                        after(1.5) {
                            self.page?.view.evaluateJavaScript(ask) { r, _ in
                                self.smokeFacts["pageAfterClick"] = r as? String ?? ""
                                then()
                            }
                        }
                    }
                }
            }
        }
    }

    /// CI, --memory-test: writes each phase to the file (open, hidden, back <ms>, done) and holds it for 20 seconds,
    /// while CI measures the app and everything it started. Hidden, the page is let go; shown again, it must come back.
    var memoryPhase = ""
    var memoryBackFrom: Date?
    func memoryTest(_ out: String) {
        func write(_ line: String) { memoryPhase = line; try? (line + "\n").write(toFile: out, atomically: true, encoding: .utf8); Log.write("memory test: \(line)") }
        write("starting")
        memoryStep = { [weak self] in
            guard let self = self else { return }
            write("open")
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
                self.window.performClose(nil)
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                    self.letPageGo()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
                        write(self.page == nil ? "hidden" : "hidden-but-kept")
                        DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
                            self.memoryBackFrom = Date()
                            self.showWindow()
                            DispatchQueue.main.asyncAfter(deadline: .now() + 30) { if self.memoryBackFrom != nil { write("back -1"); write("done"); NSApp.terminate(nil) } }
                        }
                    }
                }
            }
        }
        memoryBack = { [weak self] in
            guard let self = self, let from = self.memoryBackFrom else { return }
            self.memoryBackFrom = nil
            write("back \(Int(Date().timeIntervalSince(from) * 1000))")
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) { write("done"); DispatchQueue.main.asyncAfter(deadline: .now() + 1) { NSApp.terminate(nil) } }
        }
    }
    var memoryStep: (() -> Void)?
    var memoryBack: (() -> Void)?
    func memoryHeard(_ mood: String) {
        guard options.memoryTest != nil, mood != "offline", mood != "loading" else { return }
        if let step = memoryStep { memoryStep = nil; step() } else if memoryBackFrom != nil, let back = memoryBack { memoryBack = nil; back() }
    }

    /// CI, --stopped-test: the reason it couldn't start, after the window was closed, the page let go and the window opened.
    func stoppedTest(_ out: String) {
        let after = { (t: Double, f: @escaping () -> Void) in DispatchQueue.main.asyncAfter(deadline: .now() + t, execute: f) }
        after(2) {
            self.window.performClose(nil)
            after(1.5) {
                self.letPageGo()
                after(1.5) {
                    let letGo = self.page == nil
                    self.showWindow()
                    after(2) {
                        let done = { (text: String) in
                            let j: [String: Any] = ["letGo": letGo, "shownAgain": text, "starting": !self.starting.isHidden && self.page == nil]
                            if let d = try? JSONSerialization.data(withJSONObject: j) { try? d.write(to: URL(fileURLWithPath: out)) }
                            NSApp.terminate(nil)
                        }
                        if let v = self.page?.view { v.evaluateJavaScript("document.body ? document.body.innerText : ''") { r, _ in done(r as? String ?? "") } } else { done("") }
                    }
                }
            }
        }
    }

    /// CI: on Agents, minimized for longer than a page may stay hidden, then out of the Dock; then hidden (Cmd+H) the
    /// same way and shown again. Each time: the page was kept, and is on Agents at once.
    func returnTest(then: @escaping () -> Void) {
        let after = { (t: Double, f: @escaping () -> Void) in DispatchQueue.main.asyncAfter(deadline: .now() + t, execute: f) }
        let ask = "JSON.stringify({ page: document.querySelector('#bar [aria-current]')?.dataset.page ?? '', ready: document.readyState, path: location.pathname, bar: document.querySelectorAll('#bar button').length })"
        // Where the page is, asked every half second for up to 10 seconds until it names a page of the bar.
        func whereIs(_ key: String, _ tries: Int = 20, _ done: @escaping () -> Void) {
            guard let v = self.page?.view else {
                if tries > 0 { after(0.5) { whereIs(key, tries - 1, done) } } else { self.smokeFacts[key] = ""; done() }
                return
            }
            v.evaluateJavaScript(ask) { r, e in
                let text = r as? String ?? ""
                let j = (text.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
                let page = j["page"] as? String ?? ""
                if page.isEmpty && tries > 0 { after(0.5) { whereIs(key, tries - 1, done) }; return }
                self.smokeFacts[key] = page
                self.smokeFacts[key + "Seen"] = j.isEmpty ? (e.map { "\($0)" } ?? "no answer") : j
                done()
            }
        }
        page?.send(["type": "go", "page": "agents"])
        after(1.5) {
            self.window.miniaturize(nil)
            after(1.5) {
                self.letPageGo()
                after(1) {
                    self.smokeFacts["keptWhileMinimized"] = self.page != nil
                    self.smokeFacts["pendingGo"] = self.pendingGo ?? ""
                    self.window.deminiaturize(nil)
                    after(1) {
                        whereIs("pageAfterDock") {
                            NSApp.hide(nil)
                            after(1.5) {
                                self.letPageGo()
                                after(1) {
                                    self.smokeFacts["keptWhileHidden"] = self.page != nil
                                    NSApp.unhide(nil)
                                    after(1) { whereIs("pageAfterUnhide") { then() } }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// CI: Settings open, the window closed; opened from the menu bar's menu item, then closed and opened from the Dock.
    func reopen(then: @escaping () -> Void) {
        let after = { (t: Double, f: @escaping () -> Void) in DispatchQueue.main.asyncAfter(deadline: .now() + t, execute: f) }
        let ask = "document.querySelector('#bar [aria-current]')?.dataset.page ?? ''"
        page?.send(["type": "go", "page": "settings"])
        after(1) {
            self.window.performClose(nil)
            after(1.5) {
                self.smokeFacts["hiddenAfterClose"] = !self.window.isVisible
                self.openWindow()
                after(1.5) {
                    self.page?.view.evaluateJavaScript(ask) { r, _ in
                        self.smokeFacts["pageAfterMenuBar"] = r as? String ?? ""
                        self.window.performClose(nil)
                        after(1.5) {
                            _ = self.applicationShouldHandleReopen(NSApp, hasVisibleWindows: false)
                            after(1.5) {
                                self.page?.view.evaluateJavaScript(ask) { r, _ in
                                    self.smokeFacts["pageAfterDock"] = r as? String ?? ""
                                    then()
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

// MARK: - Notifications

/// cli-baton's own notifications, from the app with its name and icon (D-396). cli-baton runs the app with --notify
/// for each one; a click opens the window on the page it names. macOS asks whether they may show once, at the end
/// of the first start. When they may not, cli-baton shows them as before (osascript), so none is lost.
enum Notes {
    static let pages: Set<String> = ["home", "finished"]

    /// For CI, where nobody can answer macOS's question: CLI_BATON_TEST_NOTIFICATIONS=yes, no or waiting stands for
    /// the answer, and with yes a notification is written to CLI_BATON_TEST_NOTIFY_LOG instead of being shown.
    static var testAnswer: String? { ProcessInfo.processInfo.environment["CLI_BATON_TEST_NOTIFICATIONS"] }

    /// 0: the system took it. 3: not allowed, or macOS hasn't had an answer yet. 4: a failure. 5: handed on without
    /// an answer in time (not shown again).
    static func post(title: String, body: String, page: String) -> Int32 {
        let to = pages.contains(page) ? page : "home"
        if let t = testAnswer {
            guard t == "yes" else { return 3 }
            guard let log = ProcessInfo.processInfo.environment["CLI_BATON_TEST_NOTIFY_LOG"] else { return 4 }
            if !FileManager.default.fileExists(atPath: log) { FileManager.default.createFile(atPath: log, contents: nil) }
            guard let h = FileHandle(forWritingAtPath: log) else { return 4 }
            defer { try? h.close() }
            do { try h.seekToEnd(); try h.write(contentsOf: Data("\(title)\t\(body)\t\(to)\n".utf8)) } catch { return 4 }
            return 0
        }
        let c = UNUserNotificationCenter.current()
        let asked = DispatchSemaphore(value: 0)
        var status = UNAuthorizationStatus.notDetermined
        c.getNotificationSettings { s in status = s.authorizationStatus; asked.signal() }
        if asked.wait(timeout: .now() + 5) == .timedOut { Log.write("notification: macOS didn't say within 5 seconds whether it may show one; shown the old way"); return 4 }
        guard status == .authorized || status == .provisional else { Log.write("notification: macOS says \(name(status)); shown the old way"); return 3 }
        let n = UNMutableNotificationContent()
        n.title = String(title.prefix(120))
        n.body = String(body.prefix(400))
        n.userInfo = ["page": to]
        let added = DispatchSemaphore(value: 0)
        var failed = false
        c.add(UNNotificationRequest(identifier: UUID().uuidString, content: n, trigger: nil)) { e in failed = e != nil; added.signal() }
        if added.wait(timeout: .now() + 8) == .timedOut { Log.write("notification: handed to macOS, no answer within 8 seconds"); return 5 }
        Log.write(failed ? "notification: macOS didn't take it; shown the old way" : "notification: shown by the app")
        return failed ? 4 : 0
    }

    static func name(_ s: UNAuthorizationStatus) -> String {
        switch s {
        case .notDetermined: return "it hasn't been asked, or has no answer yet"
        case .denied: return "not allowed"
        case .authorized: return "allowed"
        case .provisional: return "allowed quietly"
        default: return "state \(s.rawValue)"
        }
    }

    /// At the end of the first start (or the first time the window shows, after the terminal), when macOS has no
    /// answer yet: its own state decides, and at most once per version. Nothing waits for the answer: until it
    /// comes, and after a no, cli-baton shows its notifications as before. A question nobody answered is asked again
    /// at a later start.
    static var askingNow = false
    static func askOnce() {
        if askingNow { Log.write("notifications: asked before, not again"); return }
        askingNow = true
        let version = AppDelegate.version, mark = "askedNotificationsFor"
        let ask = {
            if UserDefaults.standard.string(forKey: mark) == version { Log.write("notifications: asked before, not again"); return }
            Log.write("notifications: asked")
            let answered: (Bool, Error?) -> Void = { yes, e in
                DispatchQueue.main.async {
                    UserDefaults.standard.set(version, forKey: mark)
                    if let e = e { Log.write("notifications: macOS answered with an error: \(e.localizedDescription)") }
                    Log.write("notifications: \(yes ? "allowed" : "not allowed")")
                }
            }
            if let t = testAnswer {
                if t != "waiting" { DispatchQueue.main.asyncAfter(deadline: .now() + 1) { answered(t == "yes", nil) } }
                return
            }
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound], completionHandler: answered)
        }
        // The switch for the test stands for a macOS that hasn't answered yet.
        if testAnswer != nil { ask(); return }
        UNUserNotificationCenter.current().getNotificationSettings { s in
            DispatchQueue.main.async {
                guard s.authorizationStatus == .notDetermined else { Log.write("notifications: macOS already has an answer (\(name(s.authorizationStatus))), not asked"); return }
                ask()
            }
        }
    }
}

extension AppDelegate: UNUserNotificationCenterDelegate {
    // Shown also while the window is in front.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let said = response.notification.request.content.userInfo["page"] as? String ?? "home"
        let to = Notes.pages.contains(said) ? said : "home"
        DispatchQueue.main.async {
            Log.write("notification clicked: \(to)")
            self.show(page: to)
            done()
        }
    }
}

// MARK: - Start

// For CI, without a window: the menu bar icon for a mood, on a light and a dark bar (--icon-shot running out.png).
// One of cli-baton's own notifications (--notify title message page); the exit code says what became of it.
if CommandLine.arguments.count >= 5, CommandLine.arguments[1] == "--notify" {
    let became = Notes.post(title: CommandLine.arguments[2], body: CommandLine.arguments[3], page: CommandLine.arguments[4])
    Log.queue.sync {} // the log is written beside this: its last line comes first
    exit(became)
}
if CommandLine.arguments.count >= 4, CommandLine.arguments[1] == "--icon-shot" {
    let ok = Icon.shot(CommandLine.arguments[2], to: CommandLine.arguments[3])
    try? Icon.words(CommandLine.arguments[2]).write(toFile: CommandLine.arguments[3] + ".txt", atomically: true, encoding: .utf8)
    exit(ok ? 0 : 1)
}
// For CI, without a window: what the app would offer from a release's description (--update-test release.json
// 0.2.0 prints "offer 0.3.0" or "no: why"), and open at login turned on or off (--login-test on|off).
let argv = CommandLine.arguments
if argv.count >= 4, argv[1] == "--update-test" {
    let json = (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: argv[2])))) as? [String: Any] ?? [:]
    let (tag, why) = Updates.decide(json, current: argv[3])
    print(tag.map { "offer \($0)" } ?? "no: \(why)")
    exit(0)
}
if argv.count >= 3, argv[1] == "--login-test" {
    Login.set(argv[2] == "on")
    print("\(Login.on ? "on" : "off") \(Login.file.path)")
    exit(0)
}

// For CI: the PATH the app hands cli-baton, from the person's own shell (--path-test out.txt).
if CommandLine.arguments.count >= 3, CommandLine.arguments[1] == "--path-test" {
    let t = Date()
    let path = Engine.path
    try? "\(path)\n\(Int(Date().timeIntervalSince(t) * 1000))\n".write(toFile: CommandLine.arguments[2], atomically: true, encoding: .utf8)
    exit(0)
}

// For CI: the report Copy a report makes, from a given log, as the app makes it (--report-test app.log out.txt).
if CommandLine.arguments.count >= 4, CommandLine.arguments[1] == "--report-test" {
    let e = Engine()
    let text = Report.build(engine: e, problem: FileManager.default.isExecutableFile(atPath: e.node) ? nil : "cli-baton's own Node isn't in the app (\(e.node))", log: CommandLine.arguments[2])
    try? text.write(toFile: CommandLine.arguments[3], atomically: true, encoding: .utf8)
    exit(0)
}

let options = Options.parse(CommandLine.arguments)
let app = NSApplication.shared
let delegate = AppDelegate(options: options)
app.delegate = delegate
app.run()
