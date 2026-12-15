import AppKit
import WebKit

@main
final class JarvisApp: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    var window: NSWindow!
    var browser: WKWebView!
    private let splash = NSView()
    var process = Process()
    let channel = Pipe()
    let input = Pipe()
    var buffer = Data()
    var terminating = false
    private var desktop: Host?

    static func main() {
        let app = NSApplication.shared
        let controller = JarvisApp()
        app.delegate = controller
        app.setActivationPolicy(.regular)
        withExtendedLifetime(controller) { app.run() }
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let main = NSMenu()
        main.addItem(withTitle: "显示贾维斯", action: #selector(reveal), keyEquivalent: "1").target = self
        main.addItem(withTitle: "在浏览器中打开", action: #selector(external), keyEquivalent: "b").target = self
        main.addItem(.separator())
        main.addItem(withTitle: "退出贾维斯并停止服务", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(withTitle: "贾维斯", action: nil, keyEquivalent: "").submenu = main
        let edit = NSMenu(title:"编辑")
        for (name, selector, key) in [("撤销","undo:","z"),("剪切","cut:","x"),("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.addItem(withTitle: name, action: NSSelectorFromString(selector), keyEquivalent: key)
        }
        menu.addItem(withTitle:"编辑",action:nil,keyEquivalent:"").submenu = edit
        NSApp.mainMenu = menu
        let config = WKWebViewConfiguration()
        // This is the host window. Its private key lives only for this launch.
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "jarvisSave")
        browser = WKWebView(frame: .zero, configuration: config)
        browser.navigationDelegate = self
        browser.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x:0,y:0,width:1160,height:760),styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
        window.minSize = NSSize(width:740,height:520)
        window.title="贾维斯 · Mac mini"
        window.contentView=browser
        displayStartup()
        window.isReleasedWhenClosed=false
        window.center()
        reveal()
        let base = Bundle.main.resourceURL!.appendingPathComponent("service")
        var env=ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let paths = [home+"/.local/node-current/bin","/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS","/Applications/Codex.app/Contents/Resources","/opt/homebrew/bin","/usr/local/bin","/usr/bin","/bin","/usr/sbin","/sbin"]
        env["PATH"]=paths.joined(separator:":")
        env.removeValue(forKey:"NODE_OPTIONS")
        guard let exe = paths.map({$0+"/node"}).first(where:{FileManager.default.isExecutableFile(atPath:$0)}) else {
            error("请先安装 Node.js 24。");return
        }
        process.executableURL = URL(fileURLWithPath: exe)
        process.environment = env
        process.currentDirectoryURL = base
        process.arguments = ["server/start.mjs","--mac-ui","--inline-desktop"]
        process.standardOutput = channel
        process.standardInput = input
        channel.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let bytes = handle.availableData
            if bytes.isEmpty {handle.readabilityHandler=nil;return}
            DispatchQueue.main.async { self?.receive(bytes) }
        }
        process.terminationHandler = { [weak self] child in
            DispatchQueue.main.async {
                guard let self, !self.terminating else {return}
                if child.terminationStatus != 0 { self.error("本机服务启动失败，请检查端口和项目访问权限，或运行「启动贾维斯.command」查看详情。") }
                else { NSApp.terminate(nil) }
            }
        }
        do { try process.run() } catch { self.error("无法启动本机服务。") }
    }

    func displayStartup() {
        splash.frame=browser.bounds
        splash.autoresizingMask=[.width,.height]
        splash.wantsLayer=true
        splash.layer?.backgroundColor=NSColor(srgbRed:0.043,green:0.051,blue:0.110,alpha:1).cgColor
        browser.addSubview(splash)
        let logo=NSImageView(image: NSApp.applicationIconImage)
        logo.imageScaling = .scaleProportionallyUpOrDown
        logo.widthAnchor.constraint(equalToConstant: 96).isActive=true
        logo.heightAnchor.constraint(equalToConstant: 96).isActive=true
        let title=NSTextField(labelWithString:"J A R V I S")
        title.font=NSFont.monospacedSystemFont(ofSize:24,weight:.bold)
        title.textColor=NSColor(srgbRed:0.46,green:0.98,blue:0.87,alpha:1)
        let status=NSTextField(labelWithString:"正在启动本机服务…")
        status.font=NSFont.systemFont(ofSize:15)
        status.textColor=NSColor(srgbRed:0.78,green:0.81,blue:0.94,alpha:1)
        let items=NSStackView(views:[logo,title,status])
        items.orientation = .vertical
        items.alignment = .centerX
        items.spacing=16
        items.translatesAutoresizingMaskIntoConstraints=false
        splash.addSubview(items)
        NSLayoutConstraint.activate([items.centerXAnchor.constraint(equalTo:splash.centerXAnchor),
                                     items.centerYAnchor.constraint(equalTo:splash.centerYAnchor)])
        DispatchQueue.main.asyncAfter(deadline:.now()+8) { [weak status] in
            status?.stringValue="仍在启动。若 macOS 提示访问「文稿」，请在 Mac 上处理。"
        }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        splash.removeFromSuperview()
    }
    func receive(_ bytes:Data) {
        buffer.append(bytes)
        while let pos=buffer.firstIndex(of:10) {
            let line=String(decoding:buffer[..<pos],as:UTF8.self)
            buffer.removeSubrange(...pos)
            // The service writes only the host bootstrap URL and framed desktop
            // commands. Binary video/status packets travel back on its private stdin.
            if line.hasPrefix("desktop\t") {
                guard !terminating, line.utf8.count <= 65546,
                      let command = try? JSONSerialization.jsonObject(with: Data(line.dropFirst(8).utf8)) as? [String:Any] else {continue}
                if desktop == nil, command["type"] as? String == "attach" {
                    let host = Host(output: input.fileHandleForWriting.fileDescriptor)
                    desktop = host
                    host.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
                } else {
                    desktop?.handle(command)
                }
                continue
            }
            guard line.hasPrefix("http://127.0.0.1:47832/#host="),let url=URL(string:line) else {continue}
            if browser.url != nil { NSWorkspace.shared.open(url) }
            else { browser.load(URLRequest(url:url)) }
        }
    }
    func local(_ url:URL?)->Bool {
        url?.scheme=="http" && url?.host=="127.0.0.1" && url?.port==47832
    }
    @objc func reveal() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
    }
    @objc func external(){
        guard process.isRunning else{return}
        let other=Process()
        other.executableURL=process.executableURL
        other.environment=process.environment
        other.currentDirectoryURL=process.currentDirectoryURL
        other.arguments=["server/start.mjs"]
        try? other.run()
    }
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows flag:Bool)->Bool {reveal();return true}
    func applicationWillTerminate(_ notification: Notification) {
        terminating=true
        desktop?.hostWillExit()
        input.fileHandleForWriting.closeFile()
        if process.isRunning {process.terminate()}
    }
    func error(_ message:String) {
        let alert=NSAlert()
        alert.messageText=message
        alert.runModal()
        NSApp.terminate(nil)
    }
    func webView(_ webView:WKWebView, decidePolicyFor action:WKNavigationAction, decisionHandler:@escaping(WKNavigationActionPolicy)->Void) {
        if let url=action.request.url,url.scheme=="https",url.host != nil,url.user == nil,url.password == nil,
           webView === browser, local(webView.url), action.sourceFrame.isMainFrame, local(action.sourceFrame.request.url),
           action.targetFrame == nil, action.navigationType == .linkActivated {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(local(action.request.url) ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        guard webView === browser, local(webView.url), frame.isMainFrame, local(frame.request.url),
              origin.protocol == "http", origin.host == "127.0.0.1", origin.port == 47832, type == .microphone
        else { decisionHandler(.deny); return }
        decisionHandler(.prompt)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard local(frame.request.url),frame.isMainFrame else {completionHandler(false);return}
        let alert=NSAlert()
        alert.messageText=message
        alert.addButton(withTitle:"继续");alert.addButton(withTitle:"取消")
        alert.beginSheetModal(for:window){ completionHandler($0 == .alertFirstButtonReturn) }
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard local(frame.request.url),frame.isMainFrame else {completionHandler(nil);return}
        let panel=NSOpenPanel()
        panel.beginSheetModal(for:window){ completionHandler($0 == .OK ? panel.urls:nil) }
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard local(message.frameInfo.request.url),message.frameInfo.isMainFrame,
              let value=message.body as? [String:String],let name=value["name"],
              let b64=value["base64"],b64.count<45000000,let bytes=Data(base64Encoded:b64) else{return}
        let panel=NSSavePanel()
        panel.nameFieldStringValue=(name as NSString).lastPathComponent
        panel.beginSheetModal(for:window){ result in
            guard result == .OK,let url=panel.url else{return}
            do{try bytes.write(to:url,options:.atomic)}catch{NSApp.presentError(error)}
        }
    }
}
