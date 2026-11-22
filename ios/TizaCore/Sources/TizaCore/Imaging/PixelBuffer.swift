import CoreGraphics
import Foundation

// Port of the in-memory image of web/src/imaging/pixelBuffer.ts.

/// An in-memory image: RGBA8, 4 bytes per pixel, row by row from the top, no row padding, opaque (alpha 255).
public struct PixelBuffer: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public var data: [UInt8]

    public init(width: Int, height: Int, data: [UInt8]) {
        precondition(width >= 0 && height >= 0 && data.count == width * height * 4, "RGBA data must hold width × height × 4 bytes")
        self.width = width
        self.height = height
        self.data = data
    }
}

private func srgb() -> CGColorSpace {
    CGColorSpace(name: CGColorSpace.sRGB)!
}

public extension PixelBuffer {
    /// The image's pixels in sRGB, composited over white. The EXIF orientation is not applied: pixel (0, 0) is the first
    /// pixel the image stores. nil if the image cannot be drawn.
    init?(cgImage: CGImage) {
        let width = cgImage.width
        let height = cgImage.height
        guard width > 0, height > 0 else { return nil }
        var data = [UInt8](repeating: 255, count: width * height * 4)
        let drawn = data.withUnsafeMutableBytes { bytes -> Bool in
            guard let context = CGContext(
                data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: srgb(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            // The buffer starts opaque white, so a transparent pixel ends up composited over white, like the web's
            // flattenOnWhite.
            context.interpolationQuality = .none
            context.setBlendMode(.normal)
            context.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return nil }
        self.init(width: width, height: height, data: data)
    }

    /// The buffer as an opaque sRGB image.
    func cgImage() -> CGImage? {
        guard width > 0, height > 0, let provider = CGDataProvider(data: Data(data) as CFData) else { return nil }
        return CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: srgb(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: provider, decode: nil,
            shouldInterpolate: false, intent: .defaultIntent
        )
    }
}
