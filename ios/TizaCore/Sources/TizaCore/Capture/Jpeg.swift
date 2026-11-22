import CoreGraphics
import Foundation
import ImageIO

// The images of a capture with ImageIO: decoding the photo (the web's fileToPixelBuffer with captureSlip's header check)
// and encoding the box images in JPEG (the web's toJpegBlob).

/// Pixels of a photo at most, read from its header before decoding it: one of 50 MP takes some 200 MB in its bitmap
/// alone, while one of the camera's 12 MP mode fits with room to spare. The web's MAX_DECODED_PIXELS.
let maxDecodedPixels = 40_000_000

private func exceedsDecodedPixels(_ width: Int, _ height: Int) -> Bool {
    Double(width) * Double(height) > Double(maxDecodedPixels)
}

/// The photo in `data` (JPEG, HEIC or any format ImageIO opens) as stored: the EXIF orientation is not applied, the
/// same pixel space Vision sees with orientation `.up`. Throws `CaptureRejection.photoTooLarge` if its header says more
/// than 40 000 000 pixels, before decoding it, or if a format without a size in its header turns out that large; and
/// `CaptureRejection.decodeFailed` if ImageIO cannot open it.
public func pixelBuffer(fromImageData data: Data) throws -> PixelBuffer {
    try pixelBuffer(fromImageData: data) { CGImageSourceCreateImageAtIndex($0, 0, nil) }
}

/// `pixelBuffer(fromImageData:)` with the step that creates the image from the source passed in, so that the tests can
/// see whether it was reached.
func pixelBuffer(fromImageData data: Data, createImage: (CGImageSource) -> CGImage?) throws -> PixelBuffer {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { throw CaptureRejection.decodeFailed }
    if let header = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
        let width = header[kCGImagePropertyPixelWidth] as? Int, let height = header[kCGImagePropertyPixelHeight] as? Int,
        exceedsDecodedPixels(width, height)
    {
        throw CaptureRejection.photoTooLarge
    }
    guard let image = createImage(source) else { throw CaptureRejection.decodeFailed }
    // Without a size in the header the cap applies to the image, still before drawing (decoding) its pixels.
    if exceedsDecodedPixels(image.width, image.height) { throw CaptureRejection.photoTooLarge }
    guard let photo = PixelBuffer(cgImage: image) else { throw CaptureRejection.decodeFailed }
    return photo
}

public enum JpegError: Error, Equatable, Sendable {
    /// ImageIO did not write the JPEG.
    case encodingFailed
}

/// `buffer` in JPEG with ImageIO at `quality` (0 to 1), in sRGB and without metadata: the only segment besides the
/// image's own is JFIF's APP0, like the browser's canvas JPEG. ImageIO also writes an Exif APP1 (its sRGB colour space
/// tag and the size) and a Photoshop APP13, which are removed; without a profile, a reader takes the image as sRGB.
public func encodeJpeg(_ buffer: PixelBuffer, quality: Double) throws -> Data {
    let data = NSMutableData()
    guard let image = buffer.cgImage(),
        let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil)
    else { throw JpegError.encodingFailed }
    CGImageDestinationAddImage(
        destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    guard CGImageDestinationFinalize(destination), let jpeg = withoutMetadata(data as Data) else {
        throw JpegError.encodingFailed
    }
    return jpeg
}

/// `jpeg` without its APP1 to APP15 and COM segments; the rest, from SOS on, as it was. nil if the segments before the
/// scan do not hold up.
private func withoutMetadata(_ jpeg: Data) -> Data? {
    let bytes = [UInt8](jpeg)
    guard bytes.count >= 2, bytes[0] == 0xFF, bytes[1] == 0xD8 else { return nil }
    var out: [UInt8] = [0xFF, 0xD8]
    var i = 2
    while i + 1 < bytes.count {
        guard bytes[i] == 0xFF else { return nil }
        let marker = bytes[i + 1]
        switch marker {
        case 0xFF:
            // A fill byte before the marker.
            i += 1
        case 0xDA:
            out += bytes[i...]
            return Data(out)
        case 0x01, 0xD0...0xD7:
            // TEM and RST0 to RST7 have no length.
            out += bytes[i..<(i + 2)]
            i += 2
        case 0x00, 0xD8, 0xD9:
            return nil
        default:
            guard i + 4 <= bytes.count else { return nil }
            let length = Int(bytes[i + 2]) << 8 | Int(bytes[i + 3])
            let end = i + 2 + length
            guard length >= 2, end <= bytes.count else { return nil }
            if !((0xE1...0xEF).contains(marker) || marker == 0xFE) { out += bytes[i..<end] }
            i = end
        }
    }
    return nil
}
