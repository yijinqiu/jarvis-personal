import AppKit
import Darwin

// This helper never captures a screen or sends input. Android owns its native
// window. The only child commands control this user's fixed Android 16 AVD.
private enum PhoneCommand: String {
    case ensure, reveal, stop

    func run() -> String? {
        guard let script = Bundle.main.url(forResource: "phone", withExtension: "sh") else { return nil }
        let command = Process(), pipe = Pipe()
        command.executableURL = URL(fileURLWithPath: "/bin/bash")
        command.arguments = [script.path, rawValue, "--require-16"]
        command.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                               "HOME": NSHomeDirectory(), "TMPDIR": NSTemporaryDirectory(), "LANG": "en_US.UTF-8"]
        command.currentDirectoryURL = URL(fileURLWithPath: "/")
        command.standardOutput = pipe
        command.standardError = FileHandle.nullDevice
        command.standardInput = FileHandle.nullDevice
        do { try command.run() } catch { return nil }
        DispatchQueue.global().asyncAfter(deadline: .now() + 18) {
            if command.isRunning { command.terminate() }
        }
        command.waitUntilExit()
        guard command.terminationStatus == 0 else { return nil }
        let data = pipe.fileHandleForReading.readData(ofLength: 256)
        return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

@main @MainActor
final class PhoneApp: NSObject, NSApplicationDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let state = NSMenuItem(title: "正在启动…", action: nil, keyEquivalent: "")
    private let show = NSMenuItem(title: "打开安卓窗口", action: #selector(openPhone), keyEquivalent: "")
    private let hide = NSMenuItem(title: "隐藏窗口，继续运行", action: #selector(hidePhone), keyEquivalent: "")
    private let stop = NSMenuItem(title: "关机并暂停常驻…", action: #selector(shutDown), keyEquivalent: "")
    private let marker = NSHomeDirectory() + "/.android/avd/JarvisPhone16.avd/.jarvis-paused"
    private let executable = NSHomeDirectory() + "/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64"
    private var emulator: NSRunningApplication?
    private var busy = false
    private var requested = Date.distantPast
    private var nextAttempt = Date.distantPast
    private var lastStart = Date.distantPast
    private var backoff: TimeInterval = 3
    private var paused: Bool { FileManager.default.fileExists(atPath: marker) }
    private var wantsWindow: Bool { requested > Date() }

    static func main() {
        let app = NSApplication.shared
        let controller = PhoneApp()
        app.setActivationPolicy(.accessory)
        app.delegate = controller
        withExtendedLifetime(controller) { app.run() }
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        guard Bundle.main.bundleURL.standardizedFileURL.resolvingSymlinksInPath().path ==
                NSHomeDirectory() + "/Applications/贾维斯安卓.app" else { NSApp.terminate(nil); return }
        let menu = NSMenu()
        menu.autoenablesItems = false
        let title = NSMenuItem(title: "贾维斯安卓 · Android 16", action: nil, keyEquivalent: "")
        title.isEnabled = false
        state.isEnabled = false
        for action in [show, hide, stop] { action.target = self }
        menu.items = [title, state, .separator(), show, hide, .separator(), stop]
        item.button?.image = NSImage(systemSymbolName: "iphone", accessibilityDescription: "贾维斯安卓")
        item.button?.toolTip = "贾维斯安卓"
        item.menu = menu
        if !CommandLine.arguments.contains("--background") { openPhone() }
        else { update() }
        // While healthy only check the local process handle. No ADB polling,
        // screen capture, network listener or VM restarts on app updates.
        let timer = Timer(timeInterval: 2, target: self, selector: #selector(update), userInfo: nil, repeats: true)
        timer.tolerance = 0.4
        RunLoop.main.add(timer, forMode: .common)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openPhone()
        return false
    }

    private func display(_ text: String) {
        state.title = text
        show.isEnabled = !busy
        hide.isEnabled = emulator?.isHidden == false && !busy
        stop.isEnabled = !busy && !paused
    }

    @objc private func openPhone() {
        requested = Date().addingTimeInterval(16)
        nextAttempt = .distantPast
        update()
    }

    @objc private func hidePhone() {
        requested = .distantPast
        _ = emulator?.hide()
    }

    @objc private func shutDown() {
        let alert = NSAlert()
        alert.messageText = "关闭安卓手机并暂停常驻？"
        alert.informativeText = "请先保存正在编辑的内容。应用和登录信息将保留。下次登录 Mac 时仍会保持关机，直到你再次启动安卓。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "关机")
        NSApp.activate()
        guard alert.runModal() == .alertSecondButtonReturn, !busy else { return }
        requested = .distantPast
        execute(.stop)
    }

    @objc private func update() {
        guard !busy else { return }
        if let app = emulator {
            if !app.isTerminated {
                if wantsWindow {
                    requested = .distantPast
                    _ = app.unhide()
                    _ = app.activate(options: [.activateAllWindows])
                }
                display("正在本机运行")
                return
            }
            emulator = nil
            if Date().timeIntervalSince(lastStart) > 90 { backoff = 3 }
            if !wantsWindow && !paused { retry(); return }
        }
        if !wantsWindow && paused {
            nextAttempt = .distantPast
            display("已关机 · 常驻已暂停")
            return
        }
        if Date() >= nextAttempt { execute(wantsWindow ? .reveal : .ensure) }
    }

    private func retry() {
        busy = false
        nextAttempt = Date().addingTimeInterval(backoff)
        display("暂未连接 · \(Int(backoff)) 秒后重试")
        backoff = min(backoff * 2, 120)
    }

    private func execute(_ action: PhoneCommand) {
        busy = true
        display(action == .stop ? "正在关机…" : "正在连接本机安卓…")
        DispatchQueue.global(qos: .userInitiated).async {
            let output = action.run()
            DispatchQueue.main.async { [self] in
                busy = false
                guard let output else {
                    if action == .stop { display("暂时无法关机，请稍后再试") }
                    else { retry() }
                    return
                }
                if action == .stop || output == "paused" {
                    emulator = nil
                    display("已关机 · 常驻已暂停")
                    return
                }
                let fields = output.split(separator: " ")
                guard fields.count == 2, ["started", "running"].contains(fields[0]),
                      let pid = pid_t(fields[1]), pid > 1 else { retry(); return }
                lastStart = Date()
                busy = true
                attach(pid, hideAtLaunch: fields[0] == "started", remaining: 60)
            }
        }
    }

    // The SDK replaces its launcher with QEMU. Never activate another app
    // if a pid was reused, a different AVD is running, or the SDK is headless.
    private func attach(_ pid: pid_t, hideAtLaunch: Bool, remaining: Int) {
        if let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
           app.executableURL?.standardizedFileURL.resolvingSymlinksInPath().path == executable,
           app.isFinishedLaunching {
            emulator = app
            busy = false
            if hideAtLaunch && !wantsWindow { _ = app.hide() }
            update()
        } else if remaining > 0 && kill(pid, 0) == 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [self] in
                attach(pid, hideAtLaunch: hideAtLaunch, remaining: remaining - 1)
            }
        } else {
            retry()
        }
    }
}
