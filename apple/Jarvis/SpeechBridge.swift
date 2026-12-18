import UIKit
import Speech
import AVFoundation

/// Called only by the trusted, foreground main-frame WebKit bridge. Nothing is
/// recorded at launch or saved to disk. Audio input stops on release/background.
@MainActor
final class SpeechBridge {
    private let emit: ([String: Any]) -> Void
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    private var sessionID: String?
    private var lastText = ""
    private var tapInstalled = false
    private var stopping = false
    private var deadline: Task<Void, Never>?
    private var finalDeadline: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []

    init(emit: @escaping ([String: Any]) -> Void) {
        self.emit = emit
        for name in [UIApplication.didEnterBackgroundNotification, AVAudioSession.interruptionNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self else { return }
                    let id = self.sessionID
                    self.cancel()
                    if let id { self.emit(["id": id, "type": "cancelled"]) }
                }
            })
        }
    }

    func receive(_ body: [String: Any], reply: @escaping @MainActor (Any?, String?) -> Void) {
        guard let action = body["action"] as? String,
              let id = body["id"] as? String, !id.isEmpty, id.utf8.count <= 100,
              id.range(of: #"^[A-Za-z0-9_-]+$"#, options: .regularExpression) != nil else {
            reply(nil, "语音请求无效"); return
        }
        switch action {
        case "start":
            guard UIApplication.shared.applicationState == .active else { reply(nil, "请回到贾维斯后按住说话"); return }
            cancel()
            sessionID = id
            Task { @MainActor in
                do {
                    let result = try await start(id: id)
                    reply(result, nil)
                } catch {
                    if sessionID == id { cancel() }
                    reply(nil, error.localizedDescription)
                }
            }
        case "stop":
            if sessionID == id { stop() }
            reply(["ok": true], nil)
        case "cancel":
            if sessionID == id { cancel() }
            reply(["ok": true], nil)
        default: reply(nil, "语音操作不受支持")
        }
    }

    private func problem(_ message: String) -> NSError { NSError(domain: "JarvisSpeech", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }

    private func start(id: String) async throws -> [String: Any] {
        var speech = SFSpeechRecognizer.authorizationStatus()
        if speech == .notDetermined {
            speech = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
            }
        }
        guard speech == .authorized else { throw problem("语音识别权限未开启，请在系统设置中允许贾维斯使用语音识别。") }
        guard sessionID == id else { throw problem("已取消语音输入；需要时重新按住说话。") }
        let audio = AVAudioSession.sharedInstance()
        let microphone: Bool
        switch audio.recordPermission {
        case .granted: microphone = true
        case .denied: microphone = false
        case .undetermined:
            microphone = await withCheckedContinuation { continuation in
                audio.requestRecordPermission { continuation.resume(returning: $0) }
            }
        @unknown default: microphone = false
        }
        guard microphone else { throw problem("麦克风权限未开启，请在系统设置中允许贾维斯使用麦克风。") }
        guard sessionID == id, UIApplication.shared.applicationState == .active else { throw problem("授权已完成，请重新按住说话。") }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")), recognizer.isAvailable else {
            throw problem("系统中文语音识别暂不可用，也可以使用键盘听写。")
        }
        self.recognizer = recognizer
        try audio.setCategory(.record, mode: .measurement, options: [])
        try audio.setActive(true)
        let audioEngine = AVAudioEngine()
        engine = audioEngine
        let node = audioEngine.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw problem("麦克风没有可用的音频输入。") }
        let speechRequest = SFSpeechAudioBufferRecognitionRequest()
        speechRequest.shouldReportPartialResults = true
        speechRequest.taskHint = .dictation
        speechRequest.contextualStrings = [
            "贾维斯", "Jarvis", "米家", "小米", "Mac mini", "MacBook Pro",
            "iPhone", "iPad", "Codex", "远程桌面", "工作台", "快捷指令",
            "智能家居", "设备授权", "项目目录", "任务队列", "工作区", "3D 打印", "客厅落地灯"
        ]
        // Use on-device recognition whenever supported; otherwise the already
        // authorized system speech service may process audio on Apple's servers.
        speechRequest.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        request = speechRequest
        var sampleClock = 0.0
        node.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            speechRequest.append(buffer)
            sampleClock += Double(buffer.frameLength) / format.sampleRate
            if sampleClock < 0.08 { return }
            sampleClock = 0
            var sum: Float = 0
            if let channel = buffer.floatChannelData?[0] {
                for i in 0..<Int(buffer.frameLength) { sum += channel[i] * channel[i] }
            }
            let value = min(1, sqrt(sum / Float(max(1, buffer.frameLength))) * 16)
            Task { @MainActor in
                guard let self, self.sessionID == id, !self.stopping else { return }
                self.emit(["id": id, "type": "level", "value": value])
            }
        }
        tapInstalled = true
        task = recognizer.recognitionTask(with: speechRequest) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal == true
            let message = error?.localizedDescription
            Task { @MainActor in
                guard let self, self.sessionID == id else { return }
                if let text {
                    self.lastText = String(text.prefix(32000))
                    self.emit(["id": id, "type": "result", "text": self.lastText, "final": final])
                }
                if final || message != nil {
                    if message != nil && self.lastText.isEmpty && !self.stopping {
                        self.emit(["id": id, "type": "error", "message": "系统暂未识别到语音，请重试或使用键盘听写。"])
                    }
                    self.complete()
                }
            }
        }
        audioEngine.prepare()
        try audioEngine.start()
        deadline = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 45_000_000_000)
            guard !Task.isCancelled, self?.sessionID == id else { return }
            self?.stop()
        }
        return ["onDevice": recognizer.supportsOnDeviceRecognition]
    }

    private func stopAudio() {
        engine?.stop()
        if tapInstalled { engine?.inputNode.removeTap(onBus: 0); tapInstalled = false }
        engine = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        deadline?.cancel(); deadline = nil
    }

    private func stop() {
        guard let id = sessionID, !stopping else { return }
        // A release while the system permission dialog is pending must never
        // start recording later when that dialog is accepted.
        guard engine != nil else { complete(); return }
        stopping = true
        stopAudio()
        request?.endAudio()
        finalDeadline = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            guard !Task.isCancelled, self?.sessionID == id else { return }
            self?.complete()
        }
    }

    private func complete() {
        guard let id = sessionID else { return }
        let text = lastText
        cancel()
        if !text.isEmpty { emit(["id": id, "type": "result", "text": text, "final": true]) }
        emit(["id": id, "type": "ended"])
    }

    func cancel() {
        sessionID = nil
        stopAudio()
        finalDeadline?.cancel(); finalDeadline = nil
        request?.endAudio(); request = nil
        task?.cancel(); task = nil
        recognizer = nil
        stopping = false; lastText = ""
    }

    func disconnect() {
        cancel()
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
    }
}
