import CoreGraphics
import Darwin

// A read-only probe. The active display list omits sleeping displays. Ask
// for all online displays and never treat an empty list as a sleeping Mac.
func onlineDisplays() -> [CGDirectDisplayID]? {
    var count: UInt32 = 0
    guard CGGetOnlineDisplayList(0, nil, &count) == .success, (1...32).contains(count) else { return nil }
    var ids = [CGDirectDisplayID](repeating: kCGNullDirectDisplay, count: Int(count))
    guard CGGetOnlineDisplayList(count, &ids, &count) == .success,
          count == ids.count, !ids.contains(kCGNullDirectDisplay), Set(ids).count == ids.count else { return nil }
    return ids.sorted()
}

func snapshot() -> String? {
    guard let ids = onlineDisplays() else { return nil }
    var values = [String]()
    for id in ids {
        guard CGDisplayIsOnline(id) != 0 else { return nil }
        let asleep = CGDisplayIsAsleep(id) != 0
        // An online but inactive display may be reconfiguring. A mirror
        // can legitimately be inactive while its source is on.
        guard asleep || CGDisplayIsActive(id) != 0 || CGDisplayIsInMirrorSet(id) != 0 else { return nil }
        values.append("\(id):\(asleep ? "off" : "on")")
    }
    guard onlineDisplays() == ids else { return nil }
    return values.joined(separator: ",")
}

guard CommandLine.arguments.count == 1, let result = snapshot() else { exit(1) }
print(result)
