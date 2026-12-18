import AppKit
import ApplicationServices
import ScreenCaptureKit
import VideoToolbox
import CoreMedia
import CoreVideo
import Darwin

enum HostError: Error, CustomStringConvertible {
    case message(String)
    var description: String { switch self { case let .message(value): return value } }
}

func framePacket(_ type: UInt8, _ payload: Data) -> Data {
    var size = UInt32(payload.count + 1).bigEndian
    var packet = withUnsafeBytes(of: &size) { Data($0) }
    packet.append(type)
    packet.append(payload)
    return packet
}

// A bounded output queue prevents a slow controller from building seconds of latency.
final class PacketWriter {
    private let queue = DispatchQueue(label: "jarvis.stdout")
    private let lock = NSLock()
    private var pendingVideo = 0
    var failed: (() -> Void)?
    private let output: Int32
    init(output: Int32 = STDOUT_FILENO) {
        self.output = output
        signal(SIGPIPE, SIG_IGN)
        let flags = fcntl(output, F_GETFL)
        if flags >= 0 { _ = fcntl(output, F_SETFL, flags | O_NONBLOCK) }
    }
    func json(_ value: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { return }
        enqueue(framePacket(0, data), video: false)
    }
    func video(_ data: Data, key: Bool) -> Bool {
        lock.lock()
        guard pendingVideo < 4 else { lock.unlock(); return false }
        pendingVideo += 1
        lock.unlock()
        enqueue(framePacket(key ? 1 : 2, data), video: true)
        return true
    }
    private func enqueue(_ data: Data, video: Bool) {
        queue.async { [self] in
            let ok = data.withUnsafeBytes { bytes -> Bool in
                guard let base = bytes.baseAddress else { return true }
                var offset = 0
                let deadline = Date().addingTimeInterval(2)
                while offset < bytes.count {
                    let count = Darwin.write(output, base.advanced(by: offset), bytes.count - offset)
                    if count > 0 { offset += count; continue }
                    if count < 0 && errno == EINTR { continue }
                    if count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) && Date() < deadline {
                        var pfd = pollfd(fd: output, events: Int16(POLLOUT), revents: 0)
                        _ = poll(&pfd, 1, 100)
                        continue
                    }
                    return false
                }
                return true
            }
            if video { lock.lock(); pendingVideo -= 1; lock.unlock() }
            if !ok { DispatchQueue.main.async { self.failed?() } }
        }
    }
    func flush() { queue.sync {} }
}

func annexB(_ source: Data, lengthBytes: Int) throws -> Data {
    guard (1...4).contains(lengthBytes) else { throw HostError.message("Invalid AVC NAL length size") }
    var out = Data()
    var offset = 0
    while offset < source.count {
        guard source.count - offset >= lengthBytes else { throw HostError.message("Truncated AVC NAL length") }
        var size = 0
        for n in 0..<lengthBytes { size = (size << 8) | Int(source[offset + n]) }
        offset += lengthBytes
        guard size > 0 && size <= source.count - offset else { throw HostError.message("Invalid AVC NAL size") }
        out.append(contentsOf: [0, 0, 0, 1])
        out.append(source.subdata(in: offset..<(offset + size)))
        offset += size
    }
    return out
}

struct CaptureSettings {
    let id: CGDirectDisplayID?
    let width: Int
    let fps: Int
    let bitrate: Int
    init(_ command: [String: Any]) throws {
        func int(_ name: String, _ fallback: Int, _ range: ClosedRange<Int>) throws -> Int {
            guard let value = command[name] else { return fallback }
            guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                  number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue,
                  range.contains(number.intValue) else { throw HostError.message("Invalid \(name)") }
            return number.intValue
        }
        id = command["id"] == nil ? nil : CGDirectDisplayID(try int("id", 0, 1...Int(UInt32.max)))
        width = try int("width", 2560, 320...3840)
        fps = try int("fps", 60, 1...60)
        bitrate = try int("bitrate", 12_000_000, 250_000...50_000_000)
    }
    func dimensions(_ sourceWidth: Int, _ sourceHeight: Int) -> (Int, Int) {
        let scale = min(1.0, Double(width) / Double(max(1, sourceWidth)))
        return (max(2, Int(Double(sourceWidth) * scale) / 2 * 2),
                max(2, Int(Double(sourceHeight) * scale) / 2 * 2))
    }
}

final class CapturePipeline: NSObject, SCStreamOutput, SCStreamDelegate {
    let queue = DispatchQueue(label: "jarvis.capture", qos: .userInteractive)
    private var encoder: VTCompressionSession?
    private let writer: PacketWriter
    private let settings: CaptureSettings
    private let displayID: CGDirectDisplayID
    private let width: Int
    private let height: Int
    private let stateLock = NSLock()
    private let outputLock = NSLock()
    private var forceKey = true
    private var recovering = true
    private var stopped = false
    private var metadataSent = false
    private var hardware = false
    // Retain one frame so a newly connected decoder can request an IDR even on an idle desktop.
    private var lastPixel: CVPixelBuffer?
    private var lastPTS = CMTime.invalid
    var onFailure: ((String) -> Void)?

