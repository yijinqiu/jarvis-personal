import Foundation

@main
struct VoiceNativeOriginTests {
    static func main() {
        let host = PrivateOrigin.configuredHost
        var checks = 0
        func check(_ condition: Bool, _ label: String) { precondition(condition, label); checks += 1 }
        func accepted(_ input: String) -> Bool {
            guard let url = URL(string: input) else { return false }
            return PrivateOrigin.applicationURL(url) != nil
        }
        for input in ["mihome://", "weixin://", "shortcuts://run-shortcut?name=Jarvis", "shortcuts://run-shortcut?name=%E8%B4%BE%E7%BB%B4%E6%96%AF"] {
            check(accepted(input), "Fixed app/shortcut URL should be allowed")
        }
        for input in [
            "mihome:///", "mihome://device", "mihome://?device=1", "mihome://#fragment", "mihome://user@device",
            "mihome://?url=https%3A%2F%2Fexample.com", "weixin:///", "weixin://dl/chat", "weixin://?name=test", "weixin://#fragment",
            "shortcuts://run-shortcut?name=", "shortcuts://run-shortcut?name=%20",
            "shortcuts://run-shortcut?name=Jarvis&input=text&text=secret", "shortcuts://run-shortcut?name=one&name=two",
            "shortcuts://run-shortcut?name=Jarvis#fragment", "shortcuts://user@run-shortcut?name=Jarvis",
            "shortcuts://run-shortcut:8443?name=Jarvis", "shortcuts://run-shortcut/path?name=Jarvis",
            "shortcuts://run-shortcut?name=%0A", "shortcuts://other?name=Jarvis", "shortcuts://run-shortcut?name=Jarvis&x-callback-url=evil",
            "javascript:alert(1)", "file:///private/tmp/a", "http://example.com", "https://\(host)/jarvis/",
        ] { check(!accepted(input), "Unexpected custom application URL: \(input)") }
        let root = PrivateOrigin("https://\(host)/jarvis")!
        check(root.url.absoluteString == "https://\(host)/jarvis/", "Normalize root before loading")
        check(root.accepts(URL(string: "https://\(host)/jarvis/")), "Trusted page")
        check(root.accepts(URL(string: "https://\(host)/jarvis/api/file")), "In-scope endpoint")
        for input in ["https://\(host)/", "https://\(host)/other", "https://\(host)/jarvis-evil/",
                      "https://\(host)/jarvis/../other", "https://\(host)/jarvis/%2e%2e/other",
                      "https://\(host)/jarvis//api", "https://jarvis.\(host)/", "https://\(host)/jarvis%2Fapi"] {
            check(!root.accepts(URL(string: input)), "Bridge cannot accept out-of-root or noncanonical page")
        }
        print("Native app links and /jarvis/ bridge: \(checks) checks passed")
    }
}
