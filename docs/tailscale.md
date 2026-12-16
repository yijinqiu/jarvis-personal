# 可选的 Tailscale 专网

适用于只有受信任设备加入的专网。Mac mini 通过 [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) 提供 HTTPS 和 WebSocket。控制端仍需单独完成贾维斯设备审批。

```text
Windows / MacBook / iPhone / iPad 浏览器
        ↓ 同一专网内的 HTTPS 或 WSS
https://<主机名>.<专网名>.ts.net:8443/
        ↓ 由 Mac 上的 Tailscale Serve 转发
127.0.0.1:47833
        ↓ 设备签名与一次性桌面票据
贾维斯工作台 / 文件 / 远程桌面
```

## 启用

1. 在 Mac 和控制设备上安装 Tailscale，加入同一专网。在专网管理控制台确认 MagicDNS、HTTPS 和 Serve 可用，按需限制设备访问。无需 Funnel 或云服务器。
2. 用当前仓库[打包并安装 Mac 程序](../native/README.md)。如果已经有贾维斯服务在运行，先保存草稿，等应用管理的任务结束后完全退出。关闭窗口仍会保留进程。已经运行的进程不会重新读取环境变量。
3. 在终端运行下列命令，给本次启动显示专网选项。应用尚不会启动 Serve。

```sh
open --env JARVIS_TAILSCALE=1 "$HOME/Applications/贾维斯.app"
```

4. 在 Mac「设备与授权 → Tailscale 专网」点「开启专网访问」。也可在开发环境执行 `JARVIS_TAILSCALE=1 npm start` 并从本机浏览器操作。开发版使用独立的 JarvisHost，须按[开发说明](../native/README.md)准备。
5. 复制界面显示的实际地址，保留端口号和结尾的斜杠。专网地址的入口是根路径。用 Edge、Safari 或 Chrome 打开，直达远控可在网址末尾加 `#remote`。iPhone、iPad 支持通过 Safari 添加到主屏幕。Windows 的默认快捷方式与 iOS 原生工程固定使用中继，使用专网时请从浏览器创建单独的书签或图标。
6. 在最终使用的浏览器或图标内点「让 iPhone 或 Mac 授权」。在 Mac 或可审批的 iPhone 输入申请页显示的 8 位码，核对名称、网址和指纹。批准后刷新，确认可自动登录。首次批准本人的管理设备请在 Mac 主窗口操作。

## 验收和停用

- 只有 `JARVIS_TAILSCALE=1` 和手动开启两个条件都满足时，程序才使用 Tailscale CLI。检查到 8443 已存在其他服务时会停止本次操作，不覆盖配置。
- 先确认手机能打开工作台，再单独检查远控的录屏、辅助功能及本机开关。连接桌面时只有一个控制端可使用画面。切换网络后重新检查控制状态。
- 在 Mac 关闭专网访问会结束本应用的前台 Serve 子进程并清理专网会话。它不会清除其他 Serve 配置、退出 Tailscale 或中止中继。关闭中继也不会退出专网。退出贾维斯会中止两条由应用管理的连接。
- 默认方式重开应用后不恢复专网。若需要撤销曾经的授权，请在「已配对设备」中撤销对应条目。

## 开发验证

```sh
node --test test/tailnet.test.mjs test/portal.test.mjs test/desktop-recovery.test.mjs
```

这些测试模拟 CLI 和设备，不会开启真实专网。验证实际链路需要使用你自己的已登录设备。