    init(writer: PacketWriter, settings: CaptureSettings, id: CGDirectDisplayID, width: Int, height: Int) throws {
        self.writer = writer; self.settings = settings; self.displayID = id
        self.width = width; self.height = height
        super.init()
        // Baseline has no B frames and is broadly supported by WebCodecs clients.
        let spec: [CFString: Any] = [kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true]
        let status = VTCompressionSessionCreate(allocator: kCFAllocatorDefault, width: Int32(width), height: Int32(height),
            codecType: kCMVideoCodecType_H264, encoderSpecification: spec as CFDictionary,
            imageBufferAttributes: nil, compressedDataAllocator: nil,
            outputCallback: { ref, _, status, _, sample in
                guard let ref else { return }
                let owner = Unmanaged<CapturePipeline>.fromOpaque(ref).takeUnretainedValue()
                owner.encoded(status, sample)
            }, refcon: Unmanaged.passUnretained(self).toOpaque(), compressionSessionOut: &encoder)
        guard status == noErr, let encoder else { throw HostError.message("Cannot create H.264 encoder: \(status)") }
        do {
            for (key, value) in [
                (kVTCompressionPropertyKey_RealTime, kCFBooleanTrue as CFTypeRef),
                (kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse as CFTypeRef),
                (kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_Baseline_AutoLevel as CFTypeRef),
                (kVTCompressionPropertyKey_AverageBitRate, NSNumber(value: settings.bitrate) as CFTypeRef),
                (kVTCompressionPropertyKey_ExpectedFrameRate, NSNumber(value: settings.fps) as CFTypeRef),
                (kVTCompressionPropertyKey_MaxKeyFrameInterval, NSNumber(value: settings.fps * 2) as CFTypeRef),
                (kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, NSNumber(value: 2) as CFTypeRef)
            ] {
                let result = VTSessionSetProperty(encoder, key: key, value: value)
                guard result == noErr else { throw HostError.message("Encoder property \(key): \(result)") }
            }
            let result = VTCompressionSessionPrepareToEncodeFrames(encoder)
            guard result == noErr else { throw HostError.message("Encoder preparation failed: \(result)") }
            var hardwareValue: Unmanaged<CFTypeRef>?
            if VTSessionCopyProperty(encoder, key: kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder,
                                     allocator: kCFAllocatorDefault, valueOut: &hardwareValue) == noErr {
                hardware = (hardwareValue?.takeRetainedValue() as? NSNumber)?.boolValue ?? false
            }
        } catch {
            VTCompressionSessionInvalidate(encoder)
            self.encoder = nil
            throw error
        }
    }
    func requestKeyframe(reemit: Bool = true) {
        stateLock.lock(); forceKey = true; stateLock.unlock()
        if reemit {
            queue.async { [self] in
                guard let lastPixel else { return }
                encode(lastPixel, at: CMTimeAdd(lastPTS, CMTime(value: 1, timescale: CMTimeScale(settings.fps))))
            }
        }
    }
    func suspend() { stateLock.lock(); stopped = true; stateLock.unlock() }
    func shutdown() {
        queue.sync {
            stateLock.lock(); stopped = true; stateLock.unlock()
            if let encoder { VTCompressionSessionInvalidate(encoder); self.encoder = nil }
            lastPixel = nil
        }
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async { self.onFailure?(error.localizedDescription) }
    }
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid, CMSampleBufferDataIsReady(sample),
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue,
              let pixel = sample.imageBuffer else { return }
        encode(pixel, at: CMSampleBufferGetPresentationTimeStamp(sample))
    }
    func encode(_ pixel: CVPixelBuffer, at timestamp: CMTime) {
        guard let encoder else { return }
        stateLock.lock()
        let done = stopped; let key = forceKey; forceKey = false
        stateLock.unlock()
        guard !done else { return }
        let pts = lastPTS.isValid && CMTimeCompare(timestamp, lastPTS) <= 0
            ? CMTimeAdd(lastPTS, CMTime(value: 1, timescale: CMTimeScale(settings.fps))) : timestamp
        lastPixel = pixel; lastPTS = pts
        let props: CFDictionary? = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
        let result = VTCompressionSessionEncodeFrame(encoder, imageBuffer: pixel,
            presentationTimeStamp: pts,
            duration: CMTime(value: 1, timescale: CMTimeScale(settings.fps)), frameProperties: props,
            sourceFrameRefcon: nil, infoFlagsOut: nil)
        if result != noErr { DispatchQueue.main.async { self.onFailure?("Encode failed: \(result)") } }
    }
    func completeFrames() {
        queue.sync { if let encoder { VTCompressionSessionCompleteFrames(encoder, untilPresentationTimeStamp: .invalid) } }
    }
    private func encoded(_ status: OSStatus, _ sample: CMSampleBuffer?) {
        outputLock.lock(); defer { outputLock.unlock() }
        stateLock.lock(); let done = stopped; stateLock.unlock()
        guard !done else { return }
        guard status == noErr, let sample, let description = sample.formatDescription,
              let block = sample.dataBuffer else {
            if status != noErr { DispatchQueue.main.async { self.onFailure?("H.264 callback failed: \(status)") } }
            return
        }
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
        let key = !(attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool ?? false)
        stateLock.lock(); let skip = recovering && !key; stateLock.unlock()
        guard !skip else { return }
        do {
            var nalLength: Int32 = 0
            var count = 0
            var parameter: UnsafePointer<UInt8>?
            var size = 0
            guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(description, parameterSetIndex: 0,
                parameterSetPointerOut: &parameter, parameterSetSizeOut: &size,
                parameterSetCountOut: &count, nalUnitHeaderLengthOut: &nalLength) == noErr,
                let parameter, size >= 4 else { throw HostError.message("Missing H.264 SPS") }
            let codec = String(format: "avc1.%02X%02X%02X", parameter[1], parameter[2], parameter[3])
            var data = Data()
            if key {
                for index in 0..<count {
                    var p: UnsafePointer<UInt8>?; var size = 0
                    guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(description, parameterSetIndex: index,
                        parameterSetPointerOut: &p, parameterSetSizeOut: &size, parameterSetCountOut: nil,
                        nalUnitHeaderLengthOut: nil) == noErr, let p else { throw HostError.message("Missing H.264 parameter set") }
                    data.append(contentsOf: [0, 0, 0, 1]); data.append(p, count: size)
                }
            }
            let length = CMBlockBufferGetDataLength(block)
            var avcc = Data(count: length)
            let result = avcc.withUnsafeMutableBytes { CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: $0.baseAddress!) }
            guard result == noErr else { throw HostError.message("Cannot copy H.264 packet") }
            data.append(try annexB(avcc, lengthBytes: Int(nalLength)))
            if !metadataSent {
                writer.json(["type": "video", "width": width, "height": height, "codec": codec,
                             "id": displayID, "fps": settings.fps, "bitrate": settings.bitrate, "hardware": hardware])
                metadataSent = true
            }
            let accepted = writer.video(data, key: key)
            stateLock.lock()
            if !accepted { recovering = true; forceKey = true }
            else if key { recovering = false }
            stateLock.unlock()
        } catch { DispatchQueue.main.async { self.onFailure?(String(describing: error)) } }
    }
}

