# 按住说话接入

网页与 PWA 使用 `public/voice.js` 和 `public/voice.css`；Apple 壳使用同一网页模块以及 `Jarvis/SpeechBridge.swift`。模块不会自动发送任务，也不会在绑定时打开麦克风。

```js
import { bindVoice } from './voice.js';
const voice = bindVoice({
  button,                 // 任意 button，模块会设为 type=button
  field,                  // textarea；按住时记住原稿及选区
  feedback,               // 专用 div，由模块管理内容
  summarize: async text => string,  // 返回整理稿，失败则保留原文
  transcribe: async (pcm, final) => string, // 可选：仅发送至自家 Mac 的 ASR
  notify: message => toast(message),
});
```

`transcribe` 参数是 16,000 Hz、单声道 `Int16Array`，不带 WAV 头；普通请求约每 2 秒发送当前累计声音且 `final=false`，松开后等待前一个请求完成，再发送完整录音并设置 `final=true`。同页的多个绑定共享一个未完成的 ASR 请求。回调应设置网络超时；取消只停止采音并忽略迟到结果，不能撤回已到达 Mac 的请求。模块最多保留 45 秒音频，不保存文件；未检测到声音 8 秒或说话结束后静音 10 秒也会停麦。

选择顺序：可信 Apple 原生 `jarvisSpeech` 桥 → 提供 `transcribe` 时的 WebAudio PCM → 浏览器 SpeechRecognition → 系统键盘听写提示。原生识别优先本地能力，否则使用已获授权的 Apple 语音服务；界面会说明可能联网。WebAudio 在用户按下时才请求麦克风，松开、取消或进入后台即停止输入轨道，不为避免授权而持续占用麦克风。

松开后，首页、工作台和远程输入框会向 Mac 请求语音草稿。Mac 结合已授权项目的名称和常见错词做第一轮修正，普通长句可交给受限的 Codex 通道纠错和精简。模型没有操作工具。若整理超时或改动了受保护的条件、动作和数字，会保留本地结果。点击「先用原文」可结束等待。整理后可在原文与整理稿之间切换。请先核对人名、设备名称、否定词和数字，再发送。

返回对象：

- `cancel()`：取消录音及本次草稿回填，保持原输入内容。
- `destroy()`：取消并解除监听；组件卸载时调用。
- `restoreOriginal()`：将保留的识别原文回填到草稿；不会发送。
- `state`：`idle / permission / listening / stopping / summarizing / review / error`。
- `transcript`：当前识别文本或已保存原文。

切换 App 内页面、项目、会话或退出登录时调用 `cancel()`；浏览器的 `pagehide`、隐藏、Escape 与向上拖动 70px 已自动处理。Space/Enter 支持键盘按住操作。整理期间若用户修改输入框，模块展示手动插入操作，不覆盖新内容。

原生桥只接受固定 HTTPS 入口的前台主框架。其事件是 `jarvis-voice` CustomEvent，按随机 session ID 匹配；取消之后的事件无效。录音期间若导航、进入后台、音频中断或断开 WebView，原生音频引擎会关闭。已有 Info.plist 包含麦克风和语音识别说明；此实现不会修改真实设备授权。

示例入口为 `https://relay.example.com/jarvis/`（443），构建前须在仓库根目录运行 `python3 tools/configure.py DOMAIN` 生成使用自己域名的 `build/configured/` 构建目录，再打开其中的 `apple/Jarvis.xcodeproj`。仓库源码保持示例地址。App 启动直接打开配置后的入口，不读取以前保存的服务器地址，也不提供地址编辑或切换。原生语音桥只接受 `/jarvis/` 范围内的可信主页面，不接受主站其他页面或未规范路径。Speech 请求加入了“贾维斯”“米家”“Mac mini”“Codex”等 19 个短场景词，只辅助识别，不修改用户原文或自动执行命令。依据 [Apple contextualStrings 文档](https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/contextualstrings)。

## 验证

```sh
node --test test/voice.test.mjs
PLAYWRIGHT_MODULE=/path/to/playwright-core node test/voice-browser.mjs
swiftc -module-cache-path /private/tmp/jarvis-voice-module-cache \
  apple/Jarvis/PrivateOrigin.swift test/voice-native.swift \
  -o /private/tmp/jarvis-voice-origin-test
/private/tmp/jarvis-voice-origin-test
```

单元测试及真实 Chrome DOM 交互测试均使用模拟语音和模拟麦克风；不会采集用户声音、调用识别服务或改变授权。Swift 语法解析和工程文件检查可离线执行；完整 iOS SDK 编译和真机首次授权、中文中间结果、录音中断及后台回收须在部署者的 Xcode/设备上验收。

Apple 官方依据：[Speech 音频缓冲请求](https://developer.apple.com/documentation/speech/sfspeechaudiobufferrecognitionrequest)、[语音授权](https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition)、[仅设备内识别](https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/requiresondevicerecognition)。
