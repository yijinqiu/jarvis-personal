# 贾维斯 · iPhone 与 iPad

`relay.example.com` 是部署示例，不是项目提供的公共服务。请先在仓库根目录配置自己控制的域名，并部署 HTTPS 中继：

```sh
python3 tools/configure.py your-relay.example.org
```

将示例参数换成自己的域名；路径保持 `/jarvis/`。脚本在 `build/configured/` 生成独立构建目录，不改动仓库源码。请使用 **`build/configured/apple/Jarvis.xcodeproj`** 构建 iOS App。App 启动直接打开编译时配置的入口，不提供运行时地址输入或服务器切换。Mac 主机和中继服务需要保持在线。

第一次使用时，新设备页面会显示 **8 位授权码**。在已授权手机的“设备与授权”中输入该码，核对设备并确认；也可在 Mac 上批准。首次还没有已授权手机时，由 Mac 批准。授权后日常直接打开；设备被撤销或存储被清除后需要重新授权。

## 安装原生版

工程支持 iOS 和 iPadOS 16 及以上，在 SwiftUI 窗口中加载固定入口的同一套界面。

1. 用完整 Xcode 打开配置脚本生成的 `build/configured/apple/Jarvis.xcodeproj`，在 Xcode 设置里登录自己的 Apple 账户。
2. 选择 Jarvis 应用目标，在 Signing & Capabilities 中选择自己的 Team，保留自动签名，将示例 Bundle Identifier `com.example.jarvis.mobile` 换成自己可用的唯一标识。仓库不含开发者 Team、签名证书或个人描述文件。
3. 连接并解锁设备，按提示信任这台 Mac，按系统要求启用开发者模式。选 iPhone 为运行目标并 Run，再选 iPad 运行一次。[Apple 真机运行指南](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices) · [开发者模式](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)
4. 启动“贾维斯”后直接进入固定入口，按网页提示完成设备授权。左上角“入口与授权说明”可查看只读地址和首次使用步骤；右上角可重新连接。查看说明不会更换或重新加载服务器。

也可用 Safari 打开同一地址，从“分享”菜单选择“添加到主屏幕”。如果系统显示“作为网页 App 打开”，将它打开。主屏幕版与原生版各自保存设备密钥，须分别授权。[iPhone 指南](https://support.apple.com/zh-cn/guide/iphone/iphea86e5236/ios) · [iPad 指南](https://support.apple.com/zh-cn/guide/ipad/ipad8f1f7a29/ipados)

## 连接范围

应用使用系统 TLS 校验。内嵌页面只接受配置域名的 HTTPS 443 来源及规范的 `/jarvis/` 路径，拒绝路径穿越、编码路径和未规范路径。原生语音、文件导出桥与远程资源同样受此限制；同来源的 UUID 本地 Blob 对象仅供预览，不可导航。设备凭证保存在该站点的 WebKit 持久化存储中，撤销请使用“设备与授权”。

实际点击 HTTPS 网站链接会交给外部 Safari 打开，包括主站的其他网页；它们不会留在内嵌页面，也不能使用贾维斯的原生桥。

## 语音、应用链接与文件

按住说话，松开后完成识别并整理为输入草稿；不会自动发送。可上滑或按 Escape 取消，也可恢复识别原文。录音最多 45 秒，离开页面或进入后台会停麦。原生版优先 Apple Speech，首次使用才请求麦克风和语音识别授权；支持时在设备上识别，否则界面提示可能使用 Apple 在线服务。“贾维斯”“米家”“Mac mini”等场景词辅助识别，准确率仍需真机验证。

主屏幕版在支持时将声音发送到家里的 Mac 识别，浏览器语音服务为备选。拒绝麦克风授权后可在系统或站点设置中恢复，也可使用系统键盘听写。不会为了避免询问而常驻录音。实现说明见 [VOICE.md](VOICE.md)。

可信主页面中的链接可打开这台设备上的米家 `mihome://`、微信 `weixin://`，两者均不接受任何额外参数。苹果快捷指令需先在本机配置好，只允许 `shortcuts://run-shortcut?name=…` 且仅一个 `name` 参数；不转发文本、文件或回调。以上均须实际点按链接，不会随页面自动启动。执行效果及确认步骤由该设备上的应用决定，不代表已自动接入所有米家设备。

下载时主页面将文件名和内容交给原生文件选择器，选择位置确认即可保留副本，单文件上限 32 MiB。远程桌面视频解码取决于设备支持。

部署并验收自己的中继后，可以先用 Safari 添加到主屏幕。离线语法和边界测试不替代完整 iOS 编译与真机验证；构建需要 Xcode。部署者应在自己的设备上验证直接启动、首次授权、重连、关闭重开后的身份恢复、麦克风授权与取消、快捷指令、文件导出及撤销设备后的拒绝访问。
