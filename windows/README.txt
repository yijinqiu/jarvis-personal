贾维斯 0.9.14 · Windows 桌面入口（源码）

relay.example.com 是部署示例，不是本项目提供的公共服务。部署者先在仓库根目录执行：

    python3 tools/configure.py your-relay.example.org

把示例参数换成自己的域名。脚本在 build/configured/ 生成独立构建目录，不改动仓库源码。完成 HTTPS 中继部署后，使用并分发 build/configured/windows/ 目录，不能直接运行仍含示例网址的源码目录。网址路径固定为 /jarvis/。仓库不包含预构建 ZIP，避免归档中残留其他部署者的网址。

Windows 使用方法：

1. 保持 CreateShortcut.cmd、Shortcut.js、Jarvis.ico 在同一文件夹，双击 CreateShortcut.cmd。无需输入网址、密码或授权码，也无需安装 Node.js 或使用管理员权限。
2. 双击桌面上的「贾维斯」。如果已有同名快捷方式，原文件会保留，请打开新建的「贾维斯 (2)」等编号图标。
3. 首次使用时可浏览功能演示。在授权区域输入设备名称并申请授权。新设备显示 8 位授权码，在已授权手机或 Mac 中输入该码、核对设备并批准。不要将授权码发给他人。

以后使用同一 Edge 配置文件，双击桌面图标通过验证后自动进入主界面。清除 Edge 站点数据或设备被撤销后，需要重新申请。要远控，请先在 Mac 上允许远程查看、键鼠控制并授予系统权限。工作台可单独使用。

脚本只创建 Edge 应用窗口的快捷方式，不部署中继。若系统禁用脚本，请保留安全设置，直接在 Edge 打开配置后的 HTTPS 地址。页面无法访问时请确认 Mac 正在运行，中继已部署并通过验收。

如需打包，在 build/configured/windows/ 目录中用 PowerShell 本地运行：

    Compress-Archive -Path CreateShortcut.cmd,Shortcut.js,README.txt,Jarvis.ico -DestinationPath Jarvis-Windows.zip

每次改变域名后重新打包；不要提交包含个人部署信息的生成包。

图标保存在 %LOCALAPPDATA%\JarvisMacControl\Jarvis.ico。创建成功后可移走源码目录。删除快捷方式不会撤销访问权，停用请在 Mac 或管理设备的「已配对设备」中撤销。
