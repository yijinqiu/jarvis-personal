import AppKit
import Darwin

// Launch Services completes launch before the connection handshake. Never
// accept commands on stdin or start capturing on launch.
@main @MainActor
final class RemoteApp: NSObject, NSApplicationDelegate {
    private var host: Host?
    static func main() {
        let app = NSApplication.shared
        let controller = RemoteApp()
        app.delegate = controller
        app.setActivationPolicy(.accessory)
        withExtendedLifetime(controller) { app.run() }
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = CommandLine.arguments
        guard args.count == 4, args[1] == "--bridge-v1", let pid = pid_t(args[3]),
              RemoteLink.canonical(Bundle.main.bundleURL) == RemoteLink.Role.core.url.path
        else { NSApp.terminate(nil); return }
        DispatchQueue.global(qos: .userInitiated).async {
            let session = try? RemoteLink.connect(nonce: args[2], parent: pid)
            DispatchQueue.main.async { [self] in
                guard let session else { NSApp.terminate(nil); return }
                let active = Host(session: session)
                host = active
                active.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
            }
        }
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        host?.applicationShouldTerminate(sender) ?? .terminateNow
    }
}
