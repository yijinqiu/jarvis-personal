import SwiftUI

@main
struct JarvisApp: App {
    @State private var refresh = UUID()
    @State private var showingInfo = false

    var body: some Scene {
        WindowGroup {
            NavigationStack {
                // Never read a saved server preference: upgrades with an old
                // address also open only this fixed relay, without a setup form.
                JarvisWebView(origin: .relay)
                    .id(refresh)
                    .navigationTitle("贾维斯")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .navigationBarLeading) {
                            Button { showingInfo = true } label: {
                                Label("入口与授权说明", systemImage: "info.circle")
                            }
                        }
                        ToolbarItem(placement: .navigationBarTrailing) {
                            Button { refresh = UUID() } label: {
                                Label("重新连接", systemImage: "arrow.clockwise")
                            }
                        }
                    }
            }
            .preferredColorScheme(.dark)
            .tint(JarvisPalette.mint)
            .sheet(isPresented: $showingInfo) {
                NavigationStack {
                    JarvisEntryInfoView { showingInfo = false }
                        .navigationTitle("入口与授权")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .navigationBarTrailing) {
                                Button("完成") { showingInfo = false }
                            }
                        }
                }
                .preferredColorScheme(.dark)
                .tint(JarvisPalette.mint)
            }
        }
    }
}

private enum JarvisPalette {
    static let night = Color(hex: 0x0b0d1c)
    static let panel = Color(hex: 0x14182c)
    static let line = Color(hex: 0x343d59)
    static let ink = Color(hex: 0xe9f1ff)
    static let muted = Color(hex: 0xa9b5ce)
    static let mint = Color(hex: 0x59f6d5)
    static let violet = Color(hex: 0x998aff)
    static let amber = Color(hex: 0xffbf64)
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xff) / 255,
                  green: Double((hex >> 8) & 0xff) / 255,
                  blue: Double(hex & 0xff) / 255)
    }
}

