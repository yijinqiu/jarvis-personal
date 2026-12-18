import AppIntents

private func performWatchAction(_ action: WatchClient.Action) async -> IntentDialog {
    do {
        let state = try await WatchClient.shared.perform(action)
        switch action {
        case .status: return "\(state.summary)"
        case .pause where state.paused: return "这块手表已暂停任务提醒。"
        case .resume where state.registered && !state.paused && state.configured:
            return "这块手表已恢复任务提醒。"
        default: return "请在手表上检查提醒设置。"
        }
    } catch let error as WatchError {
        return "\(error.localizedDescription)"
    } catch {
        return "暂时连不上贾维斯，请稍后再试。"
    }
}

struct CheckTasks: AppIntent {
    static var title: LocalizedStringResource = "查看任务进度"
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: await performWatchAction(.status))
    }
}

struct PauseTaskAlerts: AppIntent {
    static var title: LocalizedStringResource = "暂停任务提醒"
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: await performWatchAction(.pause))
    }
}

struct ResumeTaskAlerts: AppIntent {
    static var title: LocalizedStringResource = "恢复任务提醒"
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: await performWatchAction(.resume))
    }
}

struct JarvisWatchShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: CheckTasks(),
                    phrases: ["查看\(.applicationName)任务进度", "\(.applicationName)还有几个任务"],
                    shortTitle: "任务进度", systemImageName: "checklist")
        AppShortcut(intent: PauseTaskAlerts(),
                    phrases: ["暂停\(.applicationName)任务提醒"],
                    shortTitle: "暂停任务提醒", systemImageName: "bell.slash")
        AppShortcut(intent: ResumeTaskAlerts(),
                    phrases: ["恢复\(.applicationName)任务提醒"],
                    shortTitle: "恢复任务提醒", systemImageName: "bell")
    }
}
