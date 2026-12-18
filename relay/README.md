# 贾维斯 0.9.14 · 自建中继

请先在源码根目录运行 `python3 tools/configure.py your-relay.example.org`，把参数替换成自己的域名。进入 `build/configured/` 后，使用其中的配置、源码和构建脚本完成下面的操作。原仓库中的域名仅作示例。只修改 Nginx 会导致主机来源校验、SSH 连接、设备授权和客户端入口不一致。

部署完成后的入口为 `https://relay.example.com/jarvis/`，远控书签为 `https://relay.example.com/jarvis/#remote`。Mac 主程序可以在启动后自动连接。每台控制端首次使用时单独发起授权，不需要额外运行 SSH。

开始部署前先备份现有站点和 SSH 配置。不要将备份、登录记录、真实密钥或设备授权文件提交到仓库。部署完成后检查 `/jarvis` 是否跳转到 `/jarvis/`，首页是否返回 200，未授权且请求头有效的 POST 查询 `/jarvis/api/me` 是否返回 401。主站现有页面也应继续正常工作。

手机提醒通过现有的 `/jarvis/api/answer` 和 `/jarvis/sw.js` 提供。打包版将提醒界面并入 `app.js`，无需新增转发端口。主机需能通过 HTTPS 连接 `web.push.apple.com`。

未授权设备可以在申请授权的同时浏览功能演示。演示使用示例内容。已授权设备验证通过后直接进入主界面。请使用[打包版 Mac 主机](../native/README.md)，它会合并网页资源以匹配下方 Nginx 允许的路径。

```text
Windows / MacBook / iPhone / iPad
        ↓ HTTPS 或 WSS，443
relay.example.com 上现有 Nginx 的 /jarvis/
        ↓ 保留路径，HTTP 到云端 127.0.0.1:14784
Mac 主动建立的反向 SSH 隧道
        ↓ HTTP 到 Mac 127.0.0.1:47834
贾维斯中继入口，校验来源和设备签名
```

**先确认信任范围。** Nginx 解密 HTTPS，云服务器可读取或篡改页面、令牌、音频、桌面画面和文件。主站与 `/jarvis/` 共享浏览器来源，主站其他页面的脚本也可能访问同源 IndexedDB，并使用不可导出的私钥签名。限制转发路径和丢弃 Cookie 均无法隔离同源脚本。请在信任整站代码、第三方脚本和云服务器时才开通中继。只批准自己正在操作的设备。

## 一、先选一种 SSH 连接方式

两种方式都需要在 Mac 主窗口「设备与授权 → 自建中继」启用本机入口。**同时只运行一种**，两者使用同一个云端监听端口。命令行开发界面不提供中继开关。

| 方式 | Mac 保存位置 | 启动和恢复 |
| --- | --- | --- |
| 应用自动连接 | `~/Library/Application Support/JarvisControl/relay/id_ed25519` 和同目录 `known_hosts` | 固定连接 `relay.example.com:22`，禁用 SSH agent 和交互提示。首次手工点「开启中继连接」后记住选择，后续打开贾维斯会在配置有效时尝试恢复 |
| 手工前台连接 | 自选两条绝对路径，例如 `~/.ssh/jarvis_tunnel` 和 `~/.ssh/jarvis_relay_known_hosts` | 不在自动目录配置完整密钥对。主窗口点「开启本机中继入口」，再在 Mac 终端启动脚本。可使用带口令的专用私钥及自定义 SSH 端口 |

为此用途单独生成 Ed25519 密钥，只把 **公钥** 交给服务器管理员。不要复用或覆盖其他账号密钥。自动方式要求私钥能在非交互模式下完成签名。如果需要每次输入口令解锁，请选择手工前台方式。两种方式都通过 [ssh-client.conf](ssh-client.conf) 限定账号、主机密钥和转发。应用还会检查打包配置是否符合固定规则。

自动模式的 `relay` 目录须属于当前 Mac 用户，权限为 0700。`id_ed25519` 和 `known_hosts` 均须为当前用户拥有的非空普通文件，权限为 0600 或 0400。目录与文件均不能是符号链接。手工脚本也会检查两个文件的所有者、权限和类型。