// Physical browser codes, deliberately independent of the local keyboard layout.
let keyMap: [String: CGKeyCode] = [
    "KeyA":0,"KeyS":1,"KeyD":2,"KeyF":3,"KeyH":4,"KeyG":5,"KeyZ":6,"KeyX":7,"KeyC":8,"KeyV":9,
    "KeyB":11,"KeyQ":12,"KeyW":13,"KeyE":14,"KeyR":15,"KeyY":16,"KeyT":17,
    "Digit1":18,"Digit2":19,"Digit3":20,"Digit4":21,"Digit6":22,"Digit5":23,"Equal":24,"Digit9":25,
    "Digit7":26,"Minus":27,"Digit8":28,"Digit0":29,"BracketRight":30,"KeyO":31,"KeyU":32,
    "BracketLeft":33,"KeyI":34,"KeyP":35,"Enter":36,"KeyL":37,"KeyJ":38,"Quote":39,"KeyK":40,
    "Semicolon":41,"Backslash":42,"Comma":43,"Slash":44,"KeyN":45,"KeyM":46,"Period":47,
    "Tab":48,"Space":49,"Backquote":50,"Backspace":51,"Escape":53,"MetaRight":54,"MetaLeft":55,
    "ShiftLeft":56,"CapsLock":57,"AltLeft":58,"ControlLeft":59,"ShiftRight":60,"AltRight":61,"ControlRight":62,
    "NumpadDecimal":65,"NumpadMultiply":67,"NumpadAdd":69,"NumLock":71,"NumpadDivide":75,
    "NumpadEnter":76,"NumpadSubtract":78,"NumpadEqual":81,"Numpad0":82,"Numpad1":83,
    "Numpad2":84,"Numpad3":85,"Numpad4":86,"Numpad5":87,"Numpad6":88,"Numpad7":89,"Numpad8":91,"Numpad9":92,
    "F1":122,"F2":120,"F3":99,"F4":118,"F5":96,"F6":97,"F7":98,"F8":100,"F9":101,"F10":109,
    "F11":103,"F12":111,"F13":105,"F14":107,"F15":113,"F16":106,"F17":64,"F18":79,"F19":80,"F20":90,
    "Home":115,"PageUp":116,"Delete":117,"End":119,"PageDown":121,
    "ArrowLeft":123,"ArrowRight":124,"ArrowDown":125,"ArrowUp":126,"Insert":114,"IntlBackslash":10
]

