import Foundation
import CryptoKit

/// Runs without a watch SDK, network or Keychain. Emit a disposable public
/// key and signature for the Node verifier when invoked with --proof.
@main
struct WatchTests {
    static func main() throws {
        let key = P256.Signing.PrivateKey()
        let pairing = Pairing(key: key, code: "00123456", secret: "test", expires: .now)
        let jwk = Pairing.publicKey(for: key)
        precondition(jwk.count == 4 && jwk["x"]?.count == 43 && jwk["y"]?.count == 43)
        let proof = try Pairing.signature(key: key, id: "watch-test", nonce: "challenge-test")
        precondition(proof.count == 86)
        if CommandLine.arguments.contains("--proof") {
            let data = try JSONSerialization.data(withJSONObject: [
                "key":jwk, "signature":proof, "fingerprint":pairing.fingerprint
            ])
            print(String(decoding: data, as: UTF8.self))
            return
        }
        func status(_ json: String) throws -> WatchStatus {
            try JSONDecoder().decode(WatchStatus.self, from: Data(json.utf8))
        }
        let idle = try status(#"{"active":0,"latest":null,"registered":false,"paused":false,"configured":false}"#)
        precondition(idle.summary.contains("目前没有") && idle.latest == nil)
        let unavailable = try status(#"{"active":null,"registered":false,"paused":false,"configured":false}"#)
        precondition(unavailable.summary.contains("查不到"))
        let running = try status(#"{"active":2,"latest":{"at":1800000000123,"status":"failed"},"registered":true,"paused":false,"configured":true}"#)
        precondition(running.summary.contains("2 项") && running.summary.contains("未完成"))
        precondition(running.latest?.date == Date(timeIntervalSince1970: 1_800_000_000.123))
        let settings = try status(#"{"registered":true,"paused":true,"configured":true}"#)
        precondition(settings.registered && settings.paused && settings.active == nil)
        let bad = try? status(#"{"active":0,"latest":{"at":1,"status":"cancelled"},"registered":false,"paused":false,"configured":false}"#)
        precondition(bad == nil)
        print("Watch status, notification settings and P-256 proof passed")
    }
}
