// Build a distinct app icon with the same two blue arcs as the phone home.
import AppKit

let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024,
                              bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                              colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
let graphics = NSGraphicsContext(bitmapImageRep: bitmap)!
NSGraphicsContext.current = graphics
let context = graphics.cgContext
func rgb(_ rgb: UInt32, _ alpha: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
            blue: CGFloat(rgb & 255) / 255, alpha: alpha)
}
func rect(_ inset: CGFloat, _ radius: CGFloat) -> NSBezierPath {
    NSBezierPath(roundedRect: NSRect(x: inset, y: inset, width: 1024 - 2*inset, height: 1024 - 2*inset),
                 xRadius: radius, yRadius: radius)
}
context.saveGState()
context.setShadow(offset: CGSize(width: 0, height: -12), blur: 20, color: rgb(0x071433, 0.38).cgColor)
rgb(0x162757).setFill()
rect(100, 190).fill()
context.restoreGState()
NSGradient(colors: [rgb(0x071331), rgb(0x183481), rgb(0x4265d0)])!.draw(in: rect(100, 190), angle: 65)
rect(100, 190).addClip()
for i in 0...1 {
    let line = NSBezierPath()
    line.move(to: NSPoint(x: 40, y: 215 + i*66))
    line.curve(to: NSPoint(x: 986, y: 624 + i*66), controlPoint1: NSPoint(x: 310, y: 452 + i*66),
               controlPoint2: NSPoint(x: 710, y: 550 + i*66))
    rgb(i == 0 ? 0x243b87 : 0x78caff).setStroke()
    line.lineWidth = 65
    line.stroke()
}
let phone = NSBezierPath(roundedRect: NSRect(x: 343, y: 217, width: 338, height: 590), xRadius: 62, yRadius: 62)
NSGradient(colors: [rgb(0x07132c), rgb(0x1d47a9), rgb(0x467eff)])!.draw(in: phone, angle: 78)
rgb(0xf0f8ff).setStroke()
phone.lineWidth = 36
phone.stroke()
for (y,width) in [(742,80),(267,122)] {
    rgb(0xeffaff).setFill()
    NSBezierPath(roundedRect: NSRect(x: 512-width/2, y: y, width: width, height: 17), xRadius: 9, yRadius: 9).fill()
}
let orbit = NSBezierPath()
orbit.appendArc(withCenter: NSPoint(x: 512, y: 497), radius: 88, startAngle: 126, endAngle: 414)
orbit.lineWidth = 28
orbit.lineCapStyle = .round
rgb(0x85f0fa).setStroke()
orbit.stroke()
let power = NSBezierPath()
power.move(to: NSPoint(x: 512, y: 600))
power.line(to: NSPoint(x: 512, y: 509))
power.lineWidth = 28
power.lineCapStyle = .round
rgb(0xffffff).setStroke()
power.stroke()
graphics.flushGraphics()
try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
