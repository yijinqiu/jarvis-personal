import Foundation

@main
struct OriginTests {
    static func main() throws {
        var checks = 0
        func check(_ condition: Bool, _ label: String) {
            precondition(condition, label); checks += 1
        }
        let host = PrivateOrigin.configuredHost
        let publicOrigin = PrivateOrigin("https://\(host)/jarvis/")!
        check(PrivateOrigin.relay.url.absoluteString == "https://\(host)/jarvis/", "App always uses the fixed relay")
        for input in ["https://\(host)/jarvis", "https://\(host)/jarvis/", "https://\(host):443/jarvis/", " HTTPS://\(host.uppercased())/jarvis \n"] {
            check(PrivateOrigin(input)?.url.absoluteString == "https://\(host)/jarvis/", "public root normalization")
        }
        for input in [
            "https://jarvis.\(host)/", "https://\(host)/", "https://\(host)/JARVIS/",
            "http://\(host)/jarvis/", "https://\(host):8443/jarvis/", "https://\(host):444/jarvis/",
            "https://\(host):0443/jarvis/", "https://\(host).evil.test/jarvis/", "https://www.\(host)/jarvis/",
            "https://other.\(host)/jarvis/", "https://\(host)./jarvis/", "https://\(host)//jarvis/",
            "https://\(host)/jarvis//", "https://\(host)/jarvis/index.html", "https://\(host)/jarvis/?code=12345678",
            "https://\(host)/jarvis/#host=secret", "https://user@\(host)/jarvis/", "https://user:password@\(host)/jarvis/",
            "https://" + host.replacingOccurrences(of: ".", with: "%2E") + "/jarvis/", "https://\(host)/jarvis/../", "https://\(host)/jarvis%2f",
            "https://mac-mini.example.ts.net:8443/", "https://\(host)/jarvis/\n--app=evil",
        ] { check(PrivateOrigin(input) == nil, "reject configured origin: \(input)") }
        for input in ["https://\(host)/jarvis/", "https://\(host)/jarvis/api/me", "https://\(host):443/jarvis/assets/pixel.woff2?v=1#main"] {
            check(publicOrigin.accepts(URL(string: input)), "canonical root-scoped navigation")
        }
        let invalidPaths = ["/", "/jarvis", "/jarvis-other/", "/Jarvis/", "/other", "/jarvis//api", "/jarvis/./api", "/jarvis/../api",
                            "/jarvis/api/../me", "/jarvis/.hidden", "/jarvis/%2e%2e/api", "/jarvis/%252e%252e/api",
                            "/jarvis/%2fapi", "/jarvis/%5capi", "/jarvis/api%2fme", "/jarvis\\api", "/jarvis/%61pi", "/%6aarvis/api"]
        for path in invalidPaths { check(!publicOrigin.accepts(URL(string: "https://\(host)" + path)), "reject noncanonical navigation: \(path)") }
        for input in ["https://\(host):8443/jarvis/", "http://\(host)/jarvis/", "https://other.\(host)/jarvis/", "https://user@\(host)/jarvis/", "https://mac-mini.example.ts.net:8443/"] {
            check(!publicOrigin.accepts(URL(string: input)), "navigation isolation")
        }
        for port in [0, 443] { check(publicOrigin.acceptsSecurityOrigin(scheme: "https", host: "\(host)", port: port), "default security-origin port") }
        check(!publicOrigin.acceptsSecurityOrigin(scheme: "https", host: "\(host)", port: 8443), "wrong bridge port")
        check(!publicOrigin.acceptsSecurityOrigin(scheme: "http", host: "\(host)", port: 443), "insecure bridge")
        check(!publicOrigin.acceptsSecurityOrigin(scheme: "https", host: "jarvis.\(host)", port: 443), "old host bridge")
        check(!publicOrigin.acceptsSecurityOrigin(scheme: "https", host: "mac-mini.example.ts.net", port: 8443), "retired hosts cannot use the bridge")

        func resourceAllowed(_ origin: PrivateOrigin, _ url: String) throws -> Bool {
            let rules = try JSONSerialization.jsonObject(with: Data(origin.resourceRules.utf8)) as! [[String: Any]]
            var allow = false
            for rule in rules {
                let trigger = rule["trigger"] as! [String: Any]
                check(trigger["url-filter-is-case-sensitive"] as? Bool == true, "case-sensitive resource paths")
                let pattern = trigger["url-filter"] as! String
                if url.range(of: pattern, options: .regularExpression) != nil {
                    allow = (rule["action"] as! [String: Any])["type"] as! String == "ignore-previous-rules"
                }
            }
            return allow
        }
        let blob = "blob:https://\(host)/00000000-0000-4000-8000-000000000001"
        for input in ["https://\(host)/jarvis/", "https://\(host)/jarvis/voice.js", "https://\(host):443/jarvis/api/me",
                      "https://\(host)/jarvis/assets/icon.png?v=2", "wss://\(host)/jarvis/socket", "wss://\(host):443/jarvis/socket", blob] {
            check(try resourceAllowed(publicOrigin, input), "public resource allowlist: \(input)")
        }
        for path in invalidPaths { check(try !resourceAllowed(publicOrigin, "https://\(host)" + path), "reject resource path: \(path)") }
        for input in ["https://jarvis.\(host)/voice.js", "https://\(host).evil.test/jarvis/", "https://\(host):8443/jarvis/",
                      "wss://\(host)/socket", "wss://other.\(host)/jarvis/socket", "http://\(host)/jarvis/",
                      "https://user@\(host)/jarvis/", "blob:https://\(host)/arbitrary", "blob:https://\(host)/jarvis/voice.js", "https://mac-mini.example.ts.net:8443/"] {
            check(try !resourceAllowed(publicOrigin, input), "resource boundary: \(input)")
        }
        check(!publicOrigin.accepts(URL(string: blob)), "local blobs cannot navigate or become trusted bridge pages")
        print("Apple /jarvis/ boundary: \(checks) checks passed")
    }
}
