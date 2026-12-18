// Each invocation reads a single in-memory Android screenshot on stdin.
// It never captures the Mac desktop and has no access to the desktop bridge.
import Foundation
import ImageIO
import CoreGraphics

let source = FileHandle.standardInput.readDataToEndOfFile()
guard source.count <= 8 * 1024 * 1024,
      let input = CGImageSourceCreateWithData(source as CFData, nil),
      CGImageSourceGetCount(input) == 1,
      let image = CGImageSourceCreateImageAtIndex(input, 0, nil),
      image.width <= 8192, image.height <= 8192, image.width * image.height <= 16_777_216
else { exit(1) }
let output = NSMutableData()
guard let target = CGImageDestinationCreateWithData(output, "public.jpeg" as CFString, 1, nil) else { exit(1) }
CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: 0.76] as CFDictionary)
guard CGImageDestinationFinalize(target) else { exit(1) }
FileHandle.standardOutput.write(output as Data)
