# 贾维斯 0.6.1 · macOS 主程序与桌面协议

正式应用安装在 `~/Applications/贾维斯.app`，最低 macOS 14。主程序标识为 `com.jarvis.personal.mac`。[MacWindow.swift](MacWindow.swift) 与 [JarvisHost.swift](JarvisHost.swift) 编译进同一可执行文件。主程序自己检查 macOS 隐私授权（TCC）、采集屏幕、编码 H.264 并处理键鼠。正式应用无需额外启动 JarvisHost。

## 主机使用与权限

1. 退出旧程序，打开新版贾维斯。进入「设备与授权 → 本机远控设置」，勾选「允许远程查看」，需要键鼠时再勾选「允许键鼠控制」。点「保存并申请系统权限…」。
2. 在 macOS「隐私与安全性」中找到 **贾维斯**，允许录屏，控制键鼠时另需辅助功能。若存在多个副本，菜单栏「显示当前贾维斯应用」可在访达定位实际运行的应用。授权后仍未生效时，按 ⌘Q 退出再重新打开，必要时重新添加当前应用。
3. 在「远程桌面权限」核对四项状态。允许查看且录屏已生效才可采集。键鼠还要求控制开关、辅助功能权限及正在传输的画面。已授权的控制端连接后先看画面，确认需要操作再点「开启控制」。

应用沿用 `com.jarvis.localhost` 偏好中的 `allowViewing` 与 `allowInput`，升级和重启后保留开关。系统权限单独检查，曾经给旧助手的授权不会由应用自动迁移。主程序默认使用本地临时签名，重新构建或改变签名后要再次检查授权。打包时可通过 `JARVIS_SIGN_IDENTITY` 指定本机已有的签名身份。

**两个系统开关明明已打开却显示未生效时**，先确认启动的是当前打包的 `贾维斯.app`。若 macOS 日志出现 `Failed to match existing code requirement`，旧版的授权可能没有匹配当前可执行文件。退出贾维斯后，分别在「录屏与系统录音」和「辅助功能」中只移除旧的「贾维斯」条目，用加号重新添加当前应用，重新批准并打开应用。不需要给 Node 或终端扩大权限。详见 [Apple 对本地签名和跨版本身份的说明](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/)。

菜单栏「停用全部远程访问」会停止画面、释放输入并清除两个远控开关。此操作针对远程桌面和依赖这两个开关的远程应用启动请求，工作台及文件服务仍可访问。要断开整个外网入口，请在「设备与授权」分别关闭已启用的自建中继和专网。手工终端隧道另按 Ctrl+C 停止。

关闭主窗口保留运行状态，点击 Dock 图标可重新打开。按 ⌘Q 退出应用会释放输入并终止服务。贾维斯不会自动唤醒休眠的 Mac 或解锁 FileVault。

## 应用控制

「电脑应用」还支持播放控制、音量、Safari 跳转和新建备忘录，见[示例](../README.md)。主程序已声明 Apple Events 用途。首次操作音乐、QuickTime 或备忘录可能需要在 Mac 本机批准对应的「自动化」访问。录屏和辅助功能授权不包含这项权限。若超时或拒绝，请先查看目标应用的实际状态。

## 打包版和开发版

中继模式先按[部署说明](../relay/README.md)生成副本并进入 `build/configured/`，仅用专网时在源码根目录操作。请确保图形应用能从 `~/.local/node-current/bin`、`/opt/homebrew/bin` 或 `/usr/local/bin` 找到 Node.js 24。默认将应用生成到 `build/`，请勿直接向运行中的应用打包。

同一 Mac 用户下，不同源码副本共享 `~/Library/Application Support/JarvisControl/` 里的设备授权、控制套接字和可选中继凭据，也共享远控偏好。新建构建目录不会隔离运行数据。测试另一套配置时，请使用独立 macOS 用户，避免同时运行多个主机。

```sh
npm ci --ignore-scripts
sh native/package-mac.sh
```

