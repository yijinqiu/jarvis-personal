import Foundation

/// The sole remote entry. Saved addresses never select a different server.
struct PrivateOrigin {
    // tools/configure.py replaces this plain hostname before building. Derive
    // all escaped patterns from it so no encoded deployment address is retained.
    static let configuredHost = "relay.example.com"
    static let relay = PrivateOrigin("https://\(configuredHost)/jarvis/")!
    let url: URL
    let host: String
    let port: Int
    let basePath: String

    init?(_ input: String) {
        let raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let pattern = "^https://" + NSRegularExpression.escapedPattern(for: Self.configuredHost) + "(?::443)?/jarvis/?$"
        guard Self.configuredHost.range(of: #"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]+$"#, options: .regularExpression) != nil,
              raw.utf8.count < 280, raw.utf8.allSatisfy({ $0 < 128 }),
              raw.lowercased().range(of: pattern, options: .regularExpression) != nil,
              let parts = URLComponents(string: raw), ["/jarvis", "/jarvis/"].contains(parts.percentEncodedPath) else { return nil }
        self.host = Self.configuredHost
        self.port = 443
        self.basePath = "/jarvis/"
        self.url = URL(string: "https://\(Self.configuredHost)/jarvis/")!
    }

    func accepts(_ target: URL?) -> Bool {
        guard let target, let parts = URLComponents(url: target, resolvingAgainstBaseURL: false),
              canonicalPath(parts.percentEncodedPath) else { return false }
        return target.scheme?.lowercased() == "https" && target.host?.lowercased() == host
            && (target.port ?? 443) == port && target.user == nil && target.password == nil
    }

    /// API/static endpoints use unescaped ASCII path segments. Disallow encoded
    /// separators, dot segments, duplicate slashes and hidden/noncanonical paths.
    /// User project paths are payload data, never interpolated into these URLs.
    private func canonicalPath(_ path: String) -> Bool {
        guard path.hasPrefix(basePath) else { return false }
        let suffix = String(path.dropFirst(basePath.count))
        if suffix.isEmpty { return true }
        var segments = suffix.split(separator: "/", omittingEmptySubsequences: false)
        if segments.last == "" { segments.removeLast() }
        return !segments.isEmpty && segments.allSatisfy {
            $0.range(of: #"^[A-Za-z0-9_-][A-Za-z0-9._~-]*$"#, options: .regularExpression) != nil
        }
    }

    /// WebKit can report the HTTPS default port as zero rather than 443.
    func acceptsSecurityOrigin(scheme: String, host: String, port: Int) -> Bool {
        return scheme == "https" && host.lowercased() == self.host
            && (port == 0 ? 443 : port) == self.port
    }

    /// Only explicitly named, locally configured shortcuts. No file input, URLs,
    /// callbacks, output targets or additional parameters cross this boundary.
    static func shortcutURL(_ url: URL) -> URL? {
        guard url.absoluteString.utf8.count <= 1024,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == "shortcuts", parts.host == "run-shortcut",
              parts.path.isEmpty, parts.port == nil, parts.fragment == nil,
              parts.user == nil, parts.password == nil,
              let items = parts.queryItems, items.count == 1, items[0].name == "name",
              let name = items[0].value, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              name.utf8.count <= 200, name.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        return url
    }

    /// Fixed app launch links only: no host, path, query, callback or payload.
    static func applicationURL(_ url: URL) -> URL? {
        if ["mihome://", "weixin://"].contains(url.absoluteString) { return url }
        return shortcutURL(url)
    }

    // The input grammar restricts this interpolation to ASCII DNS labels.
    var resourceRules: String {
        let server = host.replacingOccurrences(of: ".", with: "[.]") + "(:443)?"
        let segment = "[A-Za-z0-9_-][A-Za-z0-9._~-]*"
        let path = basePath + "(\(segment)/)*(\(segment))?([?][^#]*)?(#.*)?$"
        // Blob URLs have origin + UUID, never the page's /jarvis/ path. Permit
        // only local generated objects; accepts() still rejects blob navigation.
        // WebKit content rules support *, + and ?, not counted repetition.
        let uuid = [8, 4, 4, 4, 12].map { String(repeating: "[0-9a-f]", count: $0) }.joined(separator: "-")
        func rule(_ pattern: String, _ action: String) -> [String: Any] {
            ["trigger": ["url-filter": pattern, "url-filter-is-case-sensitive": true], "action": ["type": action]]
        }
        let rules = [rule(".*", "block"),
                     rule("^https://\(server)\(path)", "ignore-previous-rules"),
                     rule("^wss://\(server)\(path)", "ignore-previous-rules"),
                     rule("^blob:https://\(server)/\(uuid)$", "ignore-previous-rules")]
        return String(decoding: try! JSONSerialization.data(withJSONObject: rules), as: UTF8.self)
    }
}
