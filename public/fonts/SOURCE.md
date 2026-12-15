# 本地像素字体

`pixel.woff2` 为 **Fusion Pixel 12px Proportional zh-Hans**（缝合像素字体，12 像素比例宽度简体中文），Regular 字重。保留官方文件内容和内部字体名称，仅将文件名简化为 `pixel.woff2`，未裁剪、重编码或修改字形。

- 作者：TakWolf，字源还包含 Ark Pixel、Cubic 11 与 Galmuri。
- 官方项目：https://github.com/TakWolf/fusion-pixel-font
- 固定版本：2026.11.10。
- 官方发布：https://github.com/TakWolf/fusion-pixel-font/releases/tag/2026.11.10
- 下载包：https://github.com/TakWolf/fusion-pixel-font/releases/download/2026.11.10/fusion-pixel-font-12px-proportional-otf.woff2-v2026.11.10.zip
- 包内原文件：`fusion-pixel-12px-proportional-zh_hans.otf.woff2`。
- 下载 ZIP 的 SHA-256：`4a0bab32ebb6ca0525f87024f3adbacf409a74b0fc8373d5345c93b1b7cbb075`，已与 GitHub 发布 API 的官方 digest 核对一致。
- `pixel.woff2` 的 SHA-256：`4f0ccc75b874c97b79d0cbfa5babcd51d1fdc7da5be4ddc7f2895ccae3bc301d`。
- 文件大小：694,824 字节（约 679 KiB）。

## 许可

字体按 SIL Open Font License 1.1 发布，可随本 App 本地嵌入和分发。发布时保留本目录的 `OFL.txt` 及 `LICENSES/` 中的三份字源许可；不可单独售卖字体。完整条款以附带原文为准。本目录未包含或安装任何字体构建工具。

## 字形验证

2026-12-15 使用已有 fontTools 4.60.2 读取 WOFF2 cmap 与字形表进行检查：

- 38,213 个 Unicode 码位映射。
- 95 个可打印 ASCII 字符完整，包括全部大小写英文和 `0–9`。
- GB2312 一级 3,755 个常用汉字全部有字形。
- “贾维斯、控制中心、远程桌面、工作台、文件、对话、自动化、家庭设备、连接、配对、任务、上传、下载、授权、实时状态”等界面文案共 69 个不同汉字全部有字形。
- 同时扫描接入时 `public/` 的 HTML、JS、CSS，337 个不同中日韩汉字字符均有字形；该数量随界面文案修改而变化。

未宣称包含所有生僻字或全部 Unicode；保留系统字体作为缺字回退。

## 接入建议

```css
@font-face {
  font-family: "Jarvis Pixel";
  src: url("/fonts/pixel.woff2") format("woff2");
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}

.pixel-text {
  font-family: "Jarvis Pixel", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-weight: 400;
  font-synthesis: none;
}
```

12px、24px、36px 是原始 12px 点阵的整数倍，边缘通常更整齐；建议小标签 12px、主要操作/短标题 24px。18px 在 2x 像素密度显示屏上对应整数物理像素网格，可用于更紧凑的正文。跨屏幕缩放时需实际检查，避免对文字容器使用非整数 `transform: scale()`；避免合成粗体挤坏像素结构。`image-rendering: pixelated` 不控制文字栅格化。
