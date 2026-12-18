// One already validated, static image on stdin. Never read a pathname or
// capture a display. ImageIO decodes at the preview size where supported.
import Foundation
import ImageIO
import CoreGraphics

func readInput() throws -> Data {
    let limit = 12 * 1024 * 1024
    var data = Data()
    while let chunk = try FileHandle.standardInput.read(upToCount: min(limit + 1 - data.count, 64 * 1024)),
          !chunk.isEmpty {
        data.append(chunk)
        guard data.count <= limit else { exit(1) }
    }
    return data
}

// Screenshots can carry an unused alpha channel. Check the bounded thumbnail,
// not the full-size image, so opaque screenshots can still use JPEG.
func needsAlpha(_ image: CGImage) -> Bool {
    switch image.alphaInfo {
    case .none, .noneSkipFirst, .noneSkipLast: return false
    default: break
    }
    let w = image.width, h = image.height
    guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                  bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue),
          let data = context.data else { return true }
    context.setBlendMode(.copy)
    context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    let pixels = data.assumingMemoryBound(to: UInt8.self)
    return withExtendedLifetime(context) {
        for i in stride(from: 3, to: w * h * 4, by: 4) where pixels[i] != 255 { return true }
        return false
    }
}

let input = try readInput()
let options = [kCGImageSourceShouldCache: false] as CFDictionary
guard let source = CGImageSourceCreateWithData(input as CFData, options),
      CGImageSourceGetCount(source) == 1,
      let props = CGImageSourceCopyPropertiesAtIndex(source, 0, options) as? [CFString: Any],
      let w = props[kCGImagePropertyPixelWidth] as? Int,
      let h = props[kCGImagePropertyPixelHeight] as? Int,
      (1...16384).contains(w), (1...16384).contains(h), w * h <= 24_000_000
else { exit(1) }
let request: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: min(1280, max(w, h)),
    kCGImageSourceShouldCache: false
]
guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, request as CFDictionary),
      image.width <= 1280, image.height <= 1280 else { exit(1) }
let alpha = needsAlpha(image)
let output = NSMutableData()
guard let target = CGImageDestinationCreateWithData(output, (alpha ? "public.png" : "public.jpeg") as CFString, 1, nil)
else { exit(1) }
let jpeg = [kCGImageDestinationLossyCompressionQuality: 0.78] as CFDictionary
CGImageDestinationAddImage(target, image, alpha ? nil : jpeg)
guard CGImageDestinationFinalize(target), output.length < input.count else { exit(1) }
try FileHandle.standardOutput.write(contentsOf: output as Data)