从可信的云控制台获取服务器的 Ed25519 **主机公钥**，与管理员独立核对 SHA256 指纹。将下列占位内容换成已核验的真实公钥写入所选的 `known_hosts`。两种方式都使用固定别名 `jarvis-relay`，端口改变也使用该别名。

```text
jarvis-relay ssh-ed25519 SERVER_HOST_PUBLIC_KEY
```

主机密钥不匹配时停下来核对服务器变更，请保留严格主机密钥校验。

## 二、服务器端限制专用账号

在自己管理的云服务器上准备无管理员权限的 `jarvis-tunnel` 账号，仅允许公钥认证。按发行版核对账号、PAM 和禁用交互登录的配置。保留现有管理员会话和云控制台，以便恢复。

1. 把 [authorized_keys.example](authorized_keys.example) 中的占位符换成 Mac 专用公钥的公钥数据，保留行首限制。保存到 `/etc/ssh/jarvis-tunnel.authorized_keys`，由 root 持有，权限 0644，专用账号只能读取。
2. 将 [sshd-match.conf](sshd-match.conf) 保存为 `/etc/ssh/jarvis-tunnel.conf`，由 root 持有，权限 0644。在 `sshd_config` 末尾加入 `Include /etc/ssh/jarvis-tunnel.conf`。含有 `Match User` 的片段要放在全部全局设置之后。
3. 先验证语法，再检查专用账号实际生效的限制。下例使用文档示例地址，实际核验时使用对应的客户端信息。

```sh
sudo sshd -t
sudo sshd -T -C user=jarvis-tunnel,host=relay.example.com,addr=198.51.100.10
```

应能看到 `allowtcpforwarding remote`、`permitlisten 127.0.0.1:14784`、`gatewayports no`、`permitopen none`、`maxsessions 0`，同时禁用密码、TTY、agent 和 Unix socket 转发。核对后按服务器的方式重载 SSH。服务器限制云端监听地址，Mac 上的专用配置固定转发目标。不要将目标改成管理端口 47832。

## 三、在现有 HTTPS 主站挂载子路径

保留现有的 443 主站、证书、TLS 设置和请求头超时。先核对主站可为 `relay.example.com` 提供有效证书，且没有占用 `/jarvis/` 的其他规则。不要把此目录所有配置批量放进 `conf.d`，也无需安装独立的默认站点。

| 仓库文件 | 示例安装位置 | 作用域 |
| --- | --- | --- |
| [limits.conf](limits.conf) | `/etc/nginx/conf.d/jarvis-limits.conf` | 在 `http {}` 内加载一次，定义请求与连接限流区 |
| [proxy.inc](proxy.inc) | `/etc/nginx/jarvis/proxy.inc` | 由允许的各个路径引用 |
| [nginx.conf](nginx.conf) | `/etc/nginx/jarvis/locations.conf` | 在 `relay.example.com` 现有 443 的 `server {}` 内、其他 `location` 前加入 `include /etc/nginx/jarvis/locations.conf;` |

运行 `sudo nginx -t`，成功后再按服务器的方式重载 Nginx。确认原有主站页面仍可使用。仅需原有 HTTPS 443 和受控的 SSH 端口，14784 与 47834 均只允许回环监听。

- `/jarvis` 跳转至 `/jarvis/`。允许的静态资源、API 和 `/jarvis/stream` 均保留原路径。Host 和 TLS SNI 必须为 `relay.example.com`。API 与 WebSocket 还要求来源为 `https://relay.example.com`。代理丢弃浏览器 Cookie 并隐藏上游 Set-Cookie。
- 公网禁止四位 PIN 注册、修改中继、授予管理权、设置 Mac 权限和配置家庭设备。普通接口仍受 Mac 端认证和授权约束。`review-access` 与 `decide-access` 需要审批权。只有管理设备能用 `manage-devices`、`manage-projects` 和 `manage-monitor`。对话中提议的 Mac 操作与局域网灯具操作须由发起设备确认。
- 需要通过中继操作安卓时，在 Mac 主窗口为对应的管理设备开启「允许中继安卓」。只给信任的设备开启，此权限可控制整台安卓设备。也可以选择[专网访问](../docs/tailscale.md)，两种入口的授权相互独立。
- 每个来源 IP 同时最多 24 个连接。申请每分钟 6 次，等待轮询每分钟 30 次。挑战、登录、Mac 操作与局域网灯具确认、桌面握手共享每分钟 30 次的限流区，普通 API 每秒 10 次。不同路径允许有限突发，超限返回 429。同一公网 IP 下多个设备共享配额。