private struct JarvisEntryInfoView: View {
    let onDone: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var wordmarkSize = 42

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                hero
                VStack(alignment: .leading, spacing: 22) {
                    sectionLabel("01", "固定入口")
                    VStack(alignment: .leading, spacing: 10) {
                        Text("连接家里的 Mac mini")
                            .font(.title2.weight(.bold))
                            .accessibilityAddTraits(.isHeader)
                        Text("打开 App 即会连接贾维斯，无需填写或切换地址。家里的 Mac mini 和中继服务需要保持在线。")
                            .font(.subheadline)
                            .foregroundStyle(JarvisPalette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    entryCard
                    Button(action: onDone) {
                        HStack(spacing: 14) {
                            Text("返回贾维斯")
                                .font(.headline)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            PixelArrow().frame(width: 20, height: 16)
                                .accessibilityHidden(true)
                        }
                        .frame(maxWidth: .infinity, minHeight: 24)
                    }
                    .buttonStyle(PixelConnectStyle())
                }
                .padding(22)
                .background(PixelPanel(step: 7).fill(JarvisPalette.panel))
                .overlay(PixelPanel(step: 7).stroke(JarvisPalette.line, lineWidth: 1))
                .shadow(color: Color(hex: 0x050713), radius: 0, x: 5, y: 5)

                VStack(alignment: .leading, spacing: 13) {
                    sectionLabel("02", "首次接入")
                    Text("第一次使用时，页面会显示 8 位授权码。在已授权的手机上输入该码并确认，或在 Mac 上批准。授权后日常直接打开 App。")
                        .font(.subheadline)
                        .foregroundStyle(JarvisPalette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 4)

                VStack(alignment: .leading, spacing: 12) {
                    Label("也可以添加到主屏幕", systemImage: "square.and.arrow.up")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(JarvisPalette.violet)
                        .accessibilityAddTraits(.isHeader)
                    Text("用 Safari 打开同一地址，从分享菜单选择“添加到主屏幕”。主屏幕版与本 App 需要分别授权，之后可直接打开。")
                        .font(.footnote)
                        .foregroundStyle(JarvisPalette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(18)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(JarvisPalette.violet.opacity(0.055))
                .overlay(alignment: .leading) {
                    Rectangle().fill(JarvisPalette.violet.opacity(0.65)).frame(width: 2)
                }
                HStack(spacing: 8) {
                    Rectangle().fill(JarvisPalette.mint).frame(width: 5, height: 5)
                    Text("JARVIS / PERSONAL CONTROL CENTER")
                        .font(.system(.caption2, design: .monospaced, weight: .medium))
                        .foregroundStyle(JarvisPalette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 2)
                .accessibilityHidden(true)
            }
            .foregroundStyle(JarvisPalette.ink)
            .padding(.horizontal, 22)
            .padding(.top, 16)
            .padding(.bottom, 32)
            .frame(maxWidth: 600)
            .frame(maxWidth: .infinity)
        }
        .background(JarvisPalette.night.ignoresSafeArea())
    }

    private var hero: some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack(alignment: .top, spacing: 10) {
                Text("贾维斯 · 个人控制中心")
                    .font(.system(.caption, design: .monospaced, weight: .semibold))
                    .foregroundStyle(JarvisPalette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                HStack(spacing: 6) {
                    Rectangle().fill(JarvisPalette.amber).frame(width: 5, height: 5)
                    Text("使用说明")
                        .font(.system(.caption2, design: .monospaced, weight: .medium))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .foregroundStyle(JarvisPalette.amber)
            }
            if typeSize >= .xxLarge {
                heroWordmark
                PixelRobot().frame(width: 96, height: 96).accessibilityHidden(true)
            } else {
                HStack(alignment: .center, spacing: 8) {
                    heroWordmark
                    Spacer(minLength: 0)
                    PixelRobot().frame(width: 100, height: 100).accessibilityHidden(true)
                }
            }
            HStack(spacing: 5) {
                ForEach(0..<6) { index in
                    Rectangle()
                        .fill(index < 2 ? JarvisPalette.mint : JarvisPalette.mint.opacity(0.17))
                        .frame(width: index == 0 ? 27 : 7, height: 3)
                }
                Spacer()
            }
            .accessibilityHidden(true)
        }
        .padding(22)
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity, minHeight: 224, alignment: .leading)
        .background {
            PixelNightScene()
                .clipShape(PixelPanel(step: 7))
                .accessibilityHidden(true)
        }
        .overlay(PixelPanel(step: 7).stroke(JarvisPalette.violet.opacity(0.34), lineWidth: 1))
    }

    private var heroWordmark: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("JARVIS")
                .font(.system(size: min(wordmarkSize, 64), weight: .black, design: .monospaced))
                .tracking(1)
                .foregroundStyle(JarvisPalette.mint)
                .shadow(color: Color(hex: 0x245a62), radius: 0, x: 3, y: 3)
                .lineLimit(1)
                .minimumScaleFactor(0.65)
                .accessibilityHidden(true)
            Text("你的世界，随时连接。")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(JarvisPalette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var entryCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("贾维斯入口")
                .font(.subheadline.weight(.semibold))
            Text(PrivateOrigin.relay.url.absoluteString)
                .font(.system(.body, design: .monospaced))
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .padding(14)
                .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                .background(JarvisPalette.night)
                .overlay(Rectangle().stroke(JarvisPalette.line, lineWidth: 1))
                .accessibilityLabel("固定入口 " + PrivateOrigin.relay.url.absoluteString)
            Text(PrivateOrigin.relay.host.uppercased() + " / JARVIS / HTTPS")
                .font(.system(.caption2, design: .monospaced, weight: .medium))
                .foregroundStyle(JarvisPalette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func sectionLabel(_ number: String, _ title: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(number)
                .font(.system(.caption, design: .monospaced, weight: .bold))
                .foregroundStyle(JarvisPalette.mint)
            Text(title)
                .font(.system(.caption, design: .monospaced, weight: .semibold))
                .foregroundStyle(JarvisPalette.muted)
            Rectangle().fill(JarvisPalette.line).frame(height: 1)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] }
                .accessibilityHidden(true)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct PixelPanel: Shape {
    let step: CGFloat
    func path(in rect: CGRect) -> Path {
        let s = min(step, min(rect.width, rect.height) / 4)
        let x = rect.minX, y = rect.minY, r = rect.maxX, b = rect.maxY
        return Path { path in
            path.move(to: CGPoint(x: x + s, y: y))
            for point in [CGPoint(x: r - s, y: y), CGPoint(x: r - s, y: y + s),
                          CGPoint(x: r, y: y + s), CGPoint(x: r, y: b - s),
                          CGPoint(x: r - s, y: b - s), CGPoint(x: r - s, y: b),
                          CGPoint(x: x + s, y: b), CGPoint(x: x + s, y: b - s),
                          CGPoint(x: x, y: b - s), CGPoint(x: x, y: y + s),
                          CGPoint(x: x + s, y: y + s)] { path.addLine(to: point) }
            path.closeSubpath()
        }
    }
}

private struct PixelConnectStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(enabled ? JarvisPalette.night : JarvisPalette.muted)
            .padding(.horizontal, 18)
            .padding(.vertical, 14)
            .background(PixelPanel(step: 4).fill(enabled ? JarvisPalette.mint : Color(hex: 0x2b3549)))
            .overlay(PixelPanel(step: 4).stroke(enabled ? Color(hex: 0xa1ffeb) : JarvisPalette.line, lineWidth: 1))
            .shadow(color: enabled ? Color(hex: 0x236e65) : Color(hex: 0x080b16), radius: 0,
                    x: 0, y: configuration.isPressed ? 1 : 4)
            .offset(y: configuration.isPressed ? 3 : 0)
    }
}

private struct PixelArrow: Shape {
    func path(in rect: CGRect) -> Path {
        let u = rect.width / 10, v = rect.height / 8
        return Path { path in
            path.addRect(CGRect(x: 0, y: v * 3, width: u * 9, height: v * 2))
            path.addRect(CGRect(x: u * 5, y: 0, width: u * 2, height: v * 2))
            path.addRect(CGRect(x: u * 7, y: v * 2, width: u * 2, height: v * 2))
            path.addRect(CGRect(x: u * 7, y: v * 4, width: u * 2, height: v * 2))
            path.addRect(CGRect(x: u * 5, y: v * 6, width: u * 2, height: v * 2))
        }
    }
}

private struct PixelRobot: View {
    var body: some View {
        Canvas { context, size in
            let unit = floor(min(size.width, size.height) / 32)
            let origin = CGPoint(x: floor((size.width - 32 * unit) / 2), y: floor((size.height - 32 * unit) / 2))
            func block(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ color: Color) {
                context.fill(Path(CGRect(x: origin.x + x * unit, y: origin.y + y * unit,
                                         width: w * unit, height: h * unit)), with: .color(color))
            }
            block(6, 25, 21, 3, JarvisPalette.violet.opacity(0.22))
            block(5, 14, 22, 11, Color(hex: 0x6557a4))
            block(7, 25, 18, 2, Color(hex: 0x6557a4))
            block(14, 4, 4, 4, JarvisPalette.amber)
            block(15, 8, 2, 2, JarvisPalette.mint)
            block(3, 14, 2, 7, JarvisPalette.amber)
            block(27, 14, 2, 7, JarvisPalette.amber)
            block(7, 10, 18, 15, JarvisPalette.mint)
            block(5, 12, 22, 11, JarvisPalette.mint)
            block(7, 10, 18, 2, Color(hex: 0xb4fff0))
            block(8, 14, 16, 7, Color(hex: 0x191736))
            block(11, 15, 2, 4, JarvisPalette.mint)
            block(19, 15, 2, 4, JarvisPalette.mint)
            block(9, 19, 2, 1, JarvisPalette.amber)
            block(21, 19, 2, 1, JarvisPalette.amber)
            block(14, 22, 4, 1, Color(hex: 0x25273f))
        }
        .allowsHitTesting(false)
    }
}

private struct PixelNightScene: View {
    var body: some View {
        Canvas { context, size in
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Color(hex: 0x11172c)))
            // Deterministic square stars keep the scene still and inexpensive to render.
            for index in 0..<42 {
                let x = floor(CGFloat((index * 83 + 17) % 503) / 503 * size.width)
                let y = floor(CGFloat((index * 47 + 11) % 197) / 197 * size.height * 0.77)
                let side: CGFloat = index % 9 == 0 ? 3 : 1
                let color = index % 7 == 0 ? JarvisPalette.amber : JarvisPalette.violet
                context.fill(Path(CGRect(x: x, y: y, width: side, height: side)), with: .color(color.opacity(index % 3 == 0 ? 0.65 : 0.28)))
            }
            // A stepped horizon gives the hero the same pixel-world depth as the App icon.
            for layer in 0..<2 {
                var horizon = Path()
                let base = size.height - CGFloat(layer == 0 ? 27 : 12)
                horizon.move(to: CGPoint(x: 0, y: size.height))
                for index in 0...18 {
                    let x = floor(CGFloat(index) * size.width / 18)
                    let next = floor(CGFloat(index + 1) * size.width / 18)
                    let y = base - CGFloat((index * 7 + layer * 13) % 6) * 5
                    horizon.addLine(to: CGPoint(x: x, y: y))
                    horizon.addLine(to: CGPoint(x: next, y: y))
                }
                horizon.addLine(to: CGPoint(x: size.width, y: size.height))
                horizon.closeSubpath()
                context.fill(horizon, with: .color(layer == 0 ? Color(hex: 0x25263f) : Color(hex: 0x171d31)))
            }
            for index in 0..<9 {
                let x = floor(CGFloat(index * 59 + 23).truncatingRemainder(dividingBy: max(1, size.width)))
                context.fill(Path(CGRect(x: x, y: size.height - 9, width: 3, height: 2)),
                             with: .color(index % 3 == 0 ? JarvisPalette.amber.opacity(0.7) : JarvisPalette.mint.opacity(0.3)))
            }
        }
        .allowsHitTesting(false)
    }
}
