import Foundation
import CryptoKit
import Security

struct WatchStatus: Decodable {
    struct Result: Decodable, Equatable {
        enum Outcome: String, Decodable { case completed, failed }
        let status: Outcome
        let at: Int64
        var date: Date { Date(timeIntervalSince1970: Double(at) / 1000) }
        var label: String { status == .completed ? "已完成" : "未完成" }
    }
    let active: Int?
    let latest: Result?
    let configured: Bool
    let registered: Bool
    let paused: Bool

    var summary: String {
        guard let active else { return "暂时查不到运行数量，请稍后再试。" }
        let current = active > 0 ? "有 \(active) 项任务在运行。" : "目前没有运行中的任务。"
        guard let latest else { return current }
        return current + "最近一项任务\(latest.label)，时间是\(latest.date.formatted(date: .omitted, time: .shortened))。"
    }
}

enum WatchError: LocalizedError {
    case missing, denied, expired, update, locked, settings, offline, busy, unauthorized
    var errorDescription: String? {
        switch self {
        case .missing: return "请先在手表打开贾维斯，配对 Mac。"
        case .denied: return "授权被拒绝，请重新申请。"
        case .expired: return "配对码已过期，请重新申请。"
        case .update: return "请更新 Mac 上的贾维斯，再配对手表。"
        case .locked: return "请解锁手表后重试。"
        case .settings: return "请检查 Mac 推送配置和手表授权，先在表上开启提醒。"
        case .offline: return "暂时无法连接，请检查网络和家里的 Mac。"
        case .busy: return "请求过多，请稍后重试。"
        case .unauthorized: return "授权失效，请重新配对。"
        }
    }
}

private extension Data {
    var urlEncoded: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

struct Pairing {
    let key: P256.Signing.PrivateKey
    let code: String
    let secret: String
    let expires: Date
    var fingerprint: String {
        let bytes = Array(SHA256.hash(data: key.publicKey.derRepresentation).prefix(6))
        return stride(from: 0, to: 6, by: 2).map { String(format: "%02X%02X", bytes[$0], bytes[$0+1]) }
            .joined(separator: " ")
    }
    static func publicKey(for key: P256.Signing.PrivateKey) -> [String:String] {
        let point = key.publicKey.x963Representation.dropFirst()
        return ["kty":"EC", "crv":"P-256", "x":point.prefix(32).urlEncoded, "y":point.suffix(32).urlEncoded]
    }
    static func signature(key: P256.Signing.PrivateKey, id: String, nonce: String) throws -> String {
        let data = Data("jarvis-v1:\(id):\(nonce)".utf8)
        return try key.signature(for: data).rawRepresentation.urlEncoded
    }
}

private struct WatchIdentity: Codable {
    let id: String
    let key: Data
    static var query: [String:Any] {
        [kSecClass as String:kSecClassGenericPassword, kSecAttrService as String:"Jarvis Watch",
         kSecAttrAccount as String:PrivateOrigin.relay.url.absoluteString]
    }
    static func load() throws -> Self? {
        var q = query
        q[kSecReturnData as String] = true
        var value: CFTypeRef?
        let result = SecItemCopyMatching(q as CFDictionary, &value)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let data = value as? Data else { throw WatchError.locked }
        return try JSONDecoder().decode(Self.self, from: data)
    }
    func store() throws {
        var q = Self.query
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        q[kSecValueData as String] = try JSONEncoder().encode(self)
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else { throw WatchError.locked }
    }
}

// Never follow a relay redirect with an approval secret or a bearer token.
private final class FixedEndpoint: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
}

@MainActor
final class WatchClient {
    static let shared = WatchClient()
    private let session = URLSession(configuration: .ephemeral, delegate: FixedEndpoint(), delegateQueue: nil)
    private var bearer: String?
    private var login: Task<String, Error>?
    var paired: Bool { get throws { try WatchIdentity.load() != nil } }

    private func post<T: Decodable>(_ route: String, _ body: [String:Any], token: String? = nil) async throws -> T {
        let origin = PrivateOrigin.relay
        let url = origin.url.appendingPathComponent("api").appendingPathComponent(route)
        guard origin.accepts(url) else { throw WatchError.offline }
        var request = URLRequest(url: url, timeoutInterval: 12)
        request.httpMethod = "POST"
        request.setValue("https://" + origin.host, forHTTPHeaderField: "Origin")
        request.setValue("1", forHTTPHeaderField: "X-Jarvis")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.url == url else { throw WatchError.offline }
        switch http.statusCode {
        case 200: return try JSONDecoder().decode(T.self, from: data)
        case 401: throw WatchError.unauthorized
        case 404 where route == "wait-access": throw WatchError.expired
        case 409 where route == "answer": throw WatchError.settings
        case 429: throw WatchError.busy
        default: throw WatchError.offline
        }
    }

    func requestPairing() async throws -> Pairing {
        struct Invitation: Decodable { let code, secret: String; let scope: String?; let expires: Int64 }
        let key = P256.Signing.PrivateKey()
        let response: Invitation = try await post("request-access", ["name":"Apple Watch", "scope":"watch",
                                                                     "key":Pairing.publicKey(for: key)])
        // Old hosts would silently grant a full controller. Never display that code.
        guard response.scope == "watch", response.code.count == 8 else { throw WatchError.update }
        return Pairing(key: key, code: response.code, secret: response.secret,
                       expires: Date(timeIntervalSince1970: Double(response.expires) / 1000))
    }

    func collect(_ invitation: Pairing) async throws -> Bool {
        struct Reply: Decodable { let status: String; let id, scope: String? }
        let result: Reply = try await post("wait-access", ["secret":invitation.secret])
        if result.status == "pending" { return false }
        guard result.status == "approved", let id = result.id, result.scope == "watch" else { throw WatchError.denied }
        try WatchIdentity(id: id, key: invitation.key.rawRepresentation).store()
        return true
    }

    private func authenticate() async throws -> String {
        if let bearer { return bearer }
        if let login { return try await login.value }
        // The server keeps just one challenge per device. Share the login
        // between a foreground refresh, APNs registration and Siri.
        let task = Task<String, Error> {
            struct Challenge: Decodable { let nonce: String }
            struct Login: Decodable { let token: String }
            guard let device = try WatchIdentity.load() else { throw WatchError.missing }
            let challenge: Challenge
            do {
                challenge = try await post("challenge", ["id":device.id])
            } catch WatchError.unauthorized {
                // Only a denied fresh challenge means the identity was revoked.
                SecItemDelete(WatchIdentity.query as CFDictionary)
                throw WatchError.missing
            }
            let key = try P256.Signing.PrivateKey(rawRepresentation: device.key)
            let signature = try Pairing.signature(key: key, id: device.id, nonce: challenge.nonce)
            let response: Login = try await post("login", ["id":device.id, "signature":signature])
            return response.token
        }
        login = task
        defer { login = nil }
        let token = try await task.value
        bearer = token
        return token
    }

    enum Action: String { case status, register, pause, resume, unregister }
    func perform(_ action: Action, deviceToken: Data? = nil) async throws -> WatchStatus {
        var input = ["mode":"watch", "op":action.rawValue]
        if let deviceToken { input["token"] = deviceToken.map { String(format: "%02x", $0) }.joined() }
        let token = try await authenticate()
        do { return try await post("answer", input, token: token) }
        catch WatchError.unauthorized {
            if bearer == token { bearer = nil }
            let fresh = try await authenticate()
            return try await post("answer", input, token: fresh)
        }
    }
}