final class InputController {
    private var keys = Set<String>()
    private var buttons = Set<Int>()
    private var capsLock = false
    private var point = CGPoint.zero
    private var lastClickPoint = CGPoint.zero
    private var lastClickTime = 0.0
    private var lastClickButton = -1
    private var clickCount: Int64 = 1
    private let source = CGEventSource(stateID: .hidSystemState)
    private var flags: CGEventFlags {
        var result: CGEventFlags = []
        if keys.contains("MetaLeft") || keys.contains("MetaRight") { result.insert(.maskCommand) }
        if keys.contains("ShiftLeft") || keys.contains("ShiftRight") { result.insert(.maskShift) }
        if keys.contains("AltLeft") || keys.contains("AltRight") { result.insert(.maskAlternate) }
        if keys.contains("ControlLeft") || keys.contains("ControlRight") { result.insert(.maskControl) }
        if capsLock { result.insert(.maskAlphaShift) }
        return result
    }
    private func post(_ event: CGEvent?) { event?.flags = flags; event?.post(tap: .cghidEventTap) }
    func key(_ code: String, down: Bool) throws {
        guard let keycode = keyMap[code] else { throw HostError.message("Unsupported key code: \(code)") }
        if code == "CapsLock" && down && !keys.contains(code) { capsLock.toggle() }
        let repeating = down && keys.contains(code)
        if down { keys.insert(code) } else { keys.remove(code) }
        let event = CGEvent(keyboardEventSource: source, virtualKey: keycode, keyDown: down)
        event?.setIntegerValueField(.keyboardEventAutorepeat, value: repeating ? 1 : 0)
        post(event)
    }
    func pointer(x: Double, y: Double, action: String, button: Int, bounds: CGRect) throws {
        guard x.isFinite, y.isFinite, (0...1).contains(x), (0...1).contains(y), (0...2).contains(button),
              ["move", "down", "up"].contains(action) else { throw HostError.message("Invalid pointer command") }
        point = CGPoint(x: bounds.minX + x * max(0, bounds.width - 1), y: bounds.minY + y * max(0, bounds.height - 1))
        let mouseButton = CGMouseButton(rawValue: UInt32(button))!
        let type: CGEventType
        if action == "down" {
            let now = ProcessInfo.processInfo.systemUptime
            let close = hypot(point.x - lastClickPoint.x, point.y - lastClickPoint.y) <= 4
            clickCount = button == lastClickButton && close && now - lastClickTime < 0.5 ? min(clickCount + 1, 3) : 1
            lastClickTime = now; lastClickPoint = point; lastClickButton = button
            buttons.insert(button); type = [.leftMouseDown, .rightMouseDown, .otherMouseDown][button]
        }
        else if action == "up" { buttons.remove(button); type = [.leftMouseUp, .rightMouseUp, .otherMouseUp][button] }
        else if buttons.contains(0) { type = .leftMouseDragged }
        else if buttons.contains(1) { type = .rightMouseDragged }
        else if buttons.contains(2) { type = .otherMouseDragged }
        else { type = .mouseMoved }
        let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: mouseButton)
        if action != "move" { event?.setIntegerValueField(.mouseEventClickState, value: clickCount) }
        post(event)
    }
    func scroll(dx: Double, dy: Double) throws {
        guard dx.isFinite, dy.isFinite else { throw HostError.message("Invalid scroll delta") }
        let x = Int32(max(-2000, min(2000, -dx)).rounded())
        let y = Int32(max(-2000, min(2000, -dy)).rounded())
        post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: y, wheel2: x, wheel3: 0))
    }
    func text(_ string: String) throws {
        guard string.utf8.count <= 8192 else { throw HostError.message("Text is too long") }
        // A CGEvent string is small. Chunk by Character to preserve surrogate pairs.
        var chunk: [UniChar] = []
        func send() {
            guard !chunk.isEmpty else { return }
            for down in [true, false] {
                let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
                chunk.withUnsafeBufferPointer { event?.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress) }
                event?.flags = []; event?.post(tap: .cghidEventTap)
            }
            chunk.removeAll(keepingCapacity: true)
        }
        for char in string {
            let units = Array(String(char).utf16)
            if chunk.count + units.count > 20 { send() }
            if units.count > 20 { throw HostError.message("Unicode grapheme is too long") }
            chunk.append(contentsOf: units)
        }
        send()
    }
    func release(allowed: Bool) {
        guard allowed else { keys.removeAll(); buttons.removeAll(); return }
        for code in Array(keys) { try? key(code, down: false) }
        for button in buttons {
            let type: CGEventType = [.leftMouseUp, .rightMouseUp, .otherMouseUp][button]
            post(CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point,
                         mouseButton: CGMouseButton(rawValue: UInt32(button))!))
        }
        buttons.removeAll()
    }
}

