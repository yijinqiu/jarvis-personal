# 腕上贾维斯

如果只想接收任务提醒，可在 iPhone 上把贾维斯[添加到主屏幕](README.md)，打开任务提醒并允许通知。手表能否收到转发取决于系统和通知设置。这条路径无需 Xcode。

[打开离线交互预览](WatchPreview.html) · [Xcode 工程](Jarvis.xcodeproj) · [签名设置](Watch/Watch.xcconfig)

预览文件用浏览器打开即可。点「完成提醒」模拟一项任务结束，再点「查看进度」看运行数量变化。还可模拟 Siri 查询和暂停提醒。所有数字都是示例，页面不会连接 Mac、录音或开门。

## 单元门可以先试

如果小区使用的是深圳市亲邻科技的[亲邻开门](https://apps.apple.com/cn/app/id1499803862)，可以单独使用它的手表版，无需先安装贾维斯。

1. 在 iPhone 确认已获得物业授权，在 Apple Watch 安装亲邻开门，检查手表能否看到对应单元门。商店列有手表开门内购。
2. 在手表「设置 → Siri」打开[抬腕对话](https://support.apple.com/zh-cn/guide/watch/apd02f71f945/watchos)。抬腕对 Siri 说 **“打开亲邻开门 App”**。在官方 App 核对并点选单元门。也可以按住数码表冠再说。[用 Siri 打开手表 App](https://support.apple.com/zh-cn/guide/watch/apd30bcf523b/27/watchos/27)
3. 要用口令「打开单元门」，在 iPhone「快捷指令」点「＋」→「搜索操作」→「App」，找「亲邻开门」。如果只有系统的「打开 App」，语音只能启动应用。如果厂商提供能选择具体门的开门动作，选中已获授权的单元门，将快捷指令命名为 **打开单元门**，在「详细信息」开启[在 Apple Watch 上显示](https://support.apple.com/zh-cn/guide/shortcuts/apd5888b0858/ios)。保留系统或厂商的确认步骤。[部分 iPhone 快捷指令不支持手表](https://support.apple.com/zh-cn/guide/watch/apd99050d435/watchos)，请到门前再试，避免远程误开。

公开资料尚未确认该 App 提供指定单元门的 Siri 动作。贾维斯手表版只显示口令说明，不代管门禁凭据，也不发送开门请求。开门结果以官方应用和现场为准。

## 安装并配对

1. 先按[部署说明](../README.md)为自己的中继域名生成构建目录，部署 HTTPS 中继并[更新 Mac 主程序](../native/README.md)。确认 Mac 在线。无需安装 iPhone 原生版贾维斯。
2. 安装与手表系统兼容的完整 [Xcode](https://developer.apple.com/cn/xcode/system-requirements)，首次启动时安装 watchOS 组件。打开构建目录中的 `apple/Jarvis.xcodeproj`。
3. 为 `Jarvis Watch` 和 `Jarvis Watch Container` 选择同一签名团队。在生成目录的 `apple/Watch/Watch.local.xcconfig` 中设置自己的标识和团队，例如下方模板。将两个示例值换成自己的配置。此文件仅在本机使用，请勿提交到仓库。

   ```xcconfig
   JARVIS_WATCH_BASE_ID = org.example.jarvis.watch
   DEVELOPMENT_TEAM = YOUR_TEAM_ID
   ```

4. 解锁手表，将配对的 iPhone 用线接入 Mac，按提示信任设备。必要时在手机和手表「设置 → 隐私与安全性」中开启[开发者模式](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)，重启确认。回到 Xcode，选 **Jarvis Watch** 和运行 watchOS 10 或更高版本的真表，按 ⌘R 安装。Jarvis Watch Container 仅用于打包。[Apple 真机运行指南](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)
5. 表上点「获取配对码」。3 分钟内在 Mac 主窗口或有审批权的 iPhone 打开「设备与授权 → 授权新设备」，输入手表的 8 位号码。确认地址、设备名称、指纹和**手表权限**后授权。若显示「控制权限」，不要批准，先检查 Mac 版本和申请来源。
6. 配对后抬腕说 **“查看贾维斯任务进度”**。也可说“贾维斯还有几个任务”。首次打开时检查网络和 Siri 语言，系统要求验证时请解锁手表。手表声控使用 Apple 的 App Shortcuts，贾维斯不在后台监听麦克风。

[免费个人团队](https://developer.apple.com/cn/help/account/basics/about-your-developer-account/)用于自测，签名有效期 7 天，到期需重新运行安装。先保留推送配置注释即可体验查进度和前台轻触。后台提醒另需支持[手表推送](https://developer.apple.com/cn/help/account/reference/supported-capabilities-watchos)的开发团队及 APNs 配置。

手表仅通过构建时指定的 HTTPS 入口登录，仓库模板为 `https://relay.example.com/jarvis/`。密钥存于本表钥匙串。手表看到的是**各设备首页临时任务和已授权工作台主任务的运行总数、最近一项的成败与时间**。不包含其他工作区、任务正文、文件或指令。它只能管理自己的提醒，不具备远控、下发任务、审批或管理权限。丢失手表可在「设备与授权」中撤销，重新配对前先移除旧记录。中继仍按项目原有方式终止 HTTPS，需信任中继。

## 任务完成提醒

- **前台轻触**适合先体验。Mac 未配置推送时，打开表上的「前台轻触」，保持手表亮屏且贾维斯在前台。约每 12 秒刷新一次，首次同步建立基准，此后发现较新的完成或失败结果时给一次触感。多个结果可能合并。后台不会轮询。
- **后台推送**需要下面的 APNs 配置。首次使用在手表打开「完成提醒」并允许系统通知。之后可抬腕说 **“暂停贾维斯任务提醒”** 或 **“恢复贾维斯任务提醒”**。这些口令只控制本表已注册的推送。关闭表上的开关会暂停推送。撤销设备授权会移除这个令牌。
- 提醒只显示「任务已完成」或「任务未完成」及查看结果的提示。原设备可查首页任务结果，手机或 Mac 工作台可查获授权的会话。完成指本轮执行结束，请核对实际产出。取消、排队、失去连接或状态过期均不会触发成功提醒。
- 首页临时任务和主机持有的轮次使用明确的结束事件。另一个桌面进程中的已授权主任务依赖兼容的本地 Codex 状态索引和轮次记录。开启推送后，Mac 约每 15 秒检查最近 90 秒内的记录，每次最多取最新 100 条，按会话与轮次去重。缺少明确记录、主机离线或较长延迟都可能漏报。手表查询也会检查近期记录。最近一次结果在主机内存中最多保留 30 分钟，主机重启或调整项目授权会清空。

### 配置后台推送

1. 在 Apple 开发者账户中为手表 App ID 启用 Push Notifications，确认签名团队支持该能力。将 [Watch.xcconfig](Watch/Watch.xcconfig) 中的 `CODE_SIGN_ENTITLEMENTS[sdk=watchos*] = Watch/Push.entitlements` 复制到本机的 `Watch.local.xcconfig` 并去掉注释，更新签名并重装手表 App。推送目标为手表应用，Bundle ID 为 `<JARVIS_WATCH_BASE_ID>.watchkitapp`。[Apple 手表通知指南](https://developer.apple.com/documentation/watchos-apps/enabling-and-receiving-notifications)
2. 将对应环境的 [APNs 签名私钥](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns) 放入 Mac 的 `~/Library/Application Support/JarvisControl/`，文件名为 `watch-apns.p8`。在同目录创建 `watch-apns.json`，将下面的示例值替换为实际 Team ID、Key ID、手表 Bundle ID 和环境。开发签名通常使用 `sandbox`，发行签名使用 `production`，以最终签名中的推送环境为准。

```json
{
  "teamId": "TEAM123456",
  "keyId": "KEY1234567",
  "topic": "org.example.jarvis.watch.watchkitapp",
  "environment": "sandbox"
}
```

3. 两个文件须归当前用户所有且不与他人共享，不能是链接。密钥勿放入仓库或发送给其他人。在该状态目录中执行 `chmod 600 watch-apns.json watch-apns.p8`。等任务结束后退出并重启 Mac 主程序，重新打开手表应用。缺少文件、权限不符或密钥无法解析时只提供前台轻触。
4. 允许通知后，使用一条无敏感内容的短任务验证成功提醒。再检查暂停、恢复和撤销。推送从 Mac 直接交给 Apple，15 分钟后过期。是否送达及触感还受网络、专注模式和系统通知设置影响。[Apple 推送请求](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)

## 本地验证

在构建目录运行 `npm test` 和 `sh apple/Tests/check-watch.sh`。这些测试使用合成数据、临时密钥和内存中的推送服务，不会向真实设备发通知。安装完整 Xcode 后可另行编译模拟器目标。

```sh
xcodebuild -project apple/Jarvis.xcodeproj -scheme 'Jarvis Watch' -configuration Debug \
  -destination 'generic/platform=watchOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

真机还需验证配对、解锁、中文 Siri 识别、前台轻触、后台推送、失联恢复和撤销。手表 App 不会把模拟数据作为真实状态显示。
