// The cli-baton app for a Mac (D-383): a window and an icon in the menu bar around the page the dashboard
// already serves (/app), as the Windows app does. It starts `cli-baton dashboard --port 0` with its own Node
// (or an install's), reads the local address and token the dashboard prints, and shows the page in WKWebView.
// Everything the app knows and does comes from that page and its dashboard; this file only keeps the
// window, the menu bar icon, its panel and the processes.
//
// Built with the Swift compiler of Apple's command line tools, no Xcode project: see mac/build.sh.
import Cocoa
import WebKit

// MARK: - Options

struct Options {
    var tray = false          // start with no window, as at login
    var smokeTest: String?    // CI: start, wait for the first screen, write a report and a picture, quit
    static func parse(_ args: [String]) -> Options {
        var o = Options()
        var i = 1
        while i < args.count {
            switch args[i] {
            case "--tray": o.tray = true
            case "--smoke-test": if i + 1 < args.count { o.smokeTest = args[i + 1]; i += 1 }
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
        let d = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/cli-baton", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d.appendingPathComponent("app.log")
    }()
    static let queue = DispatchQueue(label: "cli-baton.log")
    static func write(_ line: String) {
        let clean = line.replacingOccurrences(of: #"token=[\w-]+"#, with: "token=…", options: .regularExpression)
        let stamp = ISO8601DateFormatter().string(from: Date())
        queue.async {
            let data = "\(stamp) \(clean)\n".data(using: .utf8)!
            if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(data); try? h.close() }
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
        if FileManager.default.fileExists(atPath: home.appendingPathComponent(".cli-baton-install.json").path),
           FileManager.default.fileExists(atPath: script.path) { return (script.path, "install") }
        return (res.appendingPathComponent("engine/packages/core/bin/cli-baton.js").path, "app")
    }

    /// What a program started from the Finder gets as PATH is only the system's folders, so an agent installed with
    /// Homebrew, npm or its own installer wouldn't be found. The PATH your login shell sets is asked for once
    /// (within 3 seconds), with the usual places added after it.
    static let path: String = {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        var parts: [String] = []
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        let p = Process()
        p.executableURL = URL(fileURLWithPath: shell)
        p.arguments = ["-l", "-c", "printf %s \"$PATH\""]
        let out = Pipe(); p.standardOutput = out; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
        if (try? p.run()) != nil {
            let deadline = Date().addingTimeInterval(3)
            while p.isRunning && Date() < deadline { usleep(20_000) }
            if p.isRunning { p.terminate() }
            else if let s = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) { parts += s.split(separator: ":").map(String.init) }
        }
        parts += ["\(home)/.local/bin", "\(home)/.cli-baton/bin", "\(home)/.npm-global/bin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        var seen = Set<String>()
        return parts.filter { !$0.isEmpty && seen.insert($0).inserted }.joined(separator: ":")
    }()

    func environment() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = Engine.path
        env["CLI_BATON_FROM_APP"] = "1"
        env["NO_COLOR"] = "1"
        return env
    }

    /// Starts the dashboard and waits (up to 90 seconds) for its address. False with `problem` set when it can't.
    func start(_ done: @escaping (Bool) -> Void) {
        guard FileManager.default.isExecutableFile(atPath: node) else { problem = "cli-baton's own Node isn't in the app (\(node))."; done(false); return }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [entry, "dashboard", "--port", "0"]
        p.environment = environment()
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
            lock.lock(); buffer += s; let text = buffer; lock.unlock()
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
            if !answered { self?.problem = "cli-baton's dashboard ended as it started (exit \(q.terminationStatus)). The log is in ~/Library/Logs/cli-baton." }
            finish(false)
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
        p.environment = environment()
        p.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
        p.terminationHandler = { q in Log.write("watcher ended (\(q.terminationStatus))") }
        do { try p.run(); watcher = p } catch { Log.write("the watcher couldn't start: \(error.localizedDescription)") }
    }

    func stop() {
        for p in [dashboard, watcher].compactMap({ $0 }) where p.isRunning { p.terminate() }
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
        AppDelegate.openExternal(action.request.url)
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Log.write("the page's process ended; loading it again")
        if let u = app?.engine?.page(panel: panel) { load(u) }
    }

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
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
                let outline = NSBezierPath(); outline.move(to: NSPoint(x: 4, y: 4)); outline.line(to: NSPoint(x: 11.5, y: 11.5))
                outline.lineWidth = 2.6; outline.lineCapStyle = .round
                outline.stroke()
                NSColor.clear.set()
            } else { baton.stroke() }
            let ring = NSBezierPath(ovalIn: NSRect(x: 11, y: 11, width: 5.5, height: 5.5))
            switch mood {
            case "needs", "offline": ring.fill()                                    // needs you
            case "working", "waiting": ring.lineWidth = 1.4; ring.stroke()          // at work, or waiting for a reset
            default: break
            }
            return true
        }
        img.isTemplate = true
        return img
    }
    static func words(_ mood: String) -> String {
        switch mood {
        case "needs": return "cli-baton needs you"
        case "working": return "cli-baton: an agent is working"
        case "waiting": return "cli-baton: waiting for a limit to reset"
        case "paused": return "cli-baton is paused"
        case "offline": return "cli-baton isn't answering"
        default: return "cli-baton"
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

    init(options: Options) { self.options = options }

    func applicationDidFinishLaunching(_ note: Notification) {
        Log.write("cli-baton app \(AppDelegate.version) starting on macOS \(ProcessInfo.processInfo.operatingSystemVersionString)")
        buildMenu()
        buildWindow()
        buildStatusItem()
        if options.tray { NSApp.setActivationPolicy(.accessory) } else { showWindow() }
        let e = Engine()
        engine = e
        e.start { [weak self] ok in
            guard let self = self else { return }
            self.timings["dashboard"] = Date().timeIntervalSince(self.started) * 1000
            if ok {
                e.startWatcher()
                if let u = e.page(panel: false) { self.page?.load(u) }
            } else {
                Log.write("couldn't start: \(e.problem ?? "?")")
                self.showProblem(e.problem ?? "cli-baton couldn't start.")
            }
        }
        if let out = options.smokeTest {
            DispatchQueue.main.asyncAfter(deadline: .now() + 120) { [weak self] in self?.smokeDone(out, ok: false, note: "no screen within 120 seconds") }
        }
    }

    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0" }

    func applicationWillTerminate(_ note: Notification) { engine?.stop() }

    // The window closes to the menu bar; the Dock icon shows only while the window does.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool { showWindow(); return true }

    // MARK: Window

    func buildWindow() {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 720), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "cli-baton"
        window.minSize = NSSize(width: 380, height: 480)
        window.collectionBehavior = [.fullScreenPrimary]
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.backgroundColor = NSColor(calibratedRed: 0.055, green: 0.07, blue: 0.13, alpha: 1)   // The night's sky, until the page draws
        // The title bar in the dark, as on Windows: a light one sat above the night sky (seen in the first pictures).
        window.appearance = NSAppearance(named: .darkAqua)
        window.setFrameAutosaveName("cli-baton main window")
        if !window.setFrameUsingName("cli-baton main window") { window.center() }
        let p = Page(app: self, panel: false)
        page = p
        let starting = NSTextField(labelWithString: "Starting…")
        starting.textColor = NSColor(calibratedWhite: 0.85, alpha: 1)
        starting.font = NSFont.systemFont(ofSize: 15)
        starting.translatesAutoresizingMaskIntoConstraints = false
        let box = NSView()
        box.addSubview(starting)
        p.view.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(p.view)
        NSLayoutConstraint.activate([
            starting.centerXAnchor.constraint(equalTo: box.centerXAnchor), starting.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            p.view.leadingAnchor.constraint(equalTo: box.leadingAnchor), p.view.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            p.view.topAnchor.constraint(equalTo: box.topAnchor), p.view.bottomAnchor.constraint(equalTo: box.bottomAnchor)
        ])
        window.contentView = box
    }

    func showWindow() {
        NSApp.setActivationPolicy(.regular)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        page?.send(["type": "refresh"])
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        sender.orderOut(nil)
        NSApp.setActivationPolicy(.accessory)
        return false
    }

    func showProblem(_ text: String) {
        let html = "<!doctype html><meta charset=utf-8><body style='margin:0;display:grid;place-items:center;height:100vh;background:#0e1221;color:#e8ecf6;font:15px -apple-system,sans-serif'><div style='max-width:32em;padding:24px'><h1 style='font-size:20px;font-weight:600'>cli-baton couldn't start</h1><p>\(AppDelegate.escape(text))</p><p>Quit cli-baton and open it again. If it stays like this, the log is in ~/Library/Logs/cli-baton.</p></div>"
        page?.view.loadHTMLString(html, baseURL: nil)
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

    @objc func openSettings() { showWindow(); page?.send(["type": "go", "page": "settings"]) }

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

    func togglePanel() {
        if let p = popover, p.isShown { p.performClose(nil); return }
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
        if let b = status.button { pop.show(relativeTo: b.bounds, of: b, preferredEdge: .minY) }
    }

    // MARK: What the page says

    func heard(_ type: String, _ m: [String: Any], from: Page) {
        switch type {
        case "ready":
            from.send(["type": "host", "version": AppDelegate.version, "autostart": false, "installed": false, "system": "mac"])
        case "state":
            let mood = m["mood"] as? String ?? "idle", headline = m["headline"] as? String ?? ""
            self.mood = mood
            status.button?.image = Icon.image(mood)
            let words = headline.isEmpty ? Icon.words(mood) : "cli-baton: \(headline)"
            status.button?.toolTip = words
            status.button?.setAccessibilityLabel(words)
            if timings["firstState"] == nil { timings["firstState"] = Date().timeIntervalSince(started) * 1000 }
            if let out = options.smokeTest, !from.panel { smokeDone(out, ok: true, note: mood, headline: headline) }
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

    // MARK: Links

    /// Only web pages: a pull request, the agents' download pages. Never a file or a program.
    static func openExternal(_ url: URL?) {
        guard let u = url, u.scheme == "https" else { return }
        NSWorkspace.shared.open(u)
    }

    // MARK: CI

    var smokeWritten = false
    func smokeDone(_ out: String, ok: Bool, note: String, headline: String = "") {
        if smokeWritten { return }
        smokeWritten = true
        let finish = { [weak self] (picture: Bool) in
            guard let self = self else { return }
            let report: [String: Any] = ["ok": ok, "mood": note, "headline": headline, "windowNumber": self.window.windowNumber,
                                         "cliBatonFrom": self.engine?.from ?? "", "timings": self.timings, "picture": picture,
                                         "scale": self.window.backingScaleFactor, "macOS": ProcessInfo.processInfo.operatingSystemVersionString]
            if let d = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) { try? d.write(to: URL(fileURLWithPath: out)) }
            // Time for CI to take its own picture of the whole window, title bar included.
            DispatchQueue.main.asyncAfter(deadline: .now() + (ok ? 4 : 0.5)) { NSApp.terminate(nil) }
        }
        guard ok, let view = page?.view else { finish(false); return }
        // The page has drawn its first state; give it a moment to lay out, then keep a picture of it.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
            view.takeSnapshot(with: nil) { image, _ in
                var saved = false
                if let img = image, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
                    saved = (try? png.write(to: URL(fileURLWithPath: out + ".png"))) != nil
                }
                finish(saved)
            }
        }
    }
}

// MARK: - Start

let options = Options.parse(CommandLine.arguments)
let app = NSApplication.shared
let delegate = AppDelegate(options: options)
app.delegate = delegate
app.run()
