import SwiftUI
import WatchKit
import UserNotifications

private let mint = Color(red: 0.40, green: 0.94, blue: 0.85)
private let lilac = Color(red: 0.70, green: 0.63, blue: 1)

@main
struct JarvisWatchApp: App {
    @WKApplicationDelegateAdaptor private var delegate: WatchDelegate

    var body: some Scene {
        WindowGroup {
            NavigationStack {
                Dashboard(requestToken: delegate.requestToken) { outcome in
                    WKInterfaceDevice.current().play(outcome == .completed ? .success : .failure)
                }
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        HStack(spacing: 4) {
                            Image("Robot").interpolation(.none).resizable().frame(width: 17, height: 17)
                                .clipShape(RoundedRectangle(cornerRadius: 4)).accessibilityHidden(true)
                            Text("JARVIS").font(.system(size: 11, weight: .heavy, design: .rounded))
                                .tracking(1).foregroundStyle(mint)
                        }
                    }
                }
            }.tint(mint)
        }
    }
}

@MainActor
final class WatchDelegate: NSObject, WKApplicationDelegate, UNUserNotificationCenterDelegate {
    private var waiting: CheckedContinuation<Data, Error>?
    private var timeout: Task<Void, Never>?

    func applicationDidFinishLaunching() {
        UNUserNotificationCenter.current().delegate = self
    }

    func requestToken() async throws -> Data {
        guard waiting == nil else { throw WatchError.busy }
        return try await withCheckedThrowingContinuation { continuation in
            waiting = continuation
            timeout = Task {
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                finish(.failure(WatchError.offline))
            }
            WKApplication.shared().registerForRemoteNotifications()
        }
    }

    private func finish(_ result: Result<Data, Error>) {
        timeout?.cancel()
        waiting?.resume(with: result)
        waiting = nil
    }

    func didRegisterForRemoteNotifications(withDeviceToken deviceToken: Data) { finish(.success(deviceToken)) }
    func didFailToRegisterForRemoteNotificationsWithError(_ error: Error) { finish(.failure(error)) }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                           withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }
}

private struct Dashboard: View {
    let requestToken: () async throws -> Data
    let feedback: (WatchStatus.Result.Outcome) -> Void
    @AppStorage("foregroundFeedback") private var foregroundFeedback = false
    @Environment(\.scenePhase) private var phase
    @State private var paired: Bool?
    @State private var invitation: Pairing?
    @State private var status: WatchStatus?
    @State private var message: String?
    @State private var alertMessage: String?
    @State private var updating = false
    @State private var refreshing = false
    @State private var renewed = false
    @State private var lastSync: Date?
    private var client: WatchClient { .shared }

