// Both apps connect only to the other installed app. No TCP listener, shared
// password, persistent command endpoint, or inherited stdin in the privileged app.
import Foundation
import Darwin
import Security

enum RemoteLink {
    enum Failure: Error { case path, socket, identity, version, frame }
    enum Role {
        case window, core
        var name: String { self == .window ? "贾维斯" : "贾维斯远控" }
        var identifier: String { self == .window ? "com.jarvis.personal.mac" : "com.jarvis.personal.remote" }
        var executable: String { self == .window ? "Jarvis" : "JarvisRemote" }
        var url: URL {
            applications.appendingPathComponent(name + ".app", isDirectory: true)
        }
    }

    #if LINK_TEST
    static let applications = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    #else
    static let applications = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true)
    #endif

    static func canonical(_ url: URL) -> String {
        url.standardizedFileURL.resolvingSymlinksInPath().path
    }

    // Compare the running guest with the actual, signed installation. Neither
    // a matching display name nor a caller-supplied PID is sufficient.
    static func installed(_ role: Role) throws -> SecRequirement {
        let url = role.url
        let executable = url.appendingPathComponent("Contents/MacOS/" + role.executable)
        guard canonical(executable) == executable.path, canonical(url) == url.path,
              let bundle = Bundle(url: url), bundle.bundleIdentifier == role.identifier,
              bundle.executableURL?.path == executable.path,
              (bundle.object(forInfoDictionaryKey: "JarvisRemoteProtocol") as? Int) == 1
        else { throw Failure.version }
        var code: SecStaticCode?
        var req: SecRequirement?
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, [], nil) == errSecSuccess,
              SecCodeCopyDesignatedRequirement(code, [], &req) == errSecSuccess, let req
        else { throw Failure.identity }
        return req
    }

    static func verify(_ fd: Int32, role: Role, pid: pid_t, requirement: SecRequirement) throws {
        var uid: uid_t = 0, gid: gid_t = 0, actual: pid_t = 0
        var size = socklen_t(MemoryLayout.size(ofValue: actual))
        guard pid > 1, getpeereid(fd, &uid, &gid) == 0, uid == geteuid(),
              getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &actual, &size) == 0, actual == pid
        else { throw Failure.identity }
        var token = audit_token_t()
        size = socklen_t(MemoryLayout.size(ofValue: token))
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0,
              size == MemoryLayout.size(ofValue: token) else { throw Failure.identity }
        let attributes = [kSecGuestAttributeAudit as String: withUnsafeBytes(of: &token) { Data($0) }]
        var guest: SecCode?
        var running: SecStaticCode?
        var info: CFDictionary?
        guard SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, [], &guest) == errSecSuccess, let guest,
              SecCodeCheckValidity(guest, [], requirement) == errSecSuccess,
              SecCodeCopyStaticCode(guest, [], &running) == errSecSuccess, let running,
              SecCodeCopySigningInformation(running, [], &info) == errSecSuccess,
              let details = info as? [String: Any],
              details[kSecCodeInfoIdentifier as String] as? String == role.identifier,
              let path = details[kSecCodeInfoMainExecutable as String] as? URL,
              canonical(path) == role.url.appendingPathComponent("Contents/MacOS/" + role.executable).path
        else { throw Failure.identity }
    }

    static func socketURL(_ nonce: String) throws -> URL {
        guard UUID(uuidString: nonce)?.uuidString == nonce else { throw Failure.path }
        #if LINK_TEST
        let directory = applications
        #else
        let directory = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/JarvisControl", isDirectory: true)
        #endif
        var s = stat()
        guard lstat(directory.path, &s) == 0, s.st_uid == getuid(),
              s.st_mode & S_IFMT == S_IFDIR, s.st_mode & 0o077 == 0 else { throw Failure.path }
        return directory.appendingPathComponent("r-" + nonce.replacingOccurrences(of: "-", with: ""))
    }

    static func open(_ url: URL, listening: Bool) throws -> Int32 {
        var addr = sockaddr_un()
        let path = url.path.utf8CString
        guard path.count <= MemoryLayout.size(ofValue: addr.sun_path) else { throw Failure.path }
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: path.map { UInt8(bitPattern: $0) }) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { perror("socket"); throw Failure.socket }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        let result = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                let n = socklen_t(MemoryLayout<sockaddr_un>.size)
                return listening ? Darwin.bind(fd, $0, n) : Darwin.connect(fd, $0, n)
            }
        }
        guard result == 0 else { perror("open local socket"); close(fd); throw Failure.socket }
        if listening && (chmod(url.path, 0o600) != 0 || listen(fd, 1) != 0) {
            close(fd); unlink(url.path); throw Failure.socket
        }
        return fd
    }

    // The parent sends a protocol marker only after accepting the expected
    // process. Acknowledgement cannot block the Launch Services startup callback.
    static func beginSession(_ fd: Int32) throws {
        var marker: UInt8 = 1
        guard send(fd, &marker, 1, MSG_DONTWAIT) == 1 else { throw Failure.socket }
    }

    static func connect(nonce: String, parent: pid_t) throws -> Int32 {
        let requirement = try installed(.window)
        let fd = try open(socketURL(nonce), listening: false)
        do {
            var event = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            var marker: UInt8 = 0
            guard poll(&event, 1, 15000) > 0, read(fd, &marker, 1) == 1, marker == 1
            else { throw Failure.frame }
            try verify(fd, role: .window, pid: parent, requirement: requirement)
            return fd
        } catch { close(fd); throw error }
    }
}
