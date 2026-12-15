import SwiftUI
import WebKit

struct JarvisWebView: UIViewControllerRepresentable {
    let origin: PrivateOrigin
    func makeUIViewController(context: Context) -> PortalController { PortalController(origin) }
    func updateUIViewController(_ controller: PortalController, context: Context) {}
    static func dismantleUIViewController(_ controller: PortalController, coordinator: ()) {
        controller.disconnect()
    }
}

@MainActor
final class PortalController: UIViewController, WKNavigationDelegate, WKUIDelegate,
                              WKScriptMessageHandlerWithReply, UIDocumentPickerDelegate {
    private let origin: PrivateOrigin
    private let browser: WKWebView
    private let spinner = UIActivityIndicatorView(style: .large)
    private let notice = UILabel()
    private var disconnected = false
    private var temporaryDirectory: URL?
    private var exportReply: (@MainActor (Any?, String?) -> Void)?
    private lazy var speech = SpeechBridge { [weak self] event in
        guard let self, !self.disconnected, self.origin.accepts(self.browser.url),
              UIApplication.shared.applicationState == .active else { return }
        self.browser.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('jarvis-voice', {detail: event}))",
            arguments: ["event": event], in: nil, in: .page, completionHandler: nil
        )
    }

    init(_ origin: PrivateOrigin) {
        self.origin = origin
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default() // Keep the device's IndexedDB key between launches.
        config.allowsInlineMediaPlayback = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        browser = WKWebView(frame: .zero, configuration: config)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.055, green: 0.047, blue: 0.102, alpha: 1)
        browser.isOpaque = false
        browser.allowsLinkPreview = false
        browser.navigationDelegate = self
        browser.uiDelegate = self
        let content = browser.configuration.userContentController
        content.addScriptMessageHandler(self, contentWorld: .page, name: "jarvisSave")
        content.addScriptMessageHandler(self, contentWorld: .page, name: "jarvisSpeech")
        notice.numberOfLines = 0
        notice.textAlignment = .center
        notice.font = .preferredFont(forTextStyle: .body)
        for child in [browser, notice, spinner] as [UIView] {
            child.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(child)
        }
        let area = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            browser.leadingAnchor.constraint(equalTo: area.leadingAnchor),
            browser.trailingAnchor.constraint(equalTo: area.trailingAnchor),
            browser.topAnchor.constraint(equalTo: area.topAnchor),
            browser.bottomAnchor.constraint(equalTo: area.bottomAnchor),
            spinner.centerXAnchor.constraint(equalTo: area.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: area.centerYAnchor),
            notice.leadingAnchor.constraint(equalTo: area.leadingAnchor, constant: 24),
            notice.trailingAnchor.constraint(equalTo: area.trailingAnchor, constant: -24),
            notice.centerYAnchor.constraint(equalTo: area.centerYAnchor),
        ])
        spinner.startAnimating()
        WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "JarvisLocal", encodedContentRuleList: origin.resourceRules
        ) { [weak self] rules, _ in
            guard let self, !self.disconnected else { return }
            guard let rules else {
                self.failed("无法启用站点限制，请重新连接。")
                return
            }
            content.add(rules)
            self.browser.load(URLRequest(url: self.origin.url, timeoutInterval: 20))
        }
    }

    func disconnect() {
        disconnected = true
        browser.configuration.userContentController.removeScriptMessageHandler(
            forName: "jarvisSave", contentWorld: .page
        )
        browser.configuration.userContentController.removeScriptMessageHandler(forName: "jarvisSpeech", contentWorld: .page)
        speech.disconnect()
        browser.stopLoading()
        browser.navigationDelegate = nil
        browser.uiDelegate = nil
        finishExport("连接已关闭")
    }

    private func failed(_ message: String) {
        spinner.stopAnimating()
        browser.isHidden = true
        notice.text = message
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        if let website = externalWebsite(for: action, in: webView) {
            // Keep external content outside the trusted view and its download bridge.
            // No WKWebView is created and no request headers or cookies are forwarded.
            decisionHandler(.cancel)
            UIApplication.shared.open(website, options: [:], completionHandler: nil)
            return
        }
        let allowed = action.targetFrame?.isMainFrame == true && origin.accepts(action.request.url)
        if allowed { speech.cancel() }
        decisionHandler(allowed ? .allow : .cancel)
    }

    private func externalWebsite(for action: WKNavigationAction, in webView: WKWebView) -> URL? {
        // Only a link activation from our visible, trusted main document can leave the App.
        // Redirects, non-link navigation, forms, subframes, downloads and custom schemes
        // continue through the existing deny-by-default navigation policy below.
        guard webView === browser, webView.window != nil,
              UIApplication.shared.applicationState == .active,
              action.navigationType == .linkActivated,
              (action.targetFrame == nil || action.targetFrame?.isMainFrame == true),
              !action.shouldPerformDownload, action.request.httpMethod == "GET",
              trusted(action.sourceFrame), origin.accepts(action.sourceFrame.request.url),
              let url = action.request.url, !origin.accepts(url),
              url.absoluteString.utf8.count <= 4096,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.user == nil, parts.password == nil else { return nil }
        if parts.scheme?.lowercased() == "https", let host = parts.host, !host.isEmpty { return url }
        return PrivateOrigin.applicationURL(url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        let allowed = response.isForMainFrame && origin.accepts(response.response.url)
            && response.response.mimeType == "text/html"
        decisionHandler(allowed ? .allow : .cancel)
        if !allowed && response.isForMainFrame { failed("主机返回了无法打开的页面，请检查连接地址。") }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        spinner.stopAnimating()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled {
            failed("连接失败。请检查网络、家里的 Mac mini 和中继服务是否在线，然后点右上角重新连接。")
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        self.webView(webView, didFailProvisionalNavigation: navigation, withError: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        speech.cancel()
        failed("页面已停止，请点右上角重新连接。")
    }

    private func trusted(_ frame: WKFrameInfo) -> Bool {
        let source = frame.securityOrigin
        return !disconnected && frame.isMainFrame && origin.accepts(browser.url)
            && origin.accepts(frame.request.url)
            && origin.acceptsSecurityOrigin(scheme: source.protocol, host: source.host, port: source.port)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor () -> Void) {
        guard trusted(frame), presentedViewController == nil else { completionHandler(); return }
        let alert = UIAlertController(title: origin.host, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping @MainActor (String?) -> Void) {
        guard trusted(frame), presentedViewController == nil else { completionHandler(nil); return }
        let alert = UIAlertController(title: origin.host, message: prompt, preferredStyle: .alert)
        alert.addTextField { field in field.text = defaultText }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "确认", style: .default) { [weak alert] _ in
            completionHandler(alert?.textFields?.first?.text)
        })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping @MainActor (Bool) -> Void) {
        guard trusted(frame), presentedViewController == nil else { completionHandler(false); return }
        let alert = UIAlertController(title: origin.host, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确认", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    // The authenticated page passes the bytes it already fetched. No token,
    // second network request, or unrestricted URL opener crosses this bridge.
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        if message.name == "jarvisSpeech" {
            guard message.webView === browser, trusted(message.frameInfo), view.window != nil,
                  let body = message.body as? [String: Any] else {
                replyHandler(nil, "语音仅允许已连接的主页面使用"); return
            }
            speech.receive(body, reply: replyHandler)
            return
        }
        let limit = 32 * 1024 * 1024
        guard message.name == "jarvisSave", message.webView === browser, trusted(message.frameInfo),
              exportReply == nil, presentedViewController == nil,
              let body = message.body as? [String: String],
              let name = body["name"], !name.isEmpty, !name.hasPrefix("."), name.utf8.count <= 255,
              name.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\:").union(.controlCharacters)) == nil,
              let payload = body["base64"], payload.utf8.count <= 4 * ((limit + 2) / 3) else {
            replyHandler(nil, "无法导出此文件")
            return
        }
        exportReply = replyHandler
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        temporaryDirectory = directory
        let file = directory.appendingPathComponent(name)
        Task {
            let written = await Task.detached(priority: .userInitiated) {
                guard let bytes = Data(base64Encoded: payload), bytes.count <= limit else { return false }
                do {
                    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
                    try bytes.write(to: file, options: [.withoutOverwriting, .completeFileProtection])
                    return true
                } catch { return false }
            }.value
            guard !disconnected else {
                try? FileManager.default.removeItem(at: directory)
                return
            }
            guard written, presentedViewController == nil, view.window != nil else {
                finishExport("无法准备导出，请重试")
                return
            }
            let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
            picker.delegate = self
            present(picker, animated: true)
        }
    }

    private func finishExport(_ error: String? = nil) {
        if let temporaryDirectory { try? FileManager.default.removeItem(at: temporaryDirectory) }
        temporaryDirectory = nil
        exportReply?(nil, error)
        exportReply = nil
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finishExport("已取消保存")
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finishExport()
    }
}