@MainActor final class Host: NSObject, NSApplicationDelegate {
    let writer: PacketWriter
    private let session: Int32?
    init(session: Int32? = nil) {
        self.session = session
        self.writer = PacketWriter(output: session ?? STDOUT_FILENO)
        super.init()
    }
    private let input = InputController()
    private let testDeny = CommandLine.arguments.contains("--test-deny")
    // Continue to honor the existing local switches when upgrading the Mac app.
    private let prefs = UserDefaults(suiteName: "com.jarvis.localhost") ?? .standard
    private var enabled = false
    private var inputEnabled = false
    private var statusItem: NSStatusItem?
    private var viewingItem: NSMenuItem?
    private var inputItem: NSMenuItem?
    private var permissionItem: NSMenuItem?
    private var stream: SCStream?
    private var pipeline: CapturePipeline?
    private var currentDisplay: CGDirectDisplayID?
    private var generation = 0
    private var lifecycle: Task<Void, Never>?
    private var quitting = false
    private var timer: Timer?
    private var lastReady = Data()
    private var capturing = false
    private var showingSettings = false
    private var screenPermission: Bool { !testDeny && CGPreflightScreenCaptureAccess() }
    private var inputPermission: Bool { !testDeny && AXIsProcessTrusted() }

    func applicationDidFinishLaunching(_ notification: Notification) {
        enabled = !testDeny && prefs.bool(forKey: "allowViewing")
        inputEnabled = !testDeny && prefs.bool(forKey: "allowInput")
        if !testDeny { createMenu() }
        writer.failed = { [weak self] in self?.quit() }
        status(force: true)
        timer = Timer.scheduledTimer(timeInterval: 2, target: self, selector: #selector(pollStatus), userInfo: nil, repeats: true)
        if let timer { RunLoop.main.add(timer, forMode: .common) }
        readCommands(from: session ?? STDIN_FILENO)
        #if !JARVIS_REMOTE
        if CommandLine.arguments.contains("--authorize") && !testDeny { authorize() }
        #endif
    }
    @objc private func pollStatus() {
        if capturing && (!enabled || !screenPermission || !displayExists()) { stop() }
        if !inputPermission { input.release(allowed: false) }
        status()
    }
    private func displays() -> [[String: Any]] {
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success else { return [] }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
        return ids.prefix(Int(count)).map { id in
            let name = NSScreen.screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id }?.localizedName ?? "显示器 \(id)"
            return ["id": id, "name": name, "width": CGDisplayPixelsWide(id), "height": CGDisplayPixelsHigh(id)]
        }
    }
    private func displayExists() -> Bool { currentDisplay.map { CGDisplayIsActive($0) != 0 } ?? false }
    private func status(force: Bool = false) {
        let screen = screenPermission, accessible = inputPermission
        let state: [String: Any] = ["type": "ready", "displays": displays(), "screen": screen, "input": accessible,
                                   "enabled": enabled, "inputEnabled": inputEnabled, "capturing": capturing,
                                   "permissionOwner": session != nil ? "贾维斯远控" : "JarvisHost"]
        let data = (try? JSONSerialization.data(withJSONObject: state, options: [.sortedKeys])) ?? Data()
        if force || data != lastReady { writer.json(state); lastReady = data }
        statusItem?.button?.title = capturing ? "贾维斯 ●" : (enabled ? "贾维斯 ◉" : "贾维斯 ○")
        statusItem?.button?.toolTip = capturing ? "正在共享 Mac 画面；点击可停用" : "贾维斯本机远控开关"
        viewingItem?.state = enabled ? .on : .off
        inputItem?.state = inputEnabled ? .on : .off
        permissionItem?.title = "屏幕：\(screen ? "已授权" : "未授权") · 输入：\(accessible ? "已授权" : "未授权")"
    }
    private func error(_ message: String) { writer.json(["type": "error", "message": message]) }
    private func createMenu() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let menu = NSMenu()
        let title = NSMenuItem(title: "贾维斯 · 本机远程访问", action: nil, keyEquivalent: "")
        title.isEnabled = false; menu.addItem(title)
        permissionItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
        menu.addItem(permissionItem!)
        menu.addItem(.separator())
        func item(_ title: String, _ action: Selector) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: ""); item.target = self
            menu.addItem(item); return item
        }
        viewingItem = item("允许远程查看", #selector(toggleViewing))
        inputItem = item("允许键鼠控制", #selector(toggleInput))
        let note = NSMenuItem(title: "这两个开关会保留至下次启动", action: nil, keyEquivalent: "")
        note.isEnabled = false; menu.addItem(note)
        menu.addItem(.separator())
        _ = item("授权屏幕录制与辅助功能…", #selector(authorize))
        _ = item("停用全部远程访问", #selector(disableAll))
        if session != nil {
            _ = item("显示贾维斯远控应用", #selector(revealBundle))
        } else {
            _ = item("退出贾维斯远控助手", #selector(quit))
        }
        statusItem?.menu = menu
    }
    @objc private func revealBundle() {
        NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
    }
    @objc private func toggleViewing() {
        enabled.toggle(); prefs.set(enabled, forKey: "allowViewing")
        if !enabled { stop() }
        status(force: true)
    }
    @objc private func toggleInput() {
        inputEnabled.toggle(); prefs.set(inputEnabled, forKey: "allowInput")
        if !inputEnabled { input.release(allowed: inputPermission) }
        status(force: true)
    }
    @objc private func disableAll() {
        enabled = false; inputEnabled = false
        prefs.set(false, forKey: "allowViewing"); prefs.set(false, forKey: "allowInput")
        stop(); status(force: true)
    }
    @objc private func authorize() {
        guard !testDeny else { return }
        if !CGPreflightScreenCaptureAccess() { _ = CGRequestScreenCaptureAccess() }
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
        status(force: true)
    }
    // Only the Mac host window can request this dialog. A human at the Mac must
    // choose the switches. Never accept new permission values from the socket.
    private func localSettings() {
        guard !testDeny, !quitting, !showingSettings else { return }
        showingSettings = true
        defer { showingSettings = false }
        let alert = NSAlert()
        alert.messageText = "贾维斯 · 远程桌面"
        let screen = screenPermission ? "已授权" : "待授权"
        let input = inputPermission ? "已授权" : "待授权"
        let lead = session != nil ? "请在「隐私与安全性」中为「贾维斯远控」授权。设置后若仍未生效，请退出并重新打开主应用。\n" : ""
        alert.informativeText = lead + "录屏与系统录音：\(screen)　辅助功能：\(input)\n只有已配对的设备才能连接。开启键鼠控制后，控制端可操作这台 Mac。"
        let view = NSButton(checkboxWithTitle: "允许远程查看", target: nil, action: nil)
        let control = NSButton(checkboxWithTitle: "允许键鼠控制", target: nil, action: nil)
        view.state = enabled ? .on : .off
        control.state = inputEnabled ? .on : .off
        let options = NSStackView(views: [view, control])
        options.orientation = .vertical
        options.alignment = .leading
        options.spacing = 10
        options.frame = NSRect(x:0, y:0, width:300, height:60)
        alert.accessoryView = options
        alert.addButton(withTitle: "保存开关")
        alert.addButton(withTitle: "保存并申请系统权限…")
        alert.addButton(withTitle: "取消")
        NSApp.activate(ignoringOtherApps: true)
        let result = alert.runModal()
        guard !quitting else { return }
        guard result == .alertFirstButtonReturn || result == .alertSecondButtonReturn else { return }
        if enabled != (view.state == .on) { toggleViewing() }
        if inputEnabled != (enabled && control.state == .on) { toggleInput() }
        if result == .alertSecondButtonReturn { authorize() }
        status(force: true)
    }
    private func enqueue(_ operation: @escaping @MainActor () async -> Void) {
        let previous = lifecycle
        lifecycle = Task { await previous?.value; await operation() }
    }
    private func finishSession() async {
        capturing = false; pipeline?.suspend(); input.release(allowed: inputPermission)
        let oldStream = stream, oldPipeline = pipeline
        stream = nil; pipeline = nil; currentDisplay = nil
        if let oldStream { try? await oldStream.stopCapture() }
        oldPipeline?.shutdown()
    }
    private func start(_ command: [String: Any]) throws {
        let settings = try CaptureSettings(command)
        guard enabled else { throw HostError.message("请先在 Mac 菜单栏启用“允许远程查看”") }
        guard screenPermission else { throw HostError.message("Mac 尚未授予屏幕录制权限，请在本机授权") }
        generation += 1; let expected = generation
        // Immediately block stale input while a display switch is pending.
        capturing = false; pipeline?.suspend(); input.release(allowed: inputPermission)
        enqueue { [self] in
            guard expected == generation && !quitting else { return }
            await finishSession()
            do {
                guard enabled && screenPermission else { throw HostError.message("远程查看开关或屏幕权限已关闭") }
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                guard expected == generation && !quitting else { return }
                guard let display = content.displays.first(where: { $0.displayID == (settings.id ?? CGMainDisplayID()) }) else {
                    throw HostError.message("所选显示器不可用")
                }
                let dimensions = settings.dimensions(CGDisplayPixelsWide(display.displayID), CGDisplayPixelsHigh(display.displayID))
                let capture = try CapturePipeline(writer: writer, settings: settings, id: display.displayID,
                                                  width: dimensions.0, height: dimensions.1)
                let config = SCStreamConfiguration()
                config.width = dimensions.0; config.height = dimensions.1
                config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(settings.fps))
                config.queueDepth = 3; config.showsCursor = true; config.capturesAudio = false
                config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
                config.colorSpaceName = CGColorSpace.sRGB
                config.captureResolution = .best
                let filter = SCContentFilter(display: display, excludingWindows: [])
                let newStream = SCStream(filter: filter, configuration: config, delegate: capture)
                do { try newStream.addStreamOutput(capture, type: .screen, sampleHandlerQueue: capture.queue) }
                catch { capture.shutdown(); throw error }
                capture.onFailure = { [weak self] message in
                    guard let self, self.generation == expected else { return }
                    self.error(message); self.stop()
                }
                pipeline = capture; stream = newStream; currentDisplay = display.displayID
                try await newStream.startCapture()
                guard expected == generation && enabled && screenPermission && !quitting else {
                    await finishSession(); return
                }
                capturing = true
                writer.json(["type": "started", "id": display.displayID])
                status(force: true)
            } catch {
                await finishSession()
                self.error(String(describing: error))
                status(force: true)
            }
        }
    }
    private func stop() {
        generation += 1; capturing = false; pipeline?.suspend(); input.release(allowed: inputPermission)
        enqueue { [self] in
            await finishSession(); writer.json(["type": "stopped"]); status(force: true)
        }
    }
    func handle(_ command: [String: Any]) {
        guard !quitting else { return }
        do {
            guard let type = command["type"] as? String else { throw HostError.message("Missing command type") }
            switch type {
            case "status": status(force: true)
            case "localSettings": localSettings()
            case "start": try start(command)
            case "stop": stop()
            case "keyframe": pipeline?.requestKeyframe()
            case "release": input.release(allowed: inputPermission)
            case "pointer", "scroll", "key", "text":
                guard enabled && inputEnabled && screenPermission && inputPermission && capturing, let display = currentDisplay else {
                    throw HostError.message("键鼠操作未在 Mac 本机启用、尚未授权，或没有活动画面")
                }
                func number(_ name: String) throws -> Double {
                    guard let n = command[name] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else {
                        throw HostError.message("Invalid \(name)")
                    }
                    return n.doubleValue
                }
                if type == "pointer" {
                    guard let action = command["action"] as? String else { throw HostError.message("Missing pointer action") }
                    let rawButton = command["button"] == nil ? 0 : try number("button")
                    guard (0...2).contains(rawButton), rawButton.rounded() == rawButton else { throw HostError.message("Invalid mouse button") }
                    try input.pointer(x: number("x"), y: number("y"), action: action, button: Int(rawButton), bounds: CGDisplayBounds(display))
                } else if type == "scroll" { try input.scroll(dx: number("dx"), dy: number("dy")) }
                else if type == "key" {
                    guard let code = command["code"] as? String, let down = command["down"] as? NSNumber,
                          CFGetTypeID(down) == CFBooleanGetTypeID() else { throw HostError.message("Invalid key command") }
                    try input.key(code, down: down.boolValue)
                } else {
                    guard let text = command["text"] as? String else { throw HostError.message("Missing text") }
                    try input.text(text)
                }
            default: throw HostError.message("Unknown command type: \(type)")
            }
        } catch { self.error(String(describing: error)) }
    }
    private func readCommands(from fd: Int32) {
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            var pending = Data(); var bytes = [UInt8](repeating: 0, count: 8192)
            while true {
                let count = Darwin.read(fd, &bytes, bytes.count)
                if count < 0 && errno == EINTR { continue }
                // The packet writer shares this nonblocking duplex descriptor.
                if count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) {
                    var event = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
                    if poll(&event, 1, -1) >= 0 || errno == EINTR { continue }
                }
                if count <= 0 { DispatchQueue.main.async { self.quit() }; return }
                pending.append(contentsOf: bytes.prefix(count))
                while let end = pending.firstIndex(of: 10) {
                    let line = pending.prefix(upTo: end)
                    if line.count > 65_536 { DispatchQueue.main.async { self.error("Command exceeds 64 KiB"); self.quit() }; return }
                    if !line.isEmpty {
                        do {
                            guard let command = try JSONSerialization.jsonObject(with: line) as? [String: Any] else {
                                throw HostError.message("Command must be a JSON object")
                            }
                            DispatchQueue.main.async { self.handle(command) }
                        } catch { DispatchQueue.main.async { self.error("Invalid JSON command") } }
                    }
                    pending.removeSubrange(...end)
                }
                if pending.count > 65_536 { DispatchQueue.main.async { self.error("Command exceeds 64 KiB"); self.quit() }; return }
            }
        }
    }
    @objc func quit() {
        guard !quitting else { return }
        quitting = true; generation += 1; capturing = false; pipeline?.suspend()
        timer?.invalidate(); input.release(allowed: inputPermission)
        enqueue { [self] in
            await finishSession(); writer.json(["type": "stopped", "reason": "exit"])
            // A bounded fallback also covers an unresponsive capture service.
            writer.flush(); NSApplication.shared.terminate(nil)
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 3) { Darwin.exit(0) }
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if quitting { return .terminateNow }
        quit(); return .terminateCancel
    }
}

#if !JARVIS_REMOTE
func selfTest() throws {
    let packet = framePacket(2, Data([0xAB, 0xCD]))
    guard packet == Data([0, 0, 0, 3, 2, 0xAB, 0xCD]) else { throw HostError.message("Packet framing") }
    let converted = try annexB(Data([0, 0, 0, 2, 0x65, 0x11, 0, 0, 0, 1, 0x06]), lengthBytes: 4)
    guard converted == Data([0, 0, 0, 1, 0x65, 0x11, 0, 0, 0, 1, 0x06]) else { throw HostError.message("Annex B conversion") }
    for invalid in [Data([0, 0, 0]), Data([0, 0, 0, 9, 0x01]), Data([0, 0, 0, 0])] {
        do { _ = try annexB(invalid, lengthBytes: 4); throw HostError.message("Invalid NAL was accepted") }
        catch HostError.message(let text) where text == "Invalid NAL was accepted" { throw HostError.message(text) }
        catch {}
    }
    let settings = try CaptureSettings([:]); let dims = settings.dimensions(3840, 2160)
    guard dims == (2560, 1440), settings.fps == 60, keyMap["MetaLeft"] == 55, keyMap["ArrowDown"] == 125 else {
        throw HostError.message("Settings/key map")
    }
    for invalid: [String: Any] in [["fps": 61], ["width": true], ["id": -1], ["bitrate": 0], ["fps": 3.5]] {
        do { _ = try CaptureSettings(invalid); throw HostError.message("Invalid settings accepted") }
        catch HostError.message(let text) where text == "Invalid settings accepted" { throw HostError.message(text) }
        catch {}
    }
    print("PASS: framing, Annex B conversion, malformed NAL rejection, 1440p sizing, limits, key map; no capture or input events")
}

@main
struct StandaloneHost {
static func main() {
if CommandLine.arguments.contains("--self-test") {
    do { try selfTest(); exit(0) }
    catch { fputs("Self-test failed: \(error)\n", stderr); exit(1) }
}
if CommandLine.arguments.contains("--self-test-encoder") {
    do {
        let writer = PacketWriter()
        let settings = try CaptureSettings(["width": 640, "fps": 30, "bitrate": 1_000_000])
        let capture = try CapturePipeline(writer: writer, settings: settings, id: 0, width: 640, height: 360)
        for index in 0..<10 {
            var buffer: CVPixelBuffer?
            let code = CVPixelBufferCreate(kCFAllocatorDefault, 640, 360, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer)
            guard code == kCVReturnSuccess, let buffer else { throw HostError.message("Synthetic pixel buffer failed") }
            CVPixelBufferLockBaseAddress(buffer, [])
            for plane in 0..<CVPixelBufferGetPlaneCount(buffer) {
                if let address = CVPixelBufferGetBaseAddressOfPlane(buffer, plane) {
                    memset(address, plane == 0 ? Int32(32 + index * 8) : 128,
                        CVPixelBufferGetBytesPerRowOfPlane(buffer, plane) * CVPixelBufferGetHeightOfPlane(buffer, plane))
                }
            }
            CVPixelBufferUnlockBaseAddress(buffer, [])
            if index == 5 { capture.requestKeyframe(reemit: false) }
            capture.queue.sync { capture.encode(buffer, at: CMTime(value: Int64(index), timescale: 30)) }
            usleep(35_000)
        }
        capture.requestKeyframe()
        capture.completeFrames(); capture.shutdown(); writer.flush(); exit(0)
    } catch { fputs("Synthetic encoder test failed: \(error)\n", stderr); exit(1) }
}
MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let host = Host()
    app.delegate = host
    let terminationQueue = DispatchQueue(label: "jarvis.signals")
    signal(SIGTERM, SIG_IGN); signal(SIGINT, SIG_IGN)
    let termSignal = DispatchSource.makeSignalSource(signal: SIGTERM, queue: terminationQueue)
    let intSignal = DispatchSource.makeSignalSource(signal: SIGINT, queue: terminationQueue)
    for source in [termSignal, intSignal] {
        source.setEventHandler { DispatchQueue.main.async { host.quit() } }; source.resume()
    }
    withExtendedLifetime([termSignal, intSignal]) { app.run() }
}
}
}
#endif
