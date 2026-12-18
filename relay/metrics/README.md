# 服务器监控

在贾维斯 0.9.14 的首页向下滚动即可查看。也可以点常用网站旁的「监控」。主机和已配对的完整客户端可读，未登录请求以及仅有手表权限的设备无法读取。首页和排行不包含服务器的本机路径、命令、用户信息或密钥。

## 数据来源

- 每 30 秒读取 Linux 的 CPU 累计计数差，扣除空闲与 I/O 等待，首次或计数器重置时显示空值。内存用总量减可用量。系统盘按根文件系统实际已用量除以总容量，预留块会使这个比例与部分磁盘工具不同。
- 网站内存取对应 systemd 服务组的 cgroup v2 `memory.current`，包含缓存与子进程。每个服务只归到一行。共享服务统一列出，纯静态站点没有可拆分的独立进程。没有数据的项目显示「—」。网站排行不含未列入配置的系统进程及临时任务。
- 每 15 分钟用 `du -sx` 统计配置中互不嵌套的目录及文件占用。按已读到的字节降序排列。权限不足时，能获取部分读数的项目用「≥」标记，实际名次可能更高。系统负载超过逻辑核心数的 1.25 倍或内存占用超过 92% 时跳过本轮扫描，保留原时间与结果。
- 每个采集服务上限为单核的 5% 和 40 MiB，低 CPU 和磁盘优先级，目录扫描没有网络。采集器不执行从网页传入的命令。主机进程只保留最新采样，超过 90 秒标为过期。重新启动贾维斯后须等下一轮上报。故障发生前已经丢失的历史无法从该面板重建。

## 接入

先按[自建中继说明](../README.md)生成并部署自己的域名配置。使用生成目录下的 `relay/metrics/` 文件，让采样请求的 Host 和 Origin 与主机一致。

适用于已有贾维斯反向隧道的 Linux 服务器，需要 systemd、统一 cgroup v2、GNU du、OpenSSL、Python 3 和 python3-cryptography。请先在云端核对 Nginx 路径和服务归属，按 [示例](sites.example.json) 编写专用的 sites.json。不要把生产站点路径或密钥提交到仓库。每个网站配置一个公开显示名称，可选 paths、units 和 shared。目录需为具体的绝对路径，避免重复、嵌套和符号链接，服务须在 system.slice 下。可以添加静态网站或仅统计共享服务的内存。

在云端本目录以管理员身份执行以下初装步骤。文件由管理员维护，采集进程使用无额外能力的动态用户。不要覆盖已有密钥。

```sh
set -eu
install -d -m755 /etc/jarvis-metrics /usr/local/lib/jarvis-metrics
install -m644 sites.json /etc/jarvis-metrics/sites.json
install -m644 collect.py /usr/local/lib/jarvis-metrics/collect.py
install -m644 jarvis-metrics@.service jarvis-metrics@sample.timer jarvis-metrics@scan.timer /etc/systemd/system/
install -D -m644 sample.conf /etc/systemd/system/jarvis-metrics@sample.service.d/sample.conf
install -D -m644 scan.conf /etc/systemd/system/jarvis-metrics@scan.service.d/scan.conf
cd /etc/jarvis-metrics
umask 077
test ! -e sampler.pem && test ! -L sampler.pem || exit 1
openssl genpkey -algorithm ED25519 -out sampler.pem
openssl pkey -in sampler.pem -pubout -out sampler.pub
systemctl daemon-reload
```

仅将 **sampler.pub 公钥** 通过已经校验的管理通道复制到 Mac 的 `~/Library/Application Support/JarvisControl/relay/metrics.pub`，使用当前用户拥有的 0600 或 0400 普通文件。云端私钥不离开服务器。样本由云端签名，经已有 127.0.0.1:14784 反向隧道送达 Mac。不要在 Nginx 增加对 host-metrics 的公网转发。Mac 只接受限定字段的报文，检查原始字节签名、90 秒时间窗口、递增时间戳和 64 KiB 大小上限。

云端启用与检查定时器可用以下命令。

```sh
systemctl enable --now jarvis-metrics@sample.timer jarvis-metrics@scan.timer
systemctl list-timers 'jarvis-metrics@*'
journalctl -u jarvis-metrics@sample.service -u jarvis-metrics@scan.service -n 15
```

停用时执行 `systemctl disable --now jarvis-metrics@sample.timer jarvis-metrics@scan.timer`。不需要更换隧道凭据或重置任何控制设备。

## 反向代理开机恢复

如果公网 Nginx 在开机时依赖外部 DNS，可选择将 [nginx-boot-retry.conf](nginx-boot-retry.conf) 放入 nginx.service.d，再用 systemctl daemon-reload 生效。它作用于这台主机上的整个 Nginx，失败后间隔 15 秒重试，3 分钟窗口内最多启动 6 次。正常停止不会自动重启。持续故障仍需检查网络、日志和 nginx -t。撤销时只移除此扩展文件并重载 systemd 配置。

## 离线测试

在仓库根目录执行 `python3 -B -m unittest relay.test_offline relay.metrics.test_collect` 和 `node --test test/server-metrics.test.mjs test/portal.test.mjs test/tunnel.test.mjs`，使用临时密钥、模拟资源与本机请求，不向真实网站上报。
