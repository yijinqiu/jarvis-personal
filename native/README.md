# 贾维斯 0.9.14 · macOS 主程序、远控核心与安卓手机

使用自建中继时，先按[配置说明](../README.md#从源码开始)生成部署副本，进入生成目录再打包。仅用专网可以直接在仓库根目录构建。

当前打包目标为 Apple 芯片 Mac，macOS 14 或以上。应用安装到当前用户的 `~/Applications/`。日常打开「贾维斯」，需要原生安卓窗口时可直接打开「贾维斯安卓」。

| 程序 | 负责内容 | 更新方式 |
| --- | --- | --- |
| 贾维斯.app | 窗口、服务、配对、工作台和中继 | 日常更新只替换此应用 |
| 贾维斯远控.app | 录屏授权检查、画面采集、H.264 编码和键鼠操作 | 首次安装一次，协议 1 的更新保留原件 |
| 贾维斯安卓.app | 在当前用户登录后常驻，维护同一台本地 Android 16 手机和原生窗口 | [独立部署与暂停方法](../docs/android-local.md)，主程序更新不覆盖此应用 |

## 主机使用与权限

「远程桌面」可切换 Mac mini 和安卓手机。安卓画面独立于 Mac 桌面。仅主窗口、专网管理设备和已单独授予安卓权限的中继管理设备可使用安卓远控。可在主窗口关闭对应控制权限或断开连接。

### Mac mini 桌面

1. 从主窗口打开「远程桌面 → 打开本机远控设置」。按需勾选允许查看和键鼠控制。旧版本的两个应用内开关保存在 `com.jarvis.localhost` 偏好中，升级后继续沿用。
2. 首次使用独立核心时，在「系统设置 → 隐私与安全性」的「录屏与系统录音」和「辅助功能」中添加 `~/Applications/贾维斯远控.app`。旧的「贾维斯」或 JarvisHost 项不能代替新核心的系统授权。仅需看画面时只开启录屏。系统如提示退出并重新打开，请退出主程序再重新启动。
3. 在「远程桌面」核对状态。远程查看需要录屏已生效及查看已开。键鼠控制还需辅助功能已生效、控制已开和正在传输的画面。菜单栏的「显示贾维斯远控应用」可定位当前核心。

主应用标识为 `com.jarvis.personal.mac`，远控标识为 `com.jarvis.personal.remote`。没有设置 `JARVIS_SIGN_IDENTITY` 时采用本地临时签名，其身份取决于具体构建。日常更新不重新签名、不移动、不覆盖已授权核心。重建或替换核心、换电脑、系统撤销授权后可能需要再次批准。主应用的麦克风、自动化等独立权限不在这一保障范围内。参见 [Apple 代码签名要求](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)。

菜单栏「停用全部远程访问」会停止画面、释放输入并清除两个远控开关。此操作针对远程桌面和依赖这两个开关的远程应用启动请求，工作台及文件服务仍可访问。要断开整个外网入口，请在「设备与授权」分别关闭已启用的自建中继和专网。手工终端隧道另按 Ctrl+C 停止。

关闭主窗口保留运行状态，点击 Dock 图标可重新打开。按 ⌘Q 退出应用会释放输入并终止服务。贾维斯不会自动唤醒休眠的 Mac 或解锁 FileVault。

## 应用控制

「电脑应用」还支持播放控制、音量、Safari 跳转和新建备忘录，见[示例](../README.md)。主程序已声明 Apple Events 用途。首次操作音乐、QuickTime 或备忘录可能需要在 Mac 本机批准对应的「自动化」访问。录屏和辅助功能授权不包含这项权限。若超时或拒绝，请先查看目标应用的实际状态。

## 打包版和开发版

在项目根目录安装 Node.js 24 依赖。请先保存草稿，等远控和由贾维斯管理的任务结束，按 ⌘Q 退出旧版。首次部署或从 0.7.1 迁移时，以新的构建目录执行以下命令。

```sh
npm ci --ignore-scripts
export JARVIS_BUILD_DIR="$PWD/build/$(plutil -extract CFBundleShortVersionString raw native/MacInfo.plist)"
JARVIS_FIRST_INSTALL=1 sh native/package-mac.sh
sh native/install-mac.sh "$JARVIS_BUILD_DIR"
```

日常更新只需执行 `sh native/package-mac.sh`，再双击 [更新贾维斯.command](../更新贾维斯.command) 或执行上面的安装命令。构建包放在版本目录的 `Jarvis.noindex/` 内，安装器自动查找。仅从 `~/Applications` 启动正式应用。更新时会核对已安装的远控核心签名、路径和协议，保持远控核心、安卓应用和配对库原样。

### 自动归档和回退

每次替换前，安装器会把旧主程序移至当前用户的 `~/Library/Application Support/JarvisVersions.noindex/`。归档目录名含版本号、时间和唯一后缀，内部保留完整的 `贾维斯.app.backup`。相同内容重复安装不会增加副本。安装中断或校验失败时，安装器会尝试恢复原主程序。归档不会定期清空。

更新时还会迁移旧安装器在 `~/Applications/.jarvis-update.*` 或 `.jarvis-upgrade.*` 中单独留下且校验通过的主程序备份。含其他文件、签名异常或正在运行的备份保留原处。若指定自定义安装目录，归档放在该目录旁的隐藏目录中。

需要回退时，先按 ⌘Q 退出贾维斯，再运行 `sh native/install-mac.sh --rollback "归档目录的完整路径"`。用安装日志中 `backup=` 或 `migrated=` 后的单个版本目录替换引号内容。回退也会归档当前主程序。回到 0.7.1 后，旧版会按主程序的系统授权运行。

- 首次安装后从安装位置启动，勿链接回源码。管理贾维斯自身代码时，从已安装的应用打开「设备 → 项目授权」选择源码目录。
- 打包版通过 `--mac-ui --remote-core` 启动 Node 服务。主窗口使用非持久 WKWebView，本机管理服务绑定 `127.0.0.1:47832`。
- 外网默认使用 [自建中继](../relay/README.md)。Mac 主窗口启用后，中继服务绑定 `127.0.0.1:47834`，外部路径为 `https://relay.example.com/jarvis/`。使用 SSH 自动连接时无需手工启动隧道。另有独立的 [Tailscale 专网](../docs/tailscale.md) 选项。
- 双击 `启动贾维斯.command` 优先打开已安装的应用。若要调试源码，先完全退出已安装的应用，再运行 `./启动贾维斯.command --dev` 或 `npm start`。普通浏览器界面不支持开启中继。开发模式可使用独立的 `build/Jarvis.noindex/JarvisHost.app` 测试桌面协议，该调试应用与打包版的 TCC 身份不同。两者共用远控开关偏好，避免同时运行。

## 桌面协议

打包版使用系统启动服务单独启动「贾维斯远控」。主程序为每次运行创建私有本机 Unix 套接字，两端核对用户、进程、安装路径和代码签名，接通后删除临时监听路径。远控核心不开放网络端口，不从标准输入接收控制命令。主应用关闭或本机通道断开后，远控退出并释放按键。

Node 在标准输出发送带 `desktop\t` 前缀的 JSON 行，首条 `attach` 触发主程序连接独立核心。主程序把二进制数据包写回 Node 的标准输入。独立调试版直接从标准输入读取无前缀 JSON 行，并写入标准输出。

- 命令包括 `status`、`start`、`keyframe`、`pointer`、`scroll`、`key`、`text`、`release` 和 `stop`。`localSettings` 只能由本机主窗口请求弹窗，由用户现场选择开关。远程 WebSocket 不接受设置权限的命令。
- `ready` 包含显示器列表、权限持有者、录屏与辅助功能授权、查看与控制开关和当前采集状态。独立核心每约 2 秒检查一次变化。`stop` 仅结束本次采集并释放按键，保留本机开关。
- `start` 可指定显示器 ID、宽度、帧率和码率。网页提供 1280 宽 30 fps、1920 宽 30 fps 和 2560 宽 60 fps 三档，分别以 3.2、7、16 Mbps 为目标。编码保持比例、不放大，宽高取偶数。网络、屏幕变化和系统负载会影响实际帧率。
- 每包为 4 字节大端长度、1 字节类型与载荷，长度包含类型字节。类型 0 为 JSON，1 为 H.264 Annex B 关键帧，2 为非关键帧。关键帧带 SPS/PPS。浏览器优先使用 WebCodecs，支持时可切换兼容视频模式。
- 指针坐标按选中显示器归一化到 0 至 1。键盘使用 `KeyboardEvent.code`，中文输入可通过 `text` 提交。失焦或断开时释放按键。只允许一个控制端同时连接桌面。

## 无屏幕采集的开发测试

运行 `sh test/install-mac.sh` 验证首次安装、历史备份迁移、连续升级、重复安装、失败恢复及回退。运行 `sh native/test_link.sh` 验证两个无桌面权限的本地测试进程互认及拒绝错误身份。临时应用均位于非索引目录，测试结束后清理。

以下命令构建独立的 Apple 芯片调试助手，再运行协议和编码测试。需要可用的 macOS 用户会话及视频编码服务。

```sh
unset JARVIS_BUILD_DIR
sh native/build.sh
./build/Jarvis.noindex/JarvisHost-test --self-test
python3 -B native/test_protocol.py
python3 -B native/test_encoder.py
```

自测覆盖封包、参数校验、键码和拒绝访问逻辑。协议测试通过 `--test-deny` 强制关闭权限与开关。编码测试使用 `--self-test-encoder` 生成 10 张合成图，验证 VideoToolbox 输出、关键帧和编码信息。上述测试无法验收打包版的系统授权、真实屏幕、键鼠输入或公网延迟。
