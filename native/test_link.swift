import Foundation
import Darwin

// Non-GUI fixture. Both endpoints are test bundles. Neither contains the
// capture/input implementation, and this binary never requests OS permissions.
@main struct LinkProbe {
    static func main() throws {
        let args = CommandLine.arguments
        if args.count == 4 {
            let fd = try RemoteLink.connect(nonce: args[2], parent: pid_t(args[3])!)
            var byte: UInt8 = 0
            guard read(fd, &byte, 1) == 1, byte == 7 else { exit(2) }
            close(fd)
            return
        }
        let nonce = UUID().uuidString
        let path = try RemoteLink.socketURL(nonce)
        let listener = try RemoteLink.open(path, listening: true)
        defer { close(listener); unlink(path.path) }
        let req = try RemoteLink.installed(.core)
        let child = Process()
        child.executableURL = RemoteLink.Role.core.url.appendingPathComponent("Contents/MacOS/JarvisRemote")
        child.arguments = [args[1],nonce,String(getpid())]
        try child.run()
        var event = pollfd(fd: listener, events: Int16(POLLIN), revents: 0)
        guard poll(&event, 1, 5000) > 0 else { throw RemoteLink.Failure.socket }
        let fd = accept(listener, nil, nil)
        defer { close(fd) }
        do {
            try RemoteLink.verify(fd, role: .core, pid: getpid(), requirement: req)
            fatalError("accepted an unrelated PID")
        } catch RemoteLink.Failure.identity {}
        do {
            try RemoteLink.verify(fd, role: .window, pid: child.processIdentifier, requirement: req)
            fatalError("accepted the wrong role")
        } catch RemoteLink.Failure.identity {}
        try RemoteLink.verify(fd, role: .core, pid: child.processIdentifier, requirement: req)
        try RemoteLink.beginSession(fd)
        var byte: UInt8 = 7
        guard write(fd, &byte, 1) == 1 else { throw RemoteLink.Failure.socket }
        child.waitUntilExit()
        guard child.terminationStatus == 0 else { throw RemoteLink.Failure.identity }
        print("PASS: two signed fixture processes, mutual peer verification, wrong PID and wrong role rejected")
    }
}