    var body: some View {
        ScrollView {
            VStack(spacing: 7) {
                if paired == true {
                    TaskDial(status: status)
                    alerts
                } else if let invitation {
                    pairingCode(invitation)
                } else if paired == false {
                    Text("连接家里的 Mac").font(.headline)
                    Text("只同步任务数量、结果状态和时间。").font(.footnote).foregroundStyle(.secondary)
                    Button("获取配对码") { Task { await pair() } }
                        .buttonStyle(.borderedProminent).disabled(updating)
                } else if message == nil {
                    ProgressView()
                }
                if let message {
                    Text(message).font(.footnote).foregroundStyle(.orange)
                }
                if invitation == nil {
                    NavigationLink {
                        Commands()
                    } label: {
                        HStack {
                            Image(systemName: "waveform").foregroundStyle(lilac)
                            Text("抬腕口令")
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                    if paired != false {
                        Button { Task { await refresh() } } label: {
                            Label("刷新", systemImage: "arrow.clockwise")
                        }.disabled(refreshing || updating)
                    }
                }
            }
        }
        .task(id: phase) {
            lastSync = nil
            guard phase == .active else { return }
            while !Task.isCancelled {
                if invitation == nil { await refresh() }
                try? await Task.sleep(for: .seconds(12))
            }
        }
        .task(id: invitation?.secret) {
            guard let invitation else { return }
            await waitForApproval(invitation)
        }
    }

    private func pairingCode(_ item: Pairing) -> some View {
        VStack(spacing: 6) {
            Text("手表配对码").font(.footnote)
            Text("\(item.code.prefix(4)) \(item.code.suffix(4))")
                .font(.system(size: 27, weight: .bold, design: .monospaced))
                .foregroundStyle(mint).lineLimit(1).minimumScaleFactor(0.7)
            Text(item.fingerprint).font(.system(.caption2, design: .monospaced)).foregroundStyle(lilac)
            Text("在手机或 Mac 的「设备与授权」中授权新设备，核对指纹和手表权限。")
                .font(.footnote)
            Text(timerInterval: Date.distantPast...item.expires, countsDown: true)
                .monospacedDigit().foregroundStyle(.secondary)
            Button("取消") { invitation = nil; message = nil }
        }
    }

    @ViewBuilder private var alerts: some View {
        let on = status?.registered == true && status?.paused == false && status?.configured == true
        Group {
            if status?.configured == false {
                Toggle("前台轻触", isOn: $foregroundFeedback)
            } else {
                Toggle(isOn: Binding(get: { on }, set: { enabled in
                    Task { await changeAlerts(enabled) }
                })) {
                    Label("完成提醒", systemImage: on ? "bell.fill" : "bell")
                }
                .disabled(updating || status == nil)
            }
        }
        .font(.body.weight(.medium)).minimumScaleFactor(0.81)
        .padding(.horizontal, 10).frame(minHeight: 44)
        .background(.white.opacity(0.12), in: Capsule())
        if status?.configured == false {
            Text("Mac 未配置推送。仅在本页亮屏时，发现新结果会轻触手腕。").foregroundStyle(.secondary).font(.footnote)
        }
        if let alertMessage { Text(alertMessage).font(.footnote).foregroundStyle(.orange) }
    }

    private func pair() async {
        guard !updating else { return }
        updating = true
        defer { updating = false }
        message = nil
        do { invitation = try await client.requestPairing() }
        catch { message = error.localizedDescription }
    }

    private func waitForApproval(_ item: Pairing) async {
        do {
            while Date.now < item.expires {
                try await Task.sleep(for: .milliseconds(2500))
                do {
                    if try await client.collect(item) {
                        invitation = nil
                        paired = true
                        message = nil
                        // Changing the task ID cancels this polling task.
                        Task { await refresh() }
                        return
                    }
                    message = nil
                } catch is URLError {
                    try Task.checkCancellation()
                    message = "正在重连…"
                }
            }
            throw WatchError.expired
        } catch {
            guard !Task.isCancelled else { return }
            invitation = nil
            message = error.localizedDescription
        }
    }

    private func refresh() async {
        guard !refreshing, !updating else { return }
        refreshing = true
        defer { refreshing = false }
        do {
            paired = try client.paired
            guard paired == true else { return }
            let started = Date.now
            let next = try await client.perform(.status)
            guard !Task.isCancelled, !updating else { return }
            if !next.configured, foregroundFeedback, phase == .active, let lastSync,
               let event = next.latest, event.date > lastSync, event != status?.latest {
                feedback(event.status)
            }
            lastSync = started
            status = next
            message = nil
            if next.registered && next.configured && !renewed {
                await changeAlerts(true, renewOnly: true)
            }
        } catch {
            guard !Task.isCancelled else { return }
            status = nil
            if case WatchError.missing = error { paired = false; renewed = false }
            message = error.localizedDescription
        }
    }

    private func changeAlerts(_ enabled: Bool, renewOnly: Bool = false) async {
        guard !updating else { return }
        updating = true
        defer { updating = false }
        alertMessage = nil
        do {
            if enabled {
                renewed = true
                let center = UNUserNotificationCenter.current()
                let settings = await center.notificationSettings()
                if settings.authorizationStatus == .notDetermined && !renewOnly {
                    _ = try await center.requestAuthorization(options: [.alert, .sound])
                }
                let permission = await center.notificationSettings().authorizationStatus
                guard permission == .authorized || permission == .provisional else {
                    alertMessage = "请在系统设置中允许贾维斯发送通知。"
                    if status?.registered == true && status?.paused == false { _ = try await client.perform(.pause) }
                    status = try await client.perform(.status)
                    return
                }
                let token = try await requestToken()
                let state = try await client.perform(.register, deviceToken: token)
                if state.paused && !renewOnly { _ = try await client.perform(.resume) }
            } else {
                _ = try await client.perform(.pause)
            }
            status = try await client.perform(.status)
        } catch {
            alertMessage = "提醒设置未确认。请检查网络、手表推送签名和 Mac 配置后重试。"
        }
    }
}

private struct TaskDial: View {
    let status: WatchStatus?
    var body: some View {
        HStack(spacing: 10) {
            ZStack {
                Circle().stroke(mint.opacity(0.20), lineWidth: 2.5)
                ForEach([0.0, 0.5], id: \.self) { start in
                    Circle().trim(from: start, to: start + 0.21)
                        .stroke(mint, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                }
                Circle().inset(by: 5).stroke(mint.opacity(0.7), style: StrokeStyle(lineWidth: 2, dash: [0.8, 4]))
                Text(status?.active.map(String.init) ?? "–")
                    .font(.system(size: 34, weight: .semibold, design: .rounded))
                    .foregroundStyle(mint).lineLimit(1).minimumScaleFactor(0.5).padding(9)
                    .contentTransition(.numericText())
            }.frame(width: 60, height: 60)
            VStack(alignment: .leading, spacing: 4) {
                Text(status?.active == nil ? "待同步" : "进行中").font(.headline)
                if let last = status?.latest {
                    HStack(spacing: 3) {
                        Image(systemName: last.status == .completed ? "checkmark.circle" : "exclamationmark.circle")
                            .foregroundStyle(last.status == .completed ? mint : Color.orange)
                        Text(last.date, style: .time)
                        Text(last.label)
                    }.font(.caption2).foregroundStyle(.secondary).minimumScaleFactor(0.72)
                } else {
                    Text("暂无最近结果").font(.caption2).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(status?.summary ?? "正在同步任务")
    }
}

private struct Commands: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("在手表「设置 → Siri」中打开「抬腕对话」。").font(.footnote).foregroundStyle(.secondary)
                Text("查看贾维斯任务进度").foregroundStyle(mint)
                Text("暂停贾维斯任务提醒")
                Text("恢复贾维斯任务提醒")
                Divider()
                Text("打开亲邻开门").foregroundStyle(lilac)
                Text("先安装官方手表 App。请 Siri 打开它，点选物业已授权的单元门。可能需要开通手表服务。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }.navigationTitle("抬腕口令")
    }
}
