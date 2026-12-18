import AppKit
import Security
import Darwin

// The main application runs the web service. Launch Services starts the
// independent permission owner. Only this bridge knows both endpoints.
@MainActor final class RemoteBridge {
    private let output: FileHandle
    private var listener: Int32 = -1
    private var address: URL?
    private var trustedCore: SecRequirement?
    private var peer: Int32 = -1
    private var closed = false
    private let queue = DispatchQueue(label: "com.jarvis.bridge.read", qos: .userInitiated)

    init(output: FileHandle) {
        self.output = output
        signal(SIGPIPE, SIG_IGN)
    }

    func start() {
        do {
            let app = RemoteLink.Role.core
            trustedCore = try RemoteLink.installed(app)
            let nonce = UUID().uuidString
            let url = try RemoteLink.socketURL(nonce)
            listener = try RemoteLink.open(url, listening: true)
            address = url
            let options = NSWorkspace.OpenConfiguration()
            options.activates = false
            options.addsToRecentItems = false
            options.createsNewApplicationInstance = true
            options.arguments = ["--bridge-v1", nonce, String(getpid())]
            NSWorkspace.shared.openApplication(at: app.url, configuration: options) { [weak self] running, _ in
                DispatchQueue.main.async {
                    guard let self, !self.closed, self.listener >= 0 else { return }
                    guard let requirement = self.trustedCore, let running, !running.isTerminated, running.bundleIdentifier == app.identifier else {
                        self.failed(); return
                    }
                    self.acceptWhenReady(pid: running.processIdentifier, requirement: requirement)
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 18) { [weak self] in
                if let self, self.listener >= 0 { self.failed() }
            }
        } catch { failed() }
    }

    private func acceptWhenReady(pid: pid_t, requirement: SecRequirement) {
        guard listener >= 0, !closed else { return }
        _ = fcntl(listener, F_SETFL, O_NONBLOCK)
        let fd = Darwin.accept(listener, nil, nil)
        if fd < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { [weak self] in
                self?.acceptWhenReady(pid: pid, requirement: requirement)
            }
            return
        }
        closeListener()
        guard fd >= 0 else { failed(); return }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        _ = fcntl(fd, F_SETFL, 0)
        do {
            try RemoteLink.verify(fd, role: .core, pid: pid, requirement: requirement)
            try RemoteLink.beginSession(fd)
        } catch { close(fd); failed(); return }
        peer = fd
        // Forward complete packets only. If the helper exits mid-frame, the
        // offline status can still be decoded and the rest of the app stays up.
        queue.async { [weak self, output] in
            defer {
                DispatchQueue.main.async { self?.failed() }
            }
            let source = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
            do {
                while true {
                    let header = try Self.readExactly(4, from: source)
                    let length = header.reduce(0) { ($0 << 8) | Int($1) }
                    guard (1...16*1024*1024).contains(length) else { break }
                    let body = try Self.readExactly(length, from: source)
                    try output.write(contentsOf: header)
                    try output.write(contentsOf: body)
                }
            } catch { return }
        }
    }

    nonisolated private static func readExactly(_ length: Int, from source: FileHandle) throws -> Data {
        var data = Data()
        while data.count < length {
            guard let next = try source.read(upToCount: length - data.count), !next.isEmpty else {
                throw RemoteLink.Failure.frame
            }
            data.append(next)
        }
        return data
    }

    func command(_ line: String) {
        guard !closed, peer >= 0 else { return }
        let bytes = Data((line + "\n").utf8)
        let n = bytes.withUnsafeBytes { send(peer, $0.baseAddress, $0.count, MSG_DONTWAIT) }
        // A short write must never join two commands or leave a key held.
        if n != bytes.count { shutdown(peer, SHUT_RDWR) }
    }

    private func closeListener() {
        if listener >= 0 { close(listener); listener = -1 }
        if let address { unlink(address.path); self.address = nil }
    }
    func stop() {
        closed = true
        closeListener()
        if peer >= 0 {
            let fd = peer
            peer = -1
            shutdown(fd, SHUT_RDWR)
            queue.async { close(fd) }
        }
    }
    private func failed() {
        guard !closed else { return }
        stop()
        let offline = Data(#"{"type":"ready","available":false,"displays":[],"permissionOwner":"贾维斯远控"}"#.utf8)
        var size = UInt32(offline.count + 1).bigEndian
        var packet = withUnsafeBytes(of: &size) { Data($0) }
        packet.append(0); packet.append(offline)
        try? output.write(contentsOf: packet)
    }
}