1. 在访达中打开个人应用程序文件夹（⇧⌘G 输入 `~/Applications`，若没有则在个人主目录创建 `Applications`）。更新前先保存草稿，等贾维斯管理的任务结束，按 ⌘Q 退出旧版。
2. 将 `build/贾维斯.app` 整包移到该文件夹，从新位置启动。后续更新仍使用同一安装位置，不要把应用链接回项目目录。
3. 如需管理贾维斯自身的代码，先在 Codex 中打开源码项目，再从已安装的应用启动服务，在「设备与授权 → 项目授权」勾选该项目并保存。工作台会排除运行目录及其上下级目录，直接从源码或 `build/` 启动会让这个项目无法授权。任务结束后仍可在「工作台 → 会话」找到它。

- 打包版通过 `--mac-ui --inline-desktop` 启动 Node 服务。主窗口使用非持久 WKWebView，首次启动凭证只用于注册本次运行的窗口身份。本机管理服务绑定 `127.0.0.1:47832`。
- 外网默认使用 [自建中继](../relay/README.md)。Mac 主窗口启用后，中继服务绑定 `127.0.0.1:47834`，外部路径为 `https://relay.example.com/jarvis/`。使用 SSH 自动连接时无需手工启动隧道。另有独立的 [Tailscale 专网](../docs/tailscale.md) 选项。
- 双击 `启动贾维斯.command` 优先打开已安装的应用。若要调试源码，先完全退出已安装的应用，再运行 `./启动贾维斯.command --dev` 或 `npm start`。普通浏览器界面不支持开启中继。开发模式可使用独立的 `build/JarvisHost.app` 测试桌面协议，该调试应用与打包版的 TCC 身份不同。两者共用远控开关偏好，避免同时运行。

## 桌面协议

打包版的服务和桌面模块仅通过进程管道传输桌面命令和画面。Node 在标准输出发送带 `desktop\t` 前缀的 JSON 行，首条 `attach` 初始化主程序内的桌面模块。主程序把二进制数据包写回 Node 的标准输入。独立调试版直接从标准输入读取无前缀 JSON 行，并写入标准输出。

- 命令包括 `status`、`start`、`keyframe`、`pointer`、`scroll`、`key`、`text`、`release` 和 `stop`。`localSettings` 只能由本机主窗口请求弹窗，由用户现场选择开关。远程 WebSocket 不接受设置权限的命令。
- `ready` 包含显示器列表、权限持有者、录屏与辅助功能授权、查看与控制开关和当前采集状态。主程序每约 2 秒检查一次变化。`stop` 仅结束本次采集并释放按键，保留本机开关。
- `start` 可指定显示器 ID、宽度、帧率和码率。网页提供 1280 宽 30 fps、1920 宽 30 fps 和 2560 宽 60 fps 三档，分别以 3.2、7、16 Mbps 为目标。编码保持比例、不放大，宽高取偶数。网络、屏幕变化和系统负载会影响实际帧率。
- 每包为 4 字节大端长度、1 字节类型与载荷，长度包含类型字节。类型 0 为 JSON，1 为 H.264 Annex B 关键帧，2 为非关键帧。关键帧带 SPS/PPS。浏览器优先使用 WebCodecs，支持时可切换兼容视频模式。
- 指针坐标按选中显示器归一化到 0 至 1。键盘使用 `KeyboardEvent.code`，中文输入可通过 `text` 提交。失焦或断开时释放按键。只允许一个控制端同时连接桌面。

## 无屏幕采集的开发测试

以下命令构建独立的 Apple 芯片调试助手，再运行协议和编码测试。需要可用的 macOS 用户会话及视频编码服务。

```sh
sh native/build.sh
./build/JarvisHost.app/Contents/MacOS/JarvisHost --self-test
python3 -B native/test_protocol.py
python3 -B native/test_encoder.py
```

自测覆盖封包、参数校验、键码和拒绝访问逻辑。协议测试通过 `--test-deny` 强制关闭权限与开关。编码测试使用 `--self-test-encoder` 生成 10 张合成图，验证 VideoToolbox 输出、关键帧和编码信息。上述测试无法验收打包版的系统授权、真实屏幕、键鼠输入或公网延迟。