## 四、连接、验收与停用

**应用自动连接**　在 Mac 主窗口点「开启中继连接」。若只看到「开启本机中继入口」，先检查自动配置路径、文件权限和打包内容。网络中断后按递增间隔重试，重试等待最长 15 秒，另计网络超时和握手时间。检测到主机校验或密钥认证失败时停止重试。应用只管理自己的 SSH 子进程，不安装系统自启动项。

**自动检查**　主机窗口的「设备 → 自建中继」分开显示本机入口、SSH 隧道和公网核验结果。隧道连接后，主机用带一次性标记的公开静态资源请求检查 HTTPS 路径，只有该请求经中继回到当前主机且响应成功才通过。正常每 30 秒检查，网络错误后每 10 秒重试，限流时仍等 30 秒。不携带登录凭据，失败不主动打断已有会话。检查只反映这台 Mac 访问公网入口的结果，无法代表每个客户端的网络。最近一次失败与恢复时间保存在进程内。

**恢复边界**　云端专用隧道账号每 15 秒探测一次空闲链路，连续 3 次无响应后释放失联连接。服务器重启或不可达时，需等实例和网络恢复。已更新的网页应用遇到入口网关错误时每 6 秒重试，命令和上传不会被自动重发。云端模板也为首次访问设置独立的入口重试页。现有设备的网页密钥绑定来源，变更公网端口会改变来源，默认保留 443 和原路径。网站资源用量通过[独立采集器](metrics/README.md)在已有反向转发内上报，不为此开放新端口。

**手工前台连接**　在 Mac 主窗口点「开启本机中继入口」。在项目目录执行下列命令，示例使用 22 端口。先运行第一条检查本机入口，通过后再执行第二条。脚本检查 47834 回环监听、未认证请求、拒绝 PIN 注册、错误 Host 和错误来源。检查模式不连接 SSH。

```sh
sh relay/start-tunnel.sh --check relay.example.com "$HOME/.ssh/jarvis_tunnel" "$HOME/.ssh/jarvis_relay_known_hosts" 22
sh relay/start-tunnel.sh relay.example.com "$HOME/.ssh/jarvis_tunnel" "$HOME/.ssh/jarvis_relay_known_hosts" 22
```

保持终端打开。手工模式断线 5 秒后重试，连续 5 次未稳定连接 60 秒会停止。应用只显示本机入口状态，手工 SSH 的状态请看终端。两种模式下，成功绑定 14784 都只能说明 SSH 转发已建立。

**验收**　核对云端 14784 仅监听 `127.0.0.1`。用手机蜂窝网络打开入口，添加到主屏幕，从图标发起申请。在 Mac 主窗口点「授权新设备」，3 分钟内输入 8 位码，核对网址、名称和指纹。为可信 iPhone 勾选「同时设为管理设备」再确认。用该 iPhone 批准另一台电脑，验证重新打开后的登录、工作台汇总、文件和远程桌面。另行测试撤销设备后拒绝连接、网络切换、真实画质和键鼠延迟。

**停用与回滚**　手工模式先在终端按 Ctrl+C。两种模式都应在 Mac 主窗口关闭中继，切断当前连接并清除本次中继会话。若需永久撤销设备，请另在「已配对设备」中撤销。紧急停用 SSH 时，服务器管理员移除专用公钥并终止该专用账号的现有连接。完整回滚只移除为贾维斯添加的 Nginx 片段、SSH Include 和专用公钥，分别通过 `nginx -t`、`sshd -t` 后再重载。

离线测试可在项目目录运行 `python3 -B relay/test_offline.py` 和 `node --test test/tunnel.test.mjs`。这些测试使用模拟命令或临时数据，不验证实际云端服务。
